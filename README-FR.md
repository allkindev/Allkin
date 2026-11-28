# Allkin

[English](README.md) · **Français** · [Español](README-ES.md) · [Deutsch](README-DE.md)

Une interface dans votre navigateur pour gérer et orchestrer vos agents IA.

- Développé autour du SDK Anthropic
- Multi-fournisseurs d'IA
- Des agents qui communiquent entre eux, quel que soit leur fournisseur
- Tout un environnement de travail directement intégré à l'interface

**Avertissement**

Allkin est à un stade très précoce de son évolution, c'est pour cela que nous sollicitons les
utilisateurs pour publier leur retour sur le [forum](https://forum.allk.in). Toute idée ou
remarque nous permettra d'améliorer Allkin.

Nous veillons à proposer une solution sécurisée, mais il reste préférable de ne pas exposer votre
machine Allkin publiquement sur Internet. À la place, privilégiez un réseau privé de type ZeroTier
ou Tailscale (client intégré). L'utilisation de l'IA via un agent Administrateur est recommandée
pour évaluer le niveau de sécurité de votre machine Allkin. Vous pouvez directement dire à votre
agent Administrateur quels points doivent être vérifiés et à quelle fréquence. Il peut même créer
une tâche récurrente pour planifier des vérifications.

Documentation complète : [docs.allk.in](https://docs.allk.in).

<table>
  <tr>
    <th>Accueil</th>
    <th>Une conversation</th>
    <th>Le profil d'un agent</th>
  </tr>
  <tr>
    <td>
      <a href=".github/screenshots/home-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/home-dark.webp">
          <img src=".github/screenshots/home-light.webp" width="270" alt="La page d'accueil : ce que font les agents, la consommation, la machine, les sauvegardes, les raccourcis">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/conversation-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/conversation-dark.webp">
          <img src=".github/screenshots/conversation-light.webp" width="270" alt="Une conversation avec un agent qui trouve pourquoi une sauvegarde a échoué et la répare">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/profile-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/profile-dark.webp">
          <img src=".github/screenshots/profile-light.webp" width="270" alt="Le profil d'un agent : sa consommation, son moteur, son rôle, sa mémoire, ses relations et ses fichiers">
        </picture>
      </a>
    </td>
  </tr>
</table>

## Prérequis

- Linux sur x86_64 ou arm64, avec glibc 2.28 ou plus récent, ou musl (Alpine 3.21 ou plus récent).
- 1 Go de mémoire (2 Go ou plus recommandés) et 2 Go d'espace disque libre (5 Go recommandés).
- `systemd` pour faire tourner Allkin comme un service (facultatif : Allkin se lance aussi à la
  main).
- Un accès root (`sudo`) : l'installation crée un utilisateur et installe des paquets. Allkin
  prend le contrôle total de la machine : installez-le sur une machine que vous lui confiez.
- Node.js 22 ou plus récent et npm. Le script d'installation les installe s'ils manquent : depuis
  la distribution quand elle en fournit une version récente (Fedora, Arch, Alpine), sinon avec
  les binaires officiels de nodejs.org.
- Une clé d'API Anthropic, ou un fournisseur compatible (OpenRouter, Ollama, un point d'entrée
  personnalisé). Elle se saisit dans le navigateur, jamais en ligne de commande.

## Installation

Une seule commande, sur une machine neuve :

```bash
curl -fsSL https://allk.in/install.sh | sudo sh
```

Allkin tourne sous un utilisateur dédié, `allkin`, membre du groupe sudo et autorisé à utiliser
sudo sans mot de passe : jamais en root, jamais sous le compte d'une personne. Le script vérifie
d'abord la machine (système, processeur, mémoire, disque, réseau, source du code, port 9191) et
s'arrête, sans avoir rien modifié, si Allkin ne peut pas y tourner. Il crée ensuite cet
utilisateur, installe les prérequis manquants, télécharge la dernière version dans
`/home/allkin/allkin`, la compile, expose la commande `allkin` de cet utilisateur, crée le mot de
passe de première connexion de l'interface web et démarre Allkin comme un service système
tournant sous `allkin`. Il demande une confirmation avant de toucher à la machine (`--yes` :
aucune) ; chaque action s'affiche sur sa propre ligne, les détails vont dans un fichier journal.

Le script peut être lu avant d'être lancé : `curl -fsSL https://allk.in/install.sh -o install.sh`,
puis `sudo sh install.sh`. `--from <dossier ou archive .tar.gz>` installe une copie locale du code
au lieu de la télécharger. Relancer le script répare une installation (utilisateur, sudo,
compilation, commande, service) et laisse le code tel qu'il est. Sans `systemd`, Allkin est
installé et utilisable ; seul le service reste à configurer avec l'init de la machine. Sur une
machine sans `sudo`, lancez le script en root.

### Premier démarrage

Ouvrez `http://<hôte>:9191`, connectez-vous avec le mot de passe de première connexion affiché
à la fin de l'installation et saisissez les informations demandées.

La commande `allkin` appartient à l'utilisateur `allkin` : `sudo -iu allkin` ouvre son shell.

```
allkin serve                  démarre Allkin (agents et interface web sur le port 9191)
allkin serve --install        installe le service systemd (fait par le script d'installation)
allkin serve --set-password   réinitialise le mot de passe de l'interface web
allkin update                 installe la dernière version (--check : regarde seulement)
allkin <agent> "<message>"    ouvre une discussion avec un agent (le message est facultatif)
allkin --help                 le reste
```

## Mise à jour

Allkin suit les versions publiées. Dans l'interface web, **Paramètres > Système** affiche la
version installée, en cherche une nouvelle à la demande ou à intervalles réguliers, montre ses
notes de version et l'installe : téléchargement, compilation à côté de la version en service,
bascule, redémarrage du service.

La même chose depuis un terminal ou une tâche planifiée :

```bash
sudo -iu allkin allkin update
```

La version précédente reste dans `/home/allkin/allkin.previous` jusqu'à la mise à jour suivante.
Pour y revenir, arrêtez le service, échangez les deux dossiers et redémarrez-le, en tant
qu'`allkin` (`sudo -iu allkin`) :

```bash
sudo systemctl stop allkin && mv ~/allkin ~/allkin.broken && mv ~/allkin.previous ~/allkin && sudo systemctl start allkin
```

## Licence

Allkin est publié sous la [PolyForm Shield License 1.0.0](LICENSE) : vous pouvez le télécharger,
l'installer, le modifier et le partager pour tout usage, personnel ou commercial, sauf pour
fournir un produit ou un service qui concurrence Allkin. Une licence commerciale sans cette
restriction est disponible auprès d'[allk.in](https://allk.in).
