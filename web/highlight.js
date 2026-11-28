"use strict";

/* ============================================================================
   Coloration syntaxique des fichiers texte.
   ----------------------------------------------------------------------------
   Employée en calque sous une zone de saisie transparente : c'est ce calque
   qu'on lit, la zone qu'on tape. D'où deux règles absolues.

   1. INVARIANT DE TEXTE — le textContent du HTML produit est identique à la
      source, caractère pour caractère. Tout ce qui n'est pas reconnu est
      recopié tel quel. Sans cela, le curseur de la zone de saisie dériverait
      par rapport au texte affiché.

   2. COULEURS SEULEMENT — aucune règle ne doit produire de graisse, d'italique,
      de taille ni d'espacement. Le moindre écart de métrique décale les deux
      couches et rend le texte inécrivable. (Voir aussi style.css, section des
      thèmes de code, qui applique la même discipline.)

   SÉCURITÉ — le contenu vient d'un fichier, donc potentiellement d'un agent.
   Il est échappé avant d'être enveloppé, et jamais recopié dans un nom de
   balise ni dans une valeur d'attribut : les seules balises produites ici sont
   des <span class="tok-…"> dont la classe est écrite en dur dans ce fichier.
   ========================================================================== */

const HL_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function hlEscape(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => HL_ESCAPES[c]);
}

/**
 * Une règle = une expression régulière collante (drapeau `y`), essayée à la
 * position courante, et la classe de jeton à poser. `atLineStart` restreint la
 * règle au début de ligne (clés YAML, sections INI…), ce qu'une expression
 * collante ne peut pas exprimer seule.
 */
function rule(re, cls, atLineStart = false) {
  return { re, cls, atLineStart };
}

/* ---- Fragments réutilisés ------------------------------------------------ */

