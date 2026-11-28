"use strict";

/* ============================================================================
   Explorateur de fichiers — la logique, sans l'interface.
   ----------------------------------------------------------------------------
   POURQUOI CE FICHIER

   L'explorateur vivait éparpillé sur neuf cents lignes d'un app.js qui en
   compte treize mille, entre le rendu des conversations et la page des
   services. Deux vues s'en servent — les fichiers d'un agent (lecture/écriture)
   et l'explorateur système (lecture seule) — et chacune avait refait de son
   côté le formatage des tailles, le fil d'ariane, la mise en forme des dates.

   Même geste que pour l'éditeur Markdown : ce qui ne dépend de RIEN d'autre
   part ici ; ce qui parle aux onglets, aux dialogues et à l'état de
   l'application reste dans app.js. La frontière n'est pas « l'explorateur »
   contre « le reste », c'est « ce qui se raisonne seul » contre « ce qui doit
   connaître l'application ».

   CE QUI EST ICI
     · le formatage — tailles, dates, chemins ;
     · la reconnaissance des types et des archives ;
     · le tri des entrées ;
     · la lecture d'un dossier déposé (webkitGetAsEntry), qui est de
       l'arithmétique d'arborescence et rien d'autre.

   CE QUI N'Y EST PAS, ET POURQUOI
   Le menu contextuel, le tableau, le dépôt : ils manipulent des onglets, des
   dialogues et l'agent courant. Les faire passer ici obligerait à leur injecter
   une dizaine de rappels — on aurait déplacé le couplage, pas supprimé.

   Chargé AVANT app.js, qui déballe ce dont il a besoin en tête de fichier.
   ========================================================================== */

/* Refermé sur lui-même : deux scripts classiques partagent la MÊME portée
   globale, si bien qu'une fonction déclarée ici entrerait en collision avec le
   nom que app.js déballe. Seul `window.AllkinExplorer` en sort. */
