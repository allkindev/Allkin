# Allkin

**English** · [Français](README-FR.md) · [Español](README-ES.md) · [Deutsch](README-DE.md)

An interface in your browser to manage and orchestrate your AI agents.

- Built around the Anthropic SDK
- Multiple AI providers
- Agents that talk to each other, whatever their provider
- A whole work environment built right into the interface

**Warning**

Allkin is at a very early stage of its development, which is why we ask users to post their
feedback on the [forum](https://forum.allk.in). Every idea or remark will help us improve Allkin.

We take care to offer a secure solution, but it is still better not to expose your Allkin machine
publicly on the Internet. Instead, prefer a private network such as ZeroTier or Tailscale (client
built in). Using AI through an Administrator agent is recommended to assess the security level of
your Allkin machine. You can tell your Administrator agent directly which points must be checked
and how often. It can even create a recurring task to schedule checks.

Full documentation: [docs.allk.in](https://docs.allk.in).

<table>
  <tr>
    <th>Home</th>
    <th>A conversation</th>
    <th>An agent's profile</th>
  </tr>
  <tr>
    <td>
      <a href=".github/screenshots/home-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/home-dark.webp">
          <img src=".github/screenshots/home-light.webp" width="270" alt="The home page: what the agents are doing, consumption, the machine, backups, shortcuts">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/conversation-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/conversation-dark.webp">
          <img src=".github/screenshots/conversation-light.webp" width="270" alt="A conversation with an agent that finds why a backup failed and fixes it">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/profile-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/profile-dark.webp">
          <img src=".github/screenshots/profile-light.webp" width="270" alt="An agent's profile: its consumption, engine, role, memory, relations and files">
        </picture>
      </a>
    </td>
  </tr>
</table>

## Requirements

- Linux on x86_64 or arm64, with glibc 2.28 or later, or musl (Alpine 3.21 or later).
- 1 GB of memory (2 GB or more recommended) and 2 GB of free disk space (5 GB recommended).
- `systemd` to run Allkin as a service (optional: Allkin also runs by hand).
- Root access (`sudo`): the installation creates a user and installs packages. Allkin takes full
  control of the machine: install it on a machine you entrust to it.
- Node.js 22 or later and npm. The install script installs them when missing: from the
  distribution where it ships a recent one (Fedora, Arch, Alpine), otherwise the official
  binaries of nodejs.org.
- An Anthropic API key, or a compatible provider (OpenRouter, Ollama, a custom endpoint). It is
  entered in the browser, never on the command line.

## Installation

One command, on a fresh machine:

```bash
curl -fsSL https://allk.in/install.sh | sudo sh
```

Allkin runs as a dedicated user, `allkin`, member of the sudo group and allowed to use sudo
without a password: never as root, never under a person's account. The script first checks the
machine (system, processor, memory, disk, network, the source of the code, port 9191) and stops,
having changed nothing, if Allkin cannot run there. Then it creates that user, installs the missing prerequisites, downloads the latest release into
`/home/allkin/allkin`, builds it, exposes the `allkin` command of that user, creates the first
sign-in password of the web interface and starts Allkin as a system service running as `allkin`.
It asks for one confirmation before touching the machine (`--yes`: none); each action shows on
a line of its own, the details go to a log file.

The script can be read before it runs: `curl -fsSL https://allk.in/install.sh -o install.sh`,
then `sudo sh install.sh`. `--from <folder or .tar.gz archive>` installs a local copy of the code
instead of downloading it. Running the script again repairs an installation (user, sudo, build,
command, service) and leaves the code as it is. Without `systemd`, Allkin is installed and
usable; only the service is left to set up with the machine's own init. On a machine without
`sudo`, run the script as root.

### First start

Open `http://<host>:9191`, sign in with the first sign-in password printed at the end of the
installation and enter the information you are asked for.

The `allkin` command belongs to the `allkin` user: `sudo -iu allkin` opens its shell.

```
allkin serve                  starts Allkin (agents and web interface on port 9191)
allkin serve --install        installs the systemd service (done by the install script)
allkin serve --set-password   resets the password of the web interface
allkin update                 installs the latest version (--check: only looks)
allkin <agent> "<message>"    opens a chat with an agent (the message is optional)
allkin --help                 the rest
```

## Updating

Allkin follows the published releases. From the web interface, **Settings > System** shows the
installed version, looks for a new one on request or on a schedule, shows its release notes and
installs it: download, build next to the running version, switch, restart of the service.

The same from a terminal or a scheduled task:

```bash
sudo -iu allkin allkin update
```

The previous version stays in `/home/allkin/allkin.previous` until the next update. To go back
to it, stop the service, swap the two folders and start it again, as `allkin`
(`sudo -iu allkin`):

```bash
sudo systemctl stop allkin && mv ~/allkin ~/allkin.broken && mv ~/allkin.previous ~/allkin && sudo systemctl start allkin
```

## License

Allkin is published under the [PolyForm Shield License 1.0.0](LICENSE): you may download,
install, change and share it for any purpose, personal or commercial, except to provide a
product or service that competes with Allkin. A commercial license without that restriction
is available from [allk.in](https://allk.in).
