/**
 * Conversion XML → objet, pour les API qui ne parlent pas JSON.
 *
 * POURQUOI
 * --------
 * Torznab répond en RSS. Tout ce qu'Allkin a construit pour épargner le
 * contexte d'un agent — `extract`, qui réduit une réponse à ce qu'il en veut —
 * ne fonctionne que sur du JSON. Résultat mesuré sur une recherche de vingt-cinq
 * résultats : 20 444 caractères, au-delà du seuil, donc écrits dans un fichier
 * que l'agent doit ensuite fouiller au grep. Pour une recherche, dont l'objet
 * même est de rendre une courte liste, c'est absurde.
 *
 * Convertir ici remet l'agent dans le cas général : `extract` s'applique, la
 * réponse rétrécit, et le guide n'a plus à expliquer une exception.
 *
 * CE QUE CE MODULE N'EST PAS
 * --------------------------
 * Un analyseur XML complet. Il traite ce que rendent les API REST : des
 * éléments, des attributs, du texte, des sections CDATA. Il ignore
 * délibérément :
 *
 *   · les DOCTYPE et les entités personnalisées — c'est par là qu'arrivent les
 *     attaques par expansion d'entités (« milliard de rires ») et la lecture de
 *     fichiers locaux (XXE). On ne les analyse pas, donc on ne les subit pas ;
 *   · les instructions de traitement autres que le prologue ;
 *   · les espaces de noms, qui restent collés au nom (`torznab:attr`). C'est ce
 *     qu'un agent lit dans la réponse brute, autant garder le même mot.
 *
 * LA FORME PRODUITE
 * -----------------
 * Pensée pour être NAVIGABLE avec la syntaxe d'`extract`, pas pour être fidèle.
 *
 *   <a>texte</a>                  → "texte"
 *   <a x="1">texte</a>            → { "@x": "1", "#text": "texte" }
 *   <a><b>1</b><b>2</b></a>       → { b: ["1", "2"] }
 *   <a><b>1</b></a>               → { b: "1" }
 *
 * Un élément répété devient un tableau, un élément unique reste seul : c'est ce
 * qui rend `channel.item[].title` lisible. La contrepartie est connue — une
 * liste d'un seul élément ne se distingue pas d'un élément simple — et elle est
 * acceptable ici : `extract` traverse les deux (voir `[]` dans json-extract.ts).
 */

export class XmlError extends Error {}

/** Entités XML prédéfinies. Aucune autre n'est reconnue — voir l'en-tête. */
const ENTITES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decoder(texte: string): string {
  return texte.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (entier, corps: string) => {
    if (corps.startsWith("#x") || corps.startsWith("#X")) {
      const code = Number.parseInt(corps.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entier;
    }
    if (corps.startsWith("#")) {
      const code = Number.parseInt(corps.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entier;
    }
    // Une entité inconnue reste telle quelle : la laisser visible vaut mieux
    // que de la faire disparaître, et surtout mieux que de la résoudre.
    return ENTITES[corps] ?? entier;
  });
}

type Noeud = Record<string, unknown>;

/** Ajoute une valeur sous une clé, en tableau dès la deuxième occurrence. */
function poser(cible: Noeud, cle: string, valeur: unknown): void {
  const existant = cible[cle];
  if (existant === undefined) cible[cle] = valeur;
  else if (Array.isArray(existant)) existant.push(valeur);
  else cible[cle] = [existant, valeur];
}

/** Un élément sans attribut ni enfant se réduit à son texte. */
function simplifier(noeud: Noeud, texte: string): unknown {
  const cles = Object.keys(noeud);
  if (cles.length === 0) return texte;
  if (texte) noeud["#text"] = texte;
  return noeud;
}

const NOM = /[A-Za-z_][A-Za-z0-9._:-]*/y;
const ATTRIBUT = /\s*([A-Za-z_][A-Za-z0-9._:-]*)\s*=\s*("([^"]*)"|'([^']*)')/y;