const R = {
  lineComment: (prefix) => rule(new RegExp(`${prefix}[^\\n]*`, "y"), "comment"),
  blockComment: rule(/\/\*[\s\S]*?(?:\*\/|$)/y, "comment"),
  doubleString: rule(/"(?:[^"\\\n]|\\.)*"?/y, "string"),
  singleString: rule(/'(?:[^'\\\n]|\\.)*'?/y, "string"),
  backtickString: rule(/`(?:[^`\\]|\\.)*`?/y, "string"),
  number: rule(/\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y, "number"),
  punct: rule(/[{}()[\];,.:]/y, "punct"),
  operator: rule(/[=+\-*/%<>!&|^~?]+/y, "operator"),
};

const keywords = (words) => rule(new RegExp(`\\b(?:${words})\\b`, "y"), "keyword");
const literals = (words) => rule(new RegExp(`\\b(?:${words})\\b`, "y"), "literal");

/* ---- Langages ------------------------------------------------------------ */

const JS_KEYWORDS =
  "const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|" +
  "implements|interface|type|enum|import|export|from|as|default|async|await|try|catch|finally|throw|" +
  "typeof|instanceof|in|of|delete|void|yield|static|readonly|public|private|protected|this|super";

const PY_KEYWORDS =
  "def|class|return|if|elif|else|for|while|break|continue|import|from|as|pass|raise|try|except|finally|" +
  "with|lambda|global|nonlocal|assert|yield|del|and|or|not|in|is|async|await";

const PHP_KEYWORDS =
  "abstract|and|array|as|break|callable|case|catch|class|clone|const|continue|declare|default|do|echo|" +
  "else|elseif|empty|enddeclare|endfor|endforeach|endif|endswitch|endwhile|enum|extends|final|finally|" +
  "fn|for|foreach|function|global|goto|if|implements|include|include_once|instanceof|insteadof|" +
  "interface|isset|list|match|namespace|new|or|print|private|protected|public|readonly|require|" +
  "require_once|return|static|switch|throw|trait|try|unset|use|var|while|xor|yield";

const SH_KEYWORDS =
  "if|then|elif|else|fi|for|in|do|done|while|until|case|esac|function|return|export|local|readonly|" +
  "source|shift|exit|set|unset|trap";

const LANGUAGES = {
  js: [
    R.blockComment,
    R.lineComment("//"),
    R.doubleString,
    R.singleString,
    R.backtickString,
    rule(/\/(?![/*])(?:[^/\\\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[gimsuy]*/y, "string"), // littéral régulier
    R.number,
    literals("true|false|null|undefined|NaN|Infinity"),
    keywords(JS_KEYWORDS),
    rule(/\b[A-Za-z_$][\w$]*(?=\s*\()/y, "function"),
    rule(/\b[A-Z][\w$]*\b/y, "type"),
    R.punct,
    R.operator,
  ],
  json: [
    rule(/"(?:[^"\\\n]|\\.)*"(?=\s*:)/y, "property"),
    R.doubleString,
    R.number,
    literals("true|false|null"),
    R.punct,
  ],
  css: [
    R.blockComment,
    R.doubleString,
    R.singleString,
    rule(/@[\w-]+/y, "keyword"),
    rule(/[\w-]+(?=\s*:)/y, "property"),
    rule(/#[0-9a-fA-F]{3,8}\b/y, "number"),
    rule(/-?\b\d[\d.]*(?:px|r?em|%|vh|vw|ch|fr|deg|m?s|pt)?\b/y, "number"),
    rule(/!important\b/y, "keyword"),
    rule(/[.#][\w-]+/y, "type"),
    rule(/&?:{1,2}[\w-]+/y, "attr"),
    R.punct,
  ],
  html: [
    rule(/<!--[\s\S]*?(?:-->|$)/y, "comment"),
    rule(/<!doctype[^>]*>?/iy, "keyword"),
    rule(/<\/?[A-Za-z][\w:-]*/y, "tag"),
    rule(/\/?>/y, "tag"),
    R.doubleString,
    R.singleString,
    rule(/[A-Za-z_:][\w:.-]*(?==)/y, "attr"),
    rule(/&[a-zA-Z#0-9]+;/y, "literal"),
    R.operator,
  ],
  yaml: [
    R.lineComment("#"),
    rule(/---|\.\.\./y, "punct", true),
    rule(/[ \t]*-[ \t]+/y, "punct", true),
    rule(/[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[\w.\-/]+)(?=\s*:(?:\s|$))/y, "property", true),
    rule(/[&*][\w-]+/y, "variable"),
    rule(/[|>][+-]?$/y, "operator"),
    R.doubleString,
    R.singleString,
    R.number,
    literals("true|false|null|yes|no|on|off|~"),
    R.punct,
  ],
  sh: [
    R.lineComment("#"),
    R.doubleString,
    R.singleString,
    rule(/\$\{[^}\n]*\}?|\$[\w@*#?!$-]+/y, "variable"),
    keywords(SH_KEYWORDS),
    rule(/\b[\w.-]+(?==)/y, "property"),
    R.number,
    R.punct,
    R.operator,
  ],
  python: [
    rule(/"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)/y, "string"),
    R.lineComment("#"),
    rule(/[rbfu]{0,2}"(?:[^"\\\n]|\\.)*"?/y, "string"),
    rule(/[rbfu]{0,2}'(?:[^'\\\n]|\\.)*'?/y, "string"),
    rule(/@[\w.]+/y, "attr"),
    R.number,
    literals("True|False|None|self|cls"),
    keywords(PY_KEYWORDS),
    rule(/\b[A-Za-z_]\w*(?=\s*\()/y, "function"),
    R.punct,
    R.operator,
  ],
  ini: [
    R.lineComment("[#;]"),
    rule(/\[[^\]\n]*\]?/y, "type", true),
    rule(/[ \t]*[\w.\-]+(?=\s*=)/y, "property", true),
    R.doubleString,
    R.singleString,
    R.number,
    literals("true|false|yes|no|on|off"),
    R.operator,
  ],
  sql: [
    rule(/--[^\n]*/y, "comment"),
    R.blockComment,
    R.singleString,
    rule(/"[^"\n]*"|`[^`\n]*`/y, "type"),
    R.number,
    keywords(
      "SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|VIEW|ALTER|DROP|JOIN|" +
        "LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|AS|AND|OR|NOT|IN|IS|LIKE|BETWEEN|" +
        "DISTINCT|UNION|ALL|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|CONSTRAINT|BEGIN|COMMIT|ROLLBACK",
    ),
    literals("NULL|TRUE|FALSE"),
    R.punct,
    R.operator,
  ],
  /* PHP « pur » : ce qui vit ENTRE les balises. Jamais employé seul — c'est le
     langage `php` ci-dessous qui l'invoque, une fois le bloc délimité. */
  phpCode: [
    R.blockComment,
    R.lineComment("(?://|#)"),
    // Heredoc et nowdoc : tout jusqu'à l'étiquette de fermeture, en début de ligne.
    rule(/<<<(['"]?)([A-Za-z_]\w*)\1[\s\S]*?^\s*\2\b/my, "string"),
    R.doubleString,
    R.singleString,
    rule(/\$[A-Za-z_]\w*/y, "variable"),
    R.number,
    rule(/\b(?:true|false|null)\b/iy, "literal"),
    keywords(PHP_KEYWORDS),
    // Appel de fonction ou de méthode.
    rule(/\b[A-Za-z_]\w*(?=\s*\()/y, "function"),
    // Nom de classe : après new, extends, implements, ou en tête d'un ::.
    rule(/\b[A-Z]\w*(?=\s*::)/y, "type"),
    rule(/\b[A-Z]\w*\b/y, "type"),
    rule(/->|::|=>/y, "operator"),
    R.punct,
    R.operator,
  ],
};

/* PHP tel qu'on l'écrit vraiment : du HTML, avec des îlots de code.

   Le bloc entier est capturé d'un coup, puis rendu par ses propres règles —
   sans quoi les mots-clés de PHP s'allumeraient au milieu du texte HTML, et
   les balises HTML seraient lues comme des opérateurs de comparaison à
   l'intérieur du code. Les deux erreurs se voient au premier fichier ouvert. */
LANGUAGES.php = [
  {
    re: /<\?(?:php\b|=)?[\s\S]*?(?:\?>|$)/y,
    cls: "keyword",
    render: (bloc) => {
      const ouverture = /^<\?(?:php\b|=)?/.exec(bloc)?.[0] ?? "";
      const fermeture = bloc.endsWith("?>") ? "?>" : "";
      const corps = bloc.slice(ouverture.length, bloc.length - fermeture.length);
      return (
        `<span class="tok-keyword">${hlEscape(ouverture)}</span>` +
        highlightCode(corps, "phpCode") +
        (fermeture ? `<span class="tok-keyword">${hlEscape(fermeture)}</span>` : "")
      );
    },
  },
  ...LANGUAGES.html,
];

// Les mots-clés SQL s'écrivent aussi bien en minuscules : seule cette famille
// est insensible à la casse, d'où la reconstruction ciblée des règles.
LANGUAGES.sql = LANGUAGES.sql.map((r) =>
  r.cls === "keyword" || r.cls === "literal"
    ? rule(new RegExp(r.re.source, "iy"), r.cls, r.atLineStart)
    : r,
);

/** Extension de fichier -> langage. Ce qui n'y figure pas n'est pas coloré. */
const EXT_LANGUAGE = {
  js: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", jsx: "js",
  json: "json", jsonc: "json", webmanifest: "json",
  css: "css", scss: "css", less: "css",
  html: "html", htm: "html", xml: "html", svg: "html", vue: "html",
  yaml: "yaml", yml: "yaml",
  sh: "sh", bash: "sh", zsh: "sh", env: "sh",
  py: "python",
  ini: "ini", conf: "ini", cfg: "ini", toml: "ini", properties: "ini",
  sql: "sql",
  php: "php", phtml: "php", php5: "php", php7: "php", php8: "php",
};

function languageForFilename(filename) {
  const name = String(filename ?? "").toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : "";
  return EXT_LANGUAGE[ext] ?? null;
}

/* ---- Moteur -------------------------------------------------------------- */

/**
 * Parcourt la source en essayant les règles, dans l'ordre, à chaque position.
 * Aucune règle applicable : le caractère est recopié tel quel et on avance
 * d'un cran — c'est ce qui garantit l'invariant de texte quoi qu'il arrive,
 * y compris sur un fichier syntaxiquement cassé.
 */
function highlightCode(source, language) {
  const rules = LANGUAGES[language];
  const text = String(source ?? "");
  if (!rules) return hlEscape(text);

  let out = "";
  let plain = "";
  let i = 0;
  let atLineStart = true;

  const flushPlain = () => {
    if (plain) {
      out += hlEscape(plain);
      plain = "";
    }
  };

  while (i < text.length) {
    let matched = null;
    for (const r of rules) {
      if (r.atLineStart && !atLineStart) continue;
      r.re.lastIndex = i;
      const m = r.re.exec(text);
      // Une expression collante ne peut matcher qu'ici, mais un motif capable
      // de reconnaître le vide tournerait en boucle : on l'écarte.
      if (m && m[0].length > 0) {
        matched = m[0];
        flushPlain();
        /* Une règle peut produire son propre HTML plutôt qu'un jeton unique.
           C'est ce qui permet à un langage d'en contenir un autre : un bloc
           `<?php … ?>` est reconnu d'un seul tenant, puis colorié par les
           règles de PHP, au milieu d'un fichier HTML.

           L'INVARIANT DE TEXTE reste à la charge de `render` : ce qu'il rend
           doit avoir exactement le même textContent que ce qu'il a reçu. Tous
           les `render` de ce fichier passent par highlightCode ou hlEscape,
           qui le garantissent. */
        out += r.render ? r.render(matched) : `<span class="tok-${r.cls}">${hlEscape(matched)}</span>`;
        break;
      }
    }

    if (matched) {
      i += matched.length;
      atLineStart = matched.endsWith("\n");
    } else {
      const char = text[i];
      plain += char;
      i += 1;
      if (char === "\n") atLineStart = true;
      else if (char !== " " && char !== "\t") atLineStart = false;
    }
  }

  flushPlain();
  return out;
}

/**
 * Le couple « zone de saisie transparente + calque coloré ».
 *
 * POURQUOI ICI. La coloration vivait dans ce fichier, mais la MÉCANIQUE qui la
 * rend utilisable — reconstruire le calque à chaque frappe, le faire défiler
 * avec le texte, savoir si le fichier mérite d'être coloré — était dispersée
 * dans app.js, au milieu du code des onglets. Un second éditeur de code aurait
 * tout redemandé. C'est exactement la frontière retenue pour l'explorateur :
 * ce qui se raisonne seul vit dans son module.
 *
 * Le calque ne défile pas de lui-même : il masque son propre débordement et
 * suit la zone de saisie, seule à recevoir la molette et le clavier. Sans cette
 * synchronisation, les deux couches se décalent dès la première ligne hors
 * écran — et le texte devient inécrivable.
 */
function createCodeLayer({ textarea, layer }) {
  if (!textarea || !layer) return { update() {}, supported: () => false, destroy() {} };

  const suivreDefilement = () => {
    layer.scrollTop = textarea.scrollTop;
    layer.scrollLeft = textarea.scrollLeft;
  };
  textarea.addEventListener("scroll", suivreDefilement);

  return {
    /** Vrai si ce nom de fichier correspond à un langage connu. L'appelant s'en
     *  sert pour décider d'afficher le calque — un .txt garde son apparence
     *  pleine, sans transparence inutile. */
    supported: (filename) => Boolean(languageForFilename(filename)),

    /** Reconstruit le calque. Sans langage reconnu, on le vide plutôt que de
     *  recopier le texte : un calque nourri resterait visible sous une zone
     *  redevenue opaque. */
    update(text, filename) {
      const language = languageForFilename(filename);
      layer.innerHTML = language ? highlightCode(text, language) : "";
      suivreDefilement();
    },

    destroy() {
      textarea.removeEventListener("scroll", suivreDefilement);
      layer.innerHTML = "";
    },
  };
}

window.highlightCode = highlightCode;
window.createCodeLayer = createCodeLayer;
window.languageForFilename = languageForFilename;
/* Les langages proposables. `phpCode` en est écarté : ce n'est pas un langage
   qu'on choisit, c'est la moitié interne de `php` — l'offrir laisserait croire
   qu'un fichier peut être « du PHP sans ses balises ». */
window.codeLanguages = () => Object.keys(LANGUAGES).filter((n) => n !== "phpCode");