(() => {

  /** Dossier de corbeille à la racine du data/ d'un agent (voir agent-data.ts). */
  const TRASH_DIR_NAME = "Trash";

  /** Units of size in the user's language ("B,KB,MB,GB,TB" in English). */
  const sizeUnits = () => t("size.units").split(",");

  function formatSize(bytes) {
    const units = sizeUnits();
    if (bytes < 1024) return `${bytes} ${units[0]}`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${units[1]}`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} ${units[2]}`;
    // Without the gigabyte, a 3 GB file would read "3072.0 MB": exact, and unreadable.
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ${units[3]}`;
  }

  function formaterOctets(n) {
    const units = sizeUnits();
    if (n < 1024) return `${n} ${units[0]}`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} ${units[1]}`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} ${units[2]}`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} ${units[3]}`;
  }

  // Format court « 07/08/26 09:00 » : la colonne est etroite, et sur mobile elle
  // partage sa ligne avec la taille du fichier. La valeur complete est mise en
  // title par l'appelant.
  function formatDateTime(value) {
    const d = new Date(value);
    const date = d.toLocaleDateString(I18n.locale, { day: "2-digit", month: "2-digit", year: "2-digit" });
    const time = d.toLocaleTimeString(I18n.locale, { hour: "2-digit", minute: "2-digit" });
    return `${date} ${time}`;
  }

  function joinDataPath(base, name) {
    return base ? `${base}/${name}` : name;
  }

  function isInTrash(path) {
    return (path || "").split("/")[0] === TRASH_DIR_NAME;
  }

  function dataFileUrl(agentId, path, download) {
    const q = `path=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;
    return `/api/agents/${agentId}/data/file?${q}`;
  }

  // Formats keep their own name; only the family around them is translated.
  const image = (format) => t("file.type.image", { format });
  const archive = (format) => t("file.type.archive", { format });
  const TYPES_FICHIERS = {
    md: "Markdown", txt: t("file.type.text"), json: "JSON", csv: "CSV", xml: "XML", yml: "YAML", yaml: "YAML",
    html: "HTML", css: "CSS", js: "JavaScript", ts: "TypeScript", py: "Python", sh: t("file.type.shell"),
    pdf: "PDF", png: image("PNG"), jpg: image("JPEG"), jpeg: image("JPEG"), gif: image("GIF"),
    webp: image("WebP"), svg: image("SVG"), mp3: t("file.type.audio", { format: "MP3" }),
    mp4: t("file.type.video", { format: "MP4" }), zip: archive("ZIP"),
    gz: archive("GZIP"), tar: archive("TAR"), tgz: archive("TAR.GZ"), torrent: "Torrent", log: t("file.type.log"),
  };

  function typeDeFichier(nom) {
    const bas = (nom ?? "").toLowerCase();
    if (bas.endsWith(".tar.gz")) return archive("TAR.GZ");
    const ext = bas.includes(".") ? bas.slice(bas.lastIndexOf(".") + 1) : "";
    if (!ext) return t("file.type.file");
    return TYPES_FICHIERS[ext] ?? ext.toUpperCase();
  }

  /** Extensions qu'Allkin sait ouvrir. Doit suivre EXTENSIONS_LUES côté serveur
   *  (agent-archive.ts) : c'est lui qui décide, l'interface ne fait que masquer
   *  une entrée qui échouerait de toute façon. */
  const EXTENSIONS_ARCHIVES = [".tar.gz", ".tgz", ".zip", ".tar"];

  function estUneArchive(nom) {
    const bas = (nom ?? "").toLowerCase();
    return EXTENSIONS_ARCHIVES.some((e) => bas.endsWith(e));
  }

  /** Extensions pour lesquelles l'explorateur propose « Exécuter ». Doit suivre
   *  EXTENSIONS_SCRIPTS côté serveur (script-run.ts). Courte à dessein : elle
   *  décrit ce que l'interface OFFRE, pas ce que la machine sait faire. */
  const EXTENSIONS_SCRIPTS = [".sh", ".bash"];

  function estUnScript(nom) {
    const bas = (nom ?? "").toLowerCase();
    return EXTENSIONS_SCRIPTS.some((e) => bas.endsWith(e));
  }

  /** Les entrées d'un dossier dans l'ordre demandé — `view` porte entries,
   *  sortKey (null = ordre du serveur) et sortDir (1 ou -1). */
  function sortedEntries(view) {
    const { entries, sortKey, sortDir } = view;
    if (!sortKey) return entries;
    const copy = [...entries];
    copy.sort((a, b) => {
      let result;
      if (sortKey === "name") result = a.name.localeCompare(b.name);
      else if (sortKey === "size") result = a.size - b.size;
      else result = new Date(a[sortKey]).getTime() - new Date(b[sortKey]).getTime();
      return result * sortDir;
    });
    return copy;
  }

  /** Lit un dossier en entier. `readEntries` ne rend qu'un lot à la fois : il
   *  faut rappeler jusqu'à ce qu'il rende une liste vide, sinon on perd
   *  silencieusement tout ce qui dépasse une centaine d'entrées. */
  function lireDossier(reader) {
    return new Promise((resolve, reject) => {
      const tout = [];
      const lot = () =>
        reader.readEntries((entrees) => {
          if (entrees.length === 0) return resolve(tout);
          tout.push(...entrees);
          lot();
        }, reject);
      lot();
    });
  }

  /** Aplatit une entrée déposée : les fichiers avec leur chemin, et TOUS les
   *  dossiers rencontrés. Les dossiers servent au cas des branches vides. */
  async function aplatirEntree(entree, prefixe = "") {
    if (entree.isFile) {
      const fichier = await new Promise((resolve, reject) => entree.file(resolve, reject));
      return { fichiers: [{ chemin: prefixe + entree.name, fichier }], dossiers: [] };
    }
    if (!entree.isDirectory) return { fichiers: [], dossiers: [] };

    const ici = `${prefixe}${entree.name}`;
    const enfants = await lireDossier(entree.createReader());
    const sous = await Promise.all(enfants.map((e) => aplatirEntree(e, `${ici}/`)));
    return {
      fichiers: sous.flatMap((s) => s.fichiers),
      dossiers: [ici, ...sous.flatMap((s) => s.dossiers)],
    };
  }

  /**
   * Ce qui a été déposé, à plat.
   *
   * On garde les dossiers VIDES. Un dossier sans fichier n'a rien pour le faire
   * naître côté serveur, et il disparaissait donc du dépôt — un squelette de
   * projet arrivait amputé de ses branches nues. Ce n'est pas à nous de décider
   * qu'un dossier vide ne compte pas : il a été déposé, il fait partie de ce
   * qu'on a montré.
   *
   * Seuls les dossiers réellement vides sont envoyés : les autres naissent de
   * l'écriture des fichiers qu'ils contiennent, et les recréer coûterait une
   * requête pour rien.
   */
  async function fichiersDeposes(dataTransfer) {
    const entrees = [...(dataTransfer.items ?? [])]
      .filter((i) => i.kind === "file")
      .map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null))
      .filter(Boolean);

    if (entrees.length === 0) {
      // Repli : un navigateur qui n'expose pas les entrées ne rend que des
      // fichiers simples. Mieux vaut les accepter que de refuser le geste entier.
      return { fichiers: [...(dataTransfer.files ?? [])].map((f) => ({ chemin: f.name, fichier: f })), dossiers: [] };
    }

    const sous = await Promise.all(entrees.map((e) => aplatirEntree(e)));
    const fichiers = sous.flatMap((s) => s.fichiers);
    const tousDossiers = sous.flatMap((s) => s.dossiers);

    // Sans fichier en dessous : rien ne le fera naître.
    const sansFichier = tousDossiers.filter((d) => !fichiers.some((f) => f.chemin.startsWith(`${d}/`)));
    /* On ne garde que les FEUILLES. « assets » qui ne contient que « images » et
       « fontes » n'a pas à être demandé : créer ses enfants le crée. Le compter
       gonflerait l'annonce (« 4 dossiers vides » pour trois) et coûterait une
       requête pour rien. */
    const dossiers = sansFichier.filter((d) => !sansFichier.some((autre) => autre.startsWith(`${d}/`)));
    return { fichiers, dossiers };
  }

  function estUnDepotDeFichiers(event) {
    return [...(event.dataTransfer?.types ?? [])].includes("Files");
  }

  /* ---- Ce que le reste de l'application peut utiliser ----
     Un objet unique plutôt que des globales éparses : on voit d'un coup d'œil ce
     que ce module promet, et app.js le déballe en une ligne. */
  window.AllkinExplorer = {
    formatSize,
    formaterOctets,
    formatDateTime,
    joinDataPath,
    isInTrash,
    dataFileUrl,
    typeDeFichier,
    estUneArchive,
    estUnScript,
    sortedEntries,
    fichiersDeposes,
    estUnDepotDeFichiers,
  };

})();