/**
 * Analyse le document et rend le contenu de l'élément racine.
 *
 * La racine est retirée : un flux RSS donne `{ channel: … }` plutôt que
 * `{ rss: { channel: … } }`. Un niveau de moins à taper dans chaque expression,
 * et il n'apprend rien — il n'y a jamais qu'une racine.
 */
export function xmlVersObjet(source: string): unknown {
  let i = 0;
  const n = source.length;

  const sauterBlancs = () => {
    while (i < n && /\s/.test(source[i])) i++;
  };

  /** Passe les prologues, commentaires et DOCTYPE sans les analyser. */
  const sauterPreambule = () => {
    for (;;) {
      sauterBlancs();
      if (source.startsWith("<?", i)) {
        const fin = source.indexOf("?>", i);
        if (fin === -1) throw new XmlError("Prologue XML non refermé.");
        i = fin + 2;
      } else if (source.startsWith("<!--", i)) {
        const fin = source.indexOf("-->", i);
        if (fin === -1) throw new XmlError("Commentaire non refermé.");
        i = fin + 3;
      } else if (source.startsWith("<!", i)) {
        /* DOCTYPE et compagnie : on saute jusqu'au « > » de premier niveau,
           crochets compris. On ne LIT pas ce qu'il y a dedans — c'est la seule
           défense qui vaille contre les entités piégées. */
        let profondeur = 0;
        while (i < n) {
          const c = source[i++];
          if (c === "[") profondeur++;
          else if (c === "]") profondeur--;
          else if (c === ">" && profondeur <= 0) break;
        }
      } else {
        return;
      }
    }
  };

  /** Lit un élément, le curseur étant posé sur son « < ». */
  const lireElement = (): { nom: string; valeur: unknown } => {
    i++; // <
    NOM.lastIndex = i;
    const m = NOM.exec(source);
    if (!m) throw new XmlError(`Nom d'élément attendu à la position ${i}.`);
    const nom = m[0];
    i = NOM.lastIndex;

    const noeud: Noeud = {};
    for (;;) {
      ATTRIBUT.lastIndex = i;
      const a = ATTRIBUT.exec(source);
      if (!a) break;
      noeud[`@${a[1]}`] = decoder(a[3] ?? a[4] ?? "");
      i = ATTRIBUT.lastIndex;
    }
    sauterBlancs();

    if (source.startsWith("/>", i)) {
      i += 2;
      return { nom, valeur: simplifier(noeud, "") };
    }
    if (source[i] !== ">") throw new XmlError(`« > » attendu après <${nom}>.`);
    i++;

    let texte = "";
    for (;;) {
      if (i >= n) throw new XmlError(`<${nom}> n'est jamais refermé.`);
      if (source.startsWith("</", i)) {
        const fin = source.indexOf(">", i);
        if (fin === -1) throw new XmlError(`Balise fermante de <${nom}> incomplète.`);
        i = fin + 1;
        break;
      }
      if (source.startsWith("<![CDATA[", i)) {
        const fin = source.indexOf("]]>", i);
        if (fin === -1) throw new XmlError("Section CDATA non refermée.");
        // Le contenu d'un CDATA est littéral : pas de décodage d'entités.
        texte += source.slice(i + 9, fin);
        i = fin + 3;
        continue;
      }
      if (source.startsWith("<!--", i)) {
        const fin = source.indexOf("-->", i);
        if (fin === -1) throw new XmlError("Commentaire non refermé.");
        i = fin + 3;
        continue;
      }
      if (source[i] === "<") {
        const enfant = lireElement();
        poser(noeud, enfant.nom, enfant.valeur);
        continue;
      }
      const suivant = source.indexOf("<", i);
      const brut = suivant === -1 ? source.slice(i) : source.slice(i, suivant);
      texte += decoder(brut);
      i = suivant === -1 ? n : suivant;
    }
    return { nom, valeur: simplifier(noeud, texte.trim()) };
  };

  sauterPreambule();
  if (i >= n || source[i] !== "<") throw new XmlError("Aucun élément racine trouvé.");
  return lireElement().valeur;
}
