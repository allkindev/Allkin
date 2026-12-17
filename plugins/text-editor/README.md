# Text editor

Opens a file of an agent's folder in its own tab.

## Code editor

Every text file opens in the code editor — **80 highlighted languages** (JavaScript,
TypeScript, Python, PHP, Go, Rust, Java, Kotlin, Swift, C/C++, C#, Ruby, SQL, YAML, JSON,
HTML/XML, CSS/SCSS, shell, PowerShell, Dockerfile, Makefile, Nginx, LaTeX…), by highlight.js.

- **Language**: detected from the name of the file (extension, `Dockerfile`, `Makefile`, `.env`…)
  or, failing that, guessed from the content. The selector in the header lets you **choose it by
  hand**; the choice is remembered for this file on this device. “Plain text” turns highlighting
  off.
- **Line numbers**, word wrap (button; on by default for plain text), adjustable font size,
  full screen.
- **Find and replace** (Ctrl+F, Ctrl+H): next/previous match, match case, replace one or all;
  **go to line** (Ctrl+G).
- **Writing code**: Tab / Shift+Tab indent the selection (detected unit: tab or spaces), Enter
  keeps the indentation and opens a block after `{`, `[`, `(` or `:`, Ctrl+/ comments or
  uncomments (syntax of the language), Ctrl+D duplicates the line, Ctrl+S saves right away.
  Undo (Ctrl+Z) remains the browser's.
- **Status bar**: line and column, number of lines, indentation, language.
- **Saved as you type** — no “Save” button.

## Markdown, HTML pages, images, PDF

- **Markdown** opens formatted; “Edit” switches to the Markdown editor if the *Markdown editor*
  integration is installed, to the code editor otherwise. The images and files added to it are stored
  next to the document, in `images/` and `fichiers/`.
- **HTML pages** open as a browser shows them — their scripts, their styles, the pictures and
  files beside them; “Edit” shows the source in the code editor, “Preview” comes back to the
  page. The page runs apart from Allkin: it reaches nothing of your session, and no file but
  those of its folder. A button reloads it after a change; it can be seen full screen too.
- **Images and PDF**: a plain viewer.
- **Sounds** (mp3, wav, ogg, opus, flac, m4a, aac): they play where they are, without being
  downloaded first — the wave to move in, 10 seconds back and forward, the speed, the volume, and
  the other sounds of the folder. The sound goes on when you leave the tab: an icon at the top
  right of Allkin opens the player from any page.
- Copy the content or the path, download the file.
- **Full screen**: the last button of the bar, at its right end, for every text — code, plain
  text, Markdown written or read, an HTML page. The file then takes the whole window of Allkin,
  tab bar and sidebar included; Esc or the same button leaves it.

Up to six files open per agent: beyond that, the oldest one is closed (after saving).

## Files of the machine

Opened from the explorer of the machine, a file that may not be changed from here — the explorer
read only, the event log, a file Allkin's user may not write — opens **read only**: it is read,
searched, copied, nothing changes. The header's "Read only" badge gives the reason (on a phone, a
padlock: tap it). Such a file is read again each time it is shown, and an HTML page of the machine
opens on its source, never as a page.

Opened by « Edit as root » (right click in the explorer), a file is read and saved with root's
rights: an orange **ROOT** badge says so beside the state of saving (tap it on a phone to read
what it means), and every save is written in the event log. Those rights hold for that window
only: a reload of the page forgets them.

## For other integrations

The `code-highlight` capability: `highlight(text, language)`, `languageForFilename(name)`,
`languages()`. The explorer uses it to show a script before running it.

`hljs.js` is built from `node_modules/highlight.js` of the allkin repository by
`scripts/hljs-entry.mjs` (the command is at the top of the file).

## Without this integration

No file tab any more: clicking a file in the explorer downloads it.

## Right requested

- **Allkin interface** — the integration runs inside the Allkin page, with your session.
