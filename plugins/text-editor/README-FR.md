# Éditeur de texte

Ouvre un fichier du dossier d'un agent dans son propre onglet.

## Éditeur de code

Tout fichier texte s'ouvre dans l'éditeur de code — **80 langages colorés** (JavaScript,
TypeScript, Python, PHP, Go, Rust, Java, Kotlin, Swift, C/C++, C#, Ruby, SQL, YAML, JSON,
HTML/XML, CSS/SCSS, shell, PowerShell, Dockerfile, Makefile, Nginx, LaTeX…), par highlight.js.

- **Langage** : détecté d'après le nom du fichier (extension, `Dockerfile`, `Makefile`, `.env`…)
  ou, à défaut, deviné au contenu. Le sélecteur de l'en-tête permet de le **choisir à la main** ;
  le choix est retenu pour ce fichier sur cet appareil. « Texte brut » désactive la coloration.
- **Numéros de ligne**, retour à la ligne automatique (bouton ; d'office pour le texte brut),
  taille de police réglable.
- **Rechercher / remplacer** (Ctrl+F, Ctrl+H) : occurrence suivante/précédente, respect de la
  casse, remplacer une ou toutes ; **aller à la ligne** (Ctrl+G).
- **Écrire du code** : Tab / Maj+Tab indentent la sélection (unité détectée : tabulation ou
  espaces), Entrée conserve l'indentation et ouvre un bloc après `{`, `[`, `(` ou `:`,
  Ctrl+/ commente ou décommente (syntaxe du langage), Ctrl+D duplique la ligne, Ctrl+S enregistre
  tout de suite. L'annulation (Ctrl+Z) reste celle du navigateur.
- **Barre d'état** : ligne et colonne, nombre de lignes, indentation, langage.
- **Enregistrement au fil de la frappe** — aucun bouton « Enregistrer ».

## Markdown, pages HTML, images, PDF

- **Markdown** s'ouvre mis en forme ; « Éditer » passe dans l'éditeur markdown si l'intégration
  *Éditeur markdown* est installée, dans l'éditeur de code sinon. Les images et fichiers qu'on y
  ajoute sont rangés à côté du document, dans `images/` et `fichiers/`.
- **Pages HTML** : elles s'ouvrent comme dans un navigateur — leurs scripts, leurs styles, les
  images et fichiers posés à côté ; « Éditer » montre la source dans l'éditeur de code,
  « Aperçu » revient à la page. La page tourne à l'écart d'Allkin : elle n'atteint rien de votre
  session, ni aucun fichier hors de son dossier. Un bouton la recharge après une modification.
- **Images et PDF** : simple visionneuse.
- **Sons** (mp3, wav, ogg, opus, flac, m4a, aac) : ils s'écoutent là où ils sont, sans les
  télécharger — l'onde pour se déplacer, 10 secondes en arrière et en avant, la vitesse, le
  volume, et les autres sons du dossier. Le son continue quand vous quittez l'onglet : une icône
  en haut à droite d'Allkin ouvre le lecteur depuis n'importe quelle page.
- Copier le contenu ou le chemin, télécharger le fichier.
- **Plein écran** : le dernier bouton de la barre, tout à droite, pour tout texte — code, texte
  brut, markdown en écriture comme en lecture, page HTML. Le fichier occupe alors toute la
  fenêtre d'Allkin, barre d'onglets et barre latérale comprises ; Échap ou le même bouton en sort.

Jusqu'à six fichiers ouverts par agent : au-delà, le plus ancien est fermé (après enregistrement).

## Fichiers de la machine

Ouvert depuis l'explorateur de la machine, un fichier qui ne peut pas être modifié d'ici —
l'explorateur en lecture seule, le journal d'événements, un fichier que l'utilisateur d'Allkin n'a
pas le droit d'écrire — s'ouvre **en lecture seule** : on le lit, on y cherche, on le copie, rien
ne change. Le badge « Lecture seule » de l'en-tête en donne la raison (sur téléphone, un cadenas :
touchez-le). Un tel fichier est relu à chaque affichage, et une page HTML de la machine s'ouvre sur
son code source, jamais comme une page.

Ouvert par « Modifier en tant que root » (clic droit dans l'explorateur), un fichier est lu et
enregistré avec les droits de root : un badge orange **ROOT** le signale à côté de l'état
d'enregistrement (touchez-le sur téléphone pour en lire le sens), et chaque enregistrement est
inscrit au journal d'événements. Ces droits ne valent que pour cette fenêtre : un rechargement de
la page les oublie.

## Pour les autres intégrations

La capacité `code-highlight` : `highlight(texte, langage)`, `languageForFilename(nom)`,
`languages()`. L'explorateur s'en sert pour montrer un script avant de l'exécuter.

`hljs.js` est construit depuis `node_modules/highlight.js` du dépôt allkin par
`scripts/hljs-entry.mjs` (la commande est en tête du fichier).

## Sans cette intégration

Plus d'onglet fichier : cliquer sur un fichier dans l'explorateur le télécharge.

## Droit demandé

- **Interface d'Allkin** — l'intégration s'exécute dans la page d'Allkin, avec votre session.
