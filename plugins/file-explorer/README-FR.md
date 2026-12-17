# Explorateur de fichiers

Parcourir et gérer les fichiers depuis Allkin, avec **un seul explorateur** : les fichiers d'un
agent, le dossier partagé et ceux de la machine s'ouvrent dans la même page, avec les mêmes
outils. Seul ce que le lieu permet change (voir plus bas).

**Plusieurs fenêtres**, partout : chaque onglet porte le nom du dossier qu'il montre — à la racine
des fichiers d'un agent, le nom de l'agent — et son chemin complet s'affiche au survol. Un clic
droit sur un dossier propose **Ouvrir dans un nouvel onglet** — une fenêtre de plus, sur ce
dossier ; s'il est déjà ouvert, sa fenêtre revient au premier plan — et **Ajouter au workspace**,
qui garde ce dossier dans le workspace sans l'afficher. Le bouton « Fichiers » d'un agent, comme
le bouton Explorateur de l'accueil, rouvre la dernière fenêtre consultée.

## Onglet « Fichiers » d'un agent

Le bouton dossier sur la ligne d'un agent ouvre son espace `data/` :

- navigation par dossiers (une ligne « Dossier parent » pour remonter) ; tri par nom, taille ou
  date (en-têtes de colonnes ; sur téléphone, un bouton « Trier ») ;
- **tout se fait depuis l'en-tête de la page**, en boutons icône : rechercher (le filtre par nom
  ne prend une ligne que quand on l'ouvre), déposer des fichiers, nouveau dossier, nouveau fichier,
  sélection — le menu ⋮ d'Allkin n'a rien à proposer ici ;
- une **icône par type** : dossier, image, PDF, archive, script, code, données, texte… la
  corbeille et le dossier `Upload` ont la leur ;
- un fichier créé s'ouvre aussitôt ;
- **dépôt** de fichiers et de dossiers entiers par glisser-déposer, avec progression — ou par le
  sélecteur du système (bouton « Déposer » de l'en-tête), la seule façon sur téléphone ;
- **menu contextuel** (clic droit, appui long, ou le bouton ⋯ de chaque ligne) : ouvrir, ouvrir
  dans un nouvel onglet, ajouter au workspace, télécharger, copier le chemin, sélectionner,
  copier, couper, coller, renommer, archiver, extraire, nouveau fichier, nouveau dossier,
  déposer, supprimer ;
- **« Ajouter aux raccourcis »** dans ce menu : le fichier (ouvert dans son éditeur) ou le
  dossier (ouvert dans cet onglet) rejoint les raccourcis d'Allkin — barre latérale, accueil,
  page Raccourcis. Sur un script (`.sh`, `.py`, `.js`…), « Ajouter un raccourci qui l'exécute »
  en fait un bouton qui le lance ;
- **sélection multiple** : bouton « Sélection » de l'en-tête, ou « Sélectionner » sur un
  élément. Une barre apparaît alors avec Tout / Télécharger / Déplacer / Supprimer / Terminé — au
  pied de l'écran sur téléphone ;
- **corbeille** : « Vider la corbeille » dans le menu contextuel, quand on est dedans ;
- toutes les confirmations et saisies passent par les fenêtres d'Allkin, et chaque action
  répond par une bulle ;
- **le dossier affiché suit le disque** : ce qu'un agent, une commande ou un autre appareil ajoute,
  supprime ou modifie apparaît tout seul, sans perdre votre place, votre filtre ni votre sélection ;
- **archives** zip/tar, et téléchargement d'un dossier en zip ;
- **exécution de scripts** `.sh`, avec des arguments saisis dans la fenêtre — ceux déjà utilisés pour un script y sont listés, un clic en reprend un —, avec la sortie en direct, affichée comme dans un terminal (couleurs, gras, ligne de progression redessinée) ;
- **corbeille** : ce qui est supprimé part dans `Trash/`, vidable à part.

Avec l'intégration *Éditeur d'images*, le menu contextuel d'une image propose **Modifier l'image**.

Un clic sur un fichier l'ouvre dans l'intégration *Éditeur de texte* si elle est installée, et le
télécharge sinon. Une archive (zip, tar) s'ouvre dans le **visualiseur**, qui liste son contenu
sans l'extraire. Un texte de plus de 8 Mo ne s'ouvre pas dans la page : on le télécharge.

## Dossier partagé

Dans la liste Intégrations du menu Allkin, **Dossier partagé** ouvre `~/.allkin/share`, commun à tous
les agents et à toutes les intégrations : chacun y lit, écrit, ajoute et supprime. Même page que les
fichiers d'un agent, sans exécution de scripts. Un dossier qui porte le nom d'une intégration installée
est le sien : son contenu se modifie, le dossier lui-même reste. Copier ou couper dans les fichiers
d'un agent puis coller dans le dossier partagé (ou l'inverse) passe d'un espace à l'autre.

