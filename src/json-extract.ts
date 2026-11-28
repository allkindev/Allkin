/**
 * Extraction d'un fragment de JSON, décrite par un chemin.
 *
 * POURQUOI
 * --------
 * Une réponse d'API entre dans le contexte de la conversation, et ce qui y
 * entre n'en sort plus : c'est relu — et refacturé — à chaque tour suivant.
 * Le catalogue VPS d'OVH pèse 6,2 Mo ; l'agent n'en veut qu'une dizaine de
 * lignes. Le lui faire lire en entier, ou même par morceaux depuis un fichier,
 * revient à payer un million de tokens pour en utiliser deux cents.
 *
 * Filtrer ICI — dans le serveur, avant que la réponse ne parte vers le modèle —
 * déplace le travail là où il ne coûte rien. Mesuré sur ce catalogue :
 * 6 229 892 caractères réduits à 232.
 *
 * POURQUOI PAS UN SCRIPT
 * ----------------------
 * L'idée naturelle serait de poser un script par service, que l'agent
 * exécuterait. Elle bute sur deux règles d'Allkin : il faudrait le droit
 * « accès système » (que n'ont pas les agents dont le métier est d'appeler des
 * API), et le script devrait recevoir les secrets du service — or un agent ne
 * voit jamais une clé. Une expression déclarative n'a ni l'un ni l'autre
 * besoin : elle ne décrit qu'une navigation dans un objet déjà obtenu.
 *
 * LA SYNTAXE
 * ----------
 * Volontairement réduite à ce qui sert vraiment. Ce n'est ni JSONPath ni jq :
 * une grammaire qu'un agent devine sans documentation, et dont aucune forme ne
 * peut exécuter quoi que ce soit.
 *
 *   plans                          une clé
 *   plans.0.planCode               un index de tableau
 *   plans[].planCode               ce champ, pour chaque élément
 *   plans[planCode=vps-2027]       les éléments dont ce champ vaut cette valeur
 *   plans[planCode=vps-2027].addonFamilies[mandatory=true].addons
 *
 * Le filtre compare en texte, après conversion : `mandatory=true` fonctionne
 * sur un booléen comme sur la chaîne "true". C'est le bon compromis pour
 * quelqu'un qui ne connaît pas le type exact du champ qu'il filtre.
 */

/** Une étape du chemin, telle que l'analyse la produit. */
type Etape =
  | { type: "cle"; nom: string }
  | { type: "index"; position: number }
  | { type: "chaque" }
  | { type: "filtre"; champ: string; valeur: string };

export class ExtractionError extends Error {}

/** Découpe « a.b[].c[x=1].d » en étapes, sans regex fourre-tout. */
function analyser(expression: string): Etape[] {
  const etapes: Etape[] = [];
  // On isole d'abord les segments séparés par des points, mais un point à
  // l'intérieur de crochets appartient à la valeur filtrée (« a[b=x.y].c ») :
  // le découpage doit donc tenir compte de la profondeur.
  const segments: string[] = [];
  let courant = "";
  let profondeur = 0;
  for (const c of expression) {
    if (c === "[") profondeur++;
    else if (c === "]") profondeur--;
    if (c === "." && profondeur === 0) {
      segments.push(courant);
      courant = "";
    } else {
      courant += c;
    }
  }
  segments.push(courant);

  for (const segment of segments) {
    if (!segment) continue;
    // Un segment vaut « nom », « nom[...] », ou « [...] » seul.
    const ouvrante = segment.indexOf("[");
    const nom = ouvrante === -1 ? segment : segment.slice(0, ouvrante);
    if (nom) etapes.push({ type: "cle", nom });
    if (ouvrante === -1) continue;

    let reste = segment.slice(ouvrante);
    while (reste.startsWith("[")) {
      const fin = reste.indexOf("]");
      if (fin === -1) throw new ExtractionError(`Crochet non fermé dans « ${expression} ».`);
      const dedans = reste.slice(1, fin);
      reste = reste.slice(fin + 1);

      if (dedans === "") {
        etapes.push({ type: "chaque" });
      } else if (/^\d+$/.test(dedans)) {
        etapes.push({ type: "index", position: Number(dedans) });
      } else {
        const egal = dedans.indexOf("=");
        if (egal === -1) {
          throw new ExtractionError(
            `Filtre « [${dedans}] » incompris. Attendu : [] pour tout parcourir, [3] pour un rang, ` +
              "ou [champ=valeur] pour filtrer."
          );
        }
        etapes.push({ type: "filtre", champ: dedans.slice(0, egal), valeur: dedans.slice(egal + 1) });
      }
    }
    if (reste) throw new ExtractionError(`Fragment « ${reste} » inattendu dans « ${expression} ».`);
  }
  return etapes;
}

/** Comparaison en texte : le filtre ne suppose pas de connaître le type. */
function correspond(valeur: unknown, attendu: string): boolean {
  if (valeur === null || valeur === undefined) return attendu === "null";
  return String(valeur) === attendu;
}

/**
 * Applique l'expression. Renvoie toujours quelque chose de sérialisable, ou
 * lève une ExtractionError dont le message dit ce qui a échoué et où — un
 * agent doit pouvoir corriger son expression sans redemander la réponse.
 */
export function extraire(donnees: unknown, expression: string): unknown {
  const etapes = analyser(expression.trim());
  // Un seul et même courant, qui peut devenir une liste après [] ou un filtre :
  // les étapes suivantes s'appliquent alors à chaque élément.
  let courant: unknown = donnees;
  let enListe = false;

  const parcourir = (v: unknown, f: (x: unknown) => unknown): unknown =>
    enListe && Array.isArray(v) ? v.map(f).filter((x) => x !== undefined) : f(v);

  for (const [i, etape] of etapes.entries()) {
    const ou = etapes.slice(0, i + 1).map(decrire).join("");
    switch (etape.type) {
      case "cle":
        courant = parcourir(courant, (v) => {
          if (v === null || typeof v !== "object") return undefined;
          return (v as Record<string, unknown>)[etape.nom];
        });
        if (!enListe && courant === undefined) {
          throw new ExtractionError(`Rien à « ${ou} » : cette clé n'existe pas dans la réponse.`);
        }
        break;

      case "index":
        courant = parcourir(courant, (v) => (Array.isArray(v) ? v[etape.position] : undefined));
        break;

      case "chaque":
        if (!Array.isArray(courant) && !enListe) {
          throw new ExtractionError(`« ${ou} » : [] demande un tableau, or ce n'en est pas un.`);
        }
        if (enListe && Array.isArray(courant)) courant = courant.flat();
        enListe = true;
        break;

      case "filtre": {
        const filtrer = (v: unknown) =>
          Array.isArray(v)
            ? v.filter((x) => x && typeof x === "object" && correspond((x as Record<string, unknown>)[etape.champ], etape.valeur))
            : undefined;
        courant = enListe && Array.isArray(courant) ? courant.map(filtrer).flat() : filtrer(courant);
        if (courant === undefined) {
          throw new ExtractionError(`« ${ou} » : un filtre s'applique à un tableau, or ce n'en est pas un.`);
        }
        enListe = true;
        break;
      }
    }
  }
  return courant;
}

function decrire(e: Etape): string {
  switch (e.type) {
    case "cle": return `.${e.nom}`;
    case "index": return `[${e.position}]`;
    case "chaque": return "[]";
    case "filtre": return `[${e.champ}=${e.valeur}]`;
  }
}
