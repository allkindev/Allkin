# File explorer

Browse and manage files from Allkin with **one explorer**: an agent's files, the shared folder
and the files of the machine open in the same page, with the same tools. Only what the place
allows differs (see below).

**Several windows**, everywhere: each tab bears the name of the folder it shows — at the root of
an agent's files, the agent's name — and its full path shows on hover. A right click on a folder
offers **Open in a new tab** — one more window, on that folder; when it is open already, its
window comes to the front — and **Add to the workspace**, which keeps that folder in the
workspace without showing it. An agent's “Files” button, like the Explorer button of the home
page, opens the window looked at last.

## “Files” tab of an agent

The folder button on the row of an agent opens its `data/` space:

- navigation by folders (a “Parent folder” row to go up); sort by name, size or date (column
  headers; on a phone, a “Sort” button);
- **everything is done from the header of the page**, with icon buttons: search (the name filter
  only takes a row when you open it), upload files, new folder, new file, selection — Allkin's ⋮
  menu has nothing to offer here;
- **one icon per type**: folder, image, PDF, archive, script, code, data, text… the bin and the
  `Upload` folder have their own;
- a newly created file opens right away;
- **upload** of files and of whole folders by drag and drop, with progress — or through the
  system picker (“Upload” button of the header), the only way on a phone;
- **context menu** (right click, long press, or the ⋯ button of each row): open, open in a new
  tab, add to the workspace, download, copy the path, select, copy, cut, paste, rename, archive,
  extract, new file, new folder, upload, delete;
- **"Add to shortcuts"** in that menu: the file (opened in its editor) or the folder (opened in
  this tab) joins Allkin's shortcuts — sidebar, home page, Shortcuts page. On a script (`.sh`,
  `.py`, `.js`…), "Add a shortcut that runs it" makes it a button that runs it;
- **multiple selection**: “Selection” button of the header, or “Select” on an item. A bar then
  appears with All / Download / Move / Delete / Done — at the bottom of the screen on a phone;
- **bin**: “Empty the bin” in the context menu, when you are inside it;
- every confirmation and input goes through Allkin's windows, and every action answers with a
  bubble;
- **the folder shown follows the disk**: what an agent, a command or another device adds, deletes
  or changes shows by itself, your place, your filter and your selection kept;
- zip/tar **archives**, and download of a folder as a zip;
- **running `.sh` scripts**, with arguments typed in the window — those already used for a script are listed there, a click takes one back —, with the output live, shown as in a terminal (colours, bold, a line of progress redrawn);
- **bin**: what is deleted goes to `Trash/`, which can be emptied separately.

With the *Image editor* integration, the context menu of an image offers **Edit the image**.

A click on a file opens it in the *Text editor* integration if it is installed, and downloads it
otherwise. An archive (zip, tar) opens in the **viewer**, which lists its entries without
extracting it. A text over 8 MB does not open in the page: it is downloaded.

## Shared folder

In the Integrations list of the Allkin menu, **Shared folder** opens `~/.allkin/share`, common to every
agent and every integration: all of them read, write, add and delete there. Same page as an agent's
files, without running scripts. A folder named after an installed integration is that integration's: its
content can change, the folder itself stays. Copying or cutting in an agent's files and pasting
in the shared folder (or the other way round) goes from one to the other.

## Explorer of the machine

From the home page, a walk through the files of the machine: it opens on `~/.allkin`, Allkin's
folder (agents, sessions, backups), and the path bar climbs up to `/` to go wherever the user
Allkin runs as may read. It is the same page as an agent's files. **Read only by default**: you
browse, open, copy the path, download, but nothing is created nor changed — the buttons that
create and the actions that change are greyed; a file opens **read only** in the editor, an
archive in the viewer.

The double button **Read only | Normal**, at the right of the bar, switches the explorer to
**normal mode**, after a confirmation, in the same window: create, rename, copy, move, upload,
archive, edit in the editors, wherever Allkin's user may write.
What is deleted goes to the bin, `~/.allkin/Trash/`, wherever it comes from. The setting holds
for the whole installation, on every device, and the server refuses every change in read-only
mode. The **Read only** button goes back.

In both modes, out of reach — marked with a padlock, refused by the server:

- the **secrets**: Allkin's own (`config.json`, `sessions.json`, `services/` of `~/.allkin`), the
  key that signs the catalogues (`~/.allkin-signing/`), the session of Claude Code
  (`~/.claude/.credentials.json`) and the folders of SSH and GPG keys (`.ssh`, `.gnupg`): their
  names are listed, their content is neither read, copied nor changed;
- the **files of the system** (`/proc`, `/sys`, `/dev`) and what is **neither a file nor a
  folder**, like the socket of the terminal (`allkin.sock`): neither opened nor changed;
- the **event log** (`~/.allkin/journal/`): it opens in the viewer, it is never changed;
- a **folder that holds one of them**, taken as a whole: neither copied, archived, downloaded,
  moved nor deleted.

What the system does not let Allkin's user read — a file without the right to read
(`/var/log/btmp`), a folder it may not open (`/root`) — carries a padlock too: a click tells why
instead of opening it. A file it may read but not change (most of those of `/etc` and `/var`)
opens read only in the editor.

**Edit as root**: where Allkin's user may use sudo without a password (an installation by
Allkin's script), a right click on such a file, in normal mode, opens it in the editor with
root's rights, for that window. Nothing else goes through root: no creation, no deletion, no
move. The secrets (the system's passwords, private keys of SSH, TLS, WireGuard, Tailscale…) stay
out of reach, root included; the rules of sudo are read, never changed; every save made as root
is written in the event log.

No script runs from the explorer, and an HTML page there is read as source. Every change, and
every refusal, is written in the event log.

## Without this integration

No more Files tab nor explorer: the folder button of the agents and the “Explorer” button of the
home page disappear. The agents themselves keep access to their files according to their rights.

## Permission requested

- **Allkin interface** — the integration runs in Allkin's page, with your session.