## Explorateur de la machine

Depuis l'accueil, un parcours des fichiers de la machine : il s'ouvre sur `~/.allkin`, le dossier
d'Allkin (agents, sessions, sauvegardes), et la barre de chemin remonte jusqu'à `/` pour aller
partout où l'utilisateur sous lequel tourne Allkin peut lire. C'est la même page que les fichiers
d'un agent. **Par défaut en lecture seule** : on parcourt, on ouvre, on copie le chemin, on
télécharge, mais rien ne se crée ni ne se modifie — les boutons de création et les actions qui
modifient sont grisés ; un fichier s'ouvre **en lecture seule** dans l'éditeur, une archive dans
le visualiseur.

Le double bouton **Lecture seule | Normal**, à droite de la barre, passe l'explorateur en **mode
normal**, après confirmation, dans la même fenêtre : créer, renommer, copier, déplacer, déposer,
archiver, modifier dans les éditeurs, partout où
l'utilisateur d'Allkin a le droit d'écrire. Ce qui est supprimé part dans la corbeille
`~/.allkin/Trash/`, d'où qu'il vienne. Le réglage vaut pour toute l'installation, sur tous les
appareils, et le serveur refuse toute modification en lecture seule. Le bouton **Lecture seule**
y revient.

Dans les deux modes, restent hors d'atteinte — marqués d'un cadenas, le serveur les refuse :

- les **secrets** : ceux d'Allkin (`config.json`, `sessions.json`, `services/` de `~/.allkin`), la
  clé qui signe les catalogues (`~/.allkin-signing/`), la session de Claude Code
  (`~/.claude/.credentials.json`) et les dossiers de clés SSH et GPG (`.ssh`, `.gnupg`) : leur nom
  est listé, leur contenu n'est ni lu, ni copié, ni modifié ;
- les **fichiers du système** (`/proc`, `/sys`, `/dev`) et ce qui n'est **ni un fichier ni un
  dossier**, comme la socket du terminal (`allkin.sock`) : ni ouverts, ni modifiés ;
- le **journal d'événements** (`~/.allkin/journal/`) : il s'ouvre dans le visualiseur, il ne se
  modifie pas ;
- un **dossier qui contient l'un d'eux**, pris d'un bloc : ni copié, ni archivé, ni téléchargé, ni
  déplacé, ni supprimé.

Ce que le système ne laisse pas lire à l'utilisateur d'Allkin — un fichier sans droit de lecture
(`/var/log/btmp`), un dossier qu'il ne peut pas ouvrir (`/root`) — porte aussi un cadenas : un clic
en dit la raison au lieu de l'ouvrir. Un fichier qu'il peut lire sans avoir le droit de le modifier
(la plupart de ceux de `/etc` et de `/var`) s'ouvre en lecture seule dans l'éditeur.

**Modifier en tant que root** : quand l'utilisateur d'Allkin peut utiliser sudo sans mot de passe
(c'est le cas d'une installation par le script d'Allkin), un clic droit sur un tel fichier, en mode
normal, l'ouvre dans l'éditeur avec les droits de root, le temps de cette fenêtre. Rien d'autre ne
passe par root : ni création, ni suppression, ni déplacement. Les secrets (mots de passe du
système, clés privées SSH, TLS, WireGuard, Tailscale…) restent hors d'atteinte, même pour root ;
les règles de sudo se lisent sans se modifier ; chaque enregistrement fait en root est inscrit au
journal d'événements.

Aucun script ne s'exécute depuis l'explorateur, et une page HTML s'y lit en code source. Chaque
modification, et chaque refus, est inscrit au journal d'événements.

## Sans cette intégration

Plus d'onglet Fichiers ni d'explorateur : le bouton dossier des agents et le bouton « Explorateur »
de l'accueil disparaissent. Les agents, eux, gardent l'accès à leurs fichiers selon leurs droits.

## Droit demandé

- **Interface d'Allkin** — l'intégration s'exécute dans la page d'Allkin, avec votre session.
