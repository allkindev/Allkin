/**
 * Commands typed in the send box of a conversation (2026-11-18):
 * "/" at the head of the box opens
 * a list above it, typing filters it, the arrows walk it, Enter runs the
 * command and Tab completes its name.
 *
 * Two kinds, one list:
 *   - a command of the conversation's own controls (/new, /stop, /model…) is
 *     a way with the keyboard to what the interface already offers: it
 *     presses the control that does it, through the same routes — it adds no
 *     right, and is offered only while its control is;
 *   - a command of the engine (/compact, /context) leaves as a message: the
 *     server alone reads it as a command (src/engine-commands.ts), and only
 *     in what this box sends. /goal leaves the same way, for the server
 *     itself (src/goals-store.ts): the engine never sees it.
 * Names are English, the same in every language; the descriptions are
 * translated and the filter reads them too. Anything else that begins with
 * "/" — an unknown name, a path — is a message like another.
 */

// Phosphor light, for the commands the icons of the menus (HUB_ICONS) lack.
const SLASH_ICONS = {
  compact: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M198,136a6,6,0,0,1-6,6H64a6,6,0,0,1,0-12H192A6,6,0,0,1,198,136Zm34-54H24a6,6,0,0,0,0,12H232a6,6,0,0,0,0-12Zm-80,96H104a6,6,0,0,0,0,12h48a6,6,0,0,0,0-12Z"/></g>',
  context: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M102,109.5v-72a6,6,0,0,0-8-5.66A102,102,0,0,0,27.7,146.59a6,6,0,0,0,8.9,4.11l62.4-36A6,6,0,0,0,102,109.5ZM90,106l-51.66,29.8Q38,131.91,38,128A90.1,90.1,0,0,1,90,46.42Zm38-80a6,6,0,0,0-6,6v93L42.2,171.46a6,6,0,0,0-2.15,8.22A102,102,0,1,0,128,26Zm0,192a90.48,90.48,0,0,1-74.38-39.31L131,133.61a6,6,0,0,0,3-5.19V38.2A90,90,0,0,1,128,218Z"/></g>',
  goal: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M220.06,84a102.06,102.06,0,1,1-24.31-32.27l24-24a6,6,0,0,1,8.48,8.49l-96,96a6,6,0,1,1-8.48-8.49l29.39-29.4a42,42,0,1,0,16.78,31.24,6,6,0,1,1,12-.68A54,54,0,1,1,161.7,85.83l25.54-25.55a89.91,89.91,0,1,0,22,28.93A6,6,0,1,1,220.06,84Z"/></g>',
  model: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M152,98H104a6,6,0,0,0-6,6v48a6,6,0,0,0,6,6h48a6,6,0,0,0,6-6V104A6,6,0,0,0,152,98Zm-6,48H110V110h36Zm86,0H214V110h18a6,6,0,0,0,0-12H214V56a14,14,0,0,0-14-14H158V24a6,6,0,0,0-12,0V42H110V24a6,6,0,0,0-12,0V42H56A14,14,0,0,0,42,56V98H24a6,6,0,0,0,0,12H42v36H24a6,6,0,0,0,0,12H42v42a14,14,0,0,0,14,14H98v18a6,6,0,0,0,12,0V214h36v18a6,6,0,0,0,12,0V214h42a14,14,0,0,0,14-14V158h18a6,6,0,0,0,0-12Zm-30,54a2,2,0,0,1-2,2H56a2,2,0,0,1-2-2V56a2,2,0,0,1,2-2H200a2,2,0,0,1,2,2Z"/></g>',
  effort: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M205.65,74.08A109.26,109.26,0,0,0,128,42h-.39C67.17,42.21,18,92.06,18,153.13V176a14,14,0,0,0,14,14H224a14,14,0,0,0,14-14V152A109.3,109.3,0,0,0,205.65,74.08ZM226,176a2,2,0,0,1-2,2H115.78l57.07-78.47a6,6,0,0,0-9.7-7.06L100.94,178H32a2,2,0,0,1-2-2V153.13A102.36,102.36,0,0,1,30.62,142H56a6,6,0,0,0,0-12H32.71C42.6,88.4,78.53,56.86,122,54.19V80a6,6,0,0,0,12,0V54.19A98.05,98.05,0,0,1,223.53,130H200a6,6,0,0,0,0,12h25.5c.33,3.3.5,6.64.5,10Z"/></g>',
  thinking: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M246,124a54.13,54.13,0,0,0-32-49.33V72a46,46,0,0,0-86-22.67A46,46,0,0,0,42,72v2.67a54,54,0,0,0,0,98.63V176a46,46,0,0,0,86,22.67A46,46,0,0,0,214,176v-2.7A54.07,54.07,0,0,0,246,124ZM88,210a34,34,0,0,1-34-32.94A53.67,53.67,0,0,0,64,178h8a6,6,0,0,0,0-12H64A42,42,0,0,1,50,84.39a6,6,0,0,0,4-5.66V72a34,34,0,0,1,68,0v73.05A45.89,45.89,0,0,0,88,130a6,6,0,0,0,0,12,34,34,0,0,1,0,68Zm104-44h-8a6,6,0,0,0,0,12h8a53.67,53.67,0,0,0,10-.94A34,34,0,1,1,168,142a6,6,0,0,0,0-12,45.89,45.89,0,0,0-34,15.05V72a34,34,0,0,1,68,0v6.73a6,6,0,0,0,4,5.66A42,42,0,0,1,192,166Zm14-54a6,6,0,0,1-6,6h-4a34,34,0,0,1-34-34V80a6,6,0,0,1,12,0v4a22,22,0,0,0,22,22h4A6,6,0,0,1,206,112ZM60,118H56a6,6,0,0,1,0-12h4A22,22,0,0,0,82,84V80a6,6,0,0,1,12,0v4A34,34,0,0,1,60,118Z"/></g>',
  help: '<g transform="scale(0.09375)" fill="currentColor" stroke="none"><path d="M138,180a10,10,0,1,1-10-10A10,10,0,0,1,138,180ZM128,74c-21,0-38,15.25-38,34v4a6,6,0,0,0,12,0v-4c0-12.13,11.66-22,26-22s26,9.87,26,22-11.66,22-26,22a6,6,0,0,0-6,6v8a6,6,0,0,0,12,0v-2.42c18.11-2.58,32-16.66,32-33.58C166,89.25,149,74,128,74Zm102,54A102,102,0,1,1,128,26,102.12,102.12,0,0,1,230,128Zm-12,0a90,90,0,1,0-90,90A90.1,90.1,0,0,0,218,128Z"/></g>',
};

/** True while its control is on screen: a command is offered where its button is. */
function slashControlShown(id) {
  const control = el(id);
  return Boolean(control && control.offsetParent !== null && !control.disabled);
}

/** The conversation's own composer — not one borrowed by another window. */
function slashAtHome() {
  return !chatLoan.owner;
}

/* `engine`: sent as a message, the server reads it. `args`: what may follow
   its name (the key of its hint). `run`: what a command of the page does. */
const SLASH_COMMANDS = [
  { name: "compact", detail: true, engine: true, args: "chat.command.compact.hint" },
  { name: "context", detail: true, engine: true },
  { name: "goal", detail: true, engine: true, args: "chat.command.goal.hint", available: slashAtHome },
  { name: "new", detail: true, hub: "plus", available: () => slashAtHome() && slashControlShown("plus-btn"), run: () => void startNewSession() },
  { name: "stop", hub: "stop", available: () => slashControlShown("stop-btn"), run: () => el("stop-btn").click() },
  { name: "model", available: () => slashAtHome() && slashControlShown("model-picker-btn"), run: () => el("model-picker-btn").click() },
  // Effort and thinking are chosen in the model's window (2026-12-20).
  { name: "effort", detail: true, available: () => slashControlShown("model-picker-btn") && !el("reasoning-row-effort").classList.contains("hidden"), run: () => el("model-picker-btn").click() },
  { name: "thinking", detail: true, available: () => slashControlShown("model-picker-btn") && !el("reasoning-row-thinking").classList.contains("hidden"), run: () => el("model-picker-btn").click() },
  { name: "folder", detail: true, hub: "folder", available: () => slashControlShown("work-folder-btn"), run: () => el("work-folder-btn").click() },
  { name: "help", available: slashAtHome, run: () => openHelpView() },
];

function slashIconSvg(command) {
  if (command.hub) return hubSvg(command.hub, 'class="icon icon-sm"');
  return `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" aria-hidden="true">${SLASH_ICONS[command.name] ?? ""}</svg>`;
}

const slashMenu = { root: null, items: [], active: 0 };

function slashMenuRoot() {
  if (slashMenu.root) return slashMenu.root;
  const root = document.createElement("div");
  root.id = "slash-menu";
  root.className = "chat-pop chat-pop--up slash-menu hidden";
  root.setAttribute("role", "listbox");
  // A press in the list must not take the caret out of the box.
  root.addEventListener("mousedown", (e) => e.preventDefault());
  el("chat-input").closest(".chat-composer").appendChild(root);
  slashMenu.root = root;
  return root;
}

function slashMenuOpen() {
  return Boolean(slashMenu.root) && !slashMenu.root.classList.contains("hidden");
}

function closeSlashMenu() {
  if (!slashMenu.root) return;
  slashMenu.root.classList.add("hidden");
  slashMenu.items = [];
  el("chat-input").removeAttribute("aria-activedescendant");
}

/** What is typed, when it is the beginning of a command: "/" then a name
 *  under way, and nothing else in the box. Null otherwise. */
function slashQuery(value) {
  const match = /^\/([a-z0-9-]*)$/i.exec(value);
  return match ? match[1].toLowerCase() : null;
}

/** The commands offered now that match `query`: the names that begin with
 *  it first, then those that hold it, then those whose description does. */
function slashMatches(query) {
  const wanted = hubMenuSearchText(query);
  const ranked = [];
  for (const command of SLASH_COMMANDS) {
    if (command.available && !command.available()) continue;
    const rank = command.name.startsWith(wanted) ? 0 : command.name.includes(wanted) ? 1 : hubMenuSearchText(t(`chat.command.${command.name}`)).includes(wanted) ? 2 : -1;
    if (rank >= 0) ranked.push({ command, rank });
  }
  return ranked.sort((a, b) => a.rank - b.rank).map((entry) => entry.command);
}

function renderSlashMenu() {
  const input = el("chat-input");
  const query = document.activeElement === input ? slashQuery(input.value) : null;
  const items = query === null ? [] : slashMatches(query);
  if (items.length === 0) {
    closeSlashMenu();
    return;
  }
  const root = slashMenuRoot();
  // The best match is the one Enter runs: what is typed leads, not the row
  // walked to before.
  slashMenu.items = items;
  slashMenu.active = 0;
  const label = document.createElement("span");
  label.className = "pop-label";
  label.textContent = t("chat.command.section");
  root.replaceChildren(
    label,
    ...items.map((command, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.tabIndex = -1;
      row.id = `slash-item-${command.name}`;
      row.className = "pop-item slash-item";
      row.setAttribute("role", "option");
      row.innerHTML = slashIconSvg(command);
      const name = document.createElement("span");
      name.className = "slash-name";
      name.textContent = `/${command.name}`;
      if (command.args) {
        const hint = document.createElement("span");
        hint.className = "slash-hint";
        hint.textContent = ` ${t(command.args)}`;
        name.appendChild(hint);
      }
      const text = document.createElement("span");
      text.className = "slash-text";
      text.textContent = t(`chat.command.${command.name}`);
      row.append(name, text);
      row.addEventListener("click", () => chooseSlashCommand(command, false));
      row.addEventListener("mousemove", () => setSlashActive(index));
      return row;
    })
  );
  root.classList.remove("hidden");
  setSlashActive(slashMenu.active);
}

function setSlashActive(index) {
  slashMenu.active = index;
  const rows = slashMenu.root.querySelectorAll(".slash-item");
  rows.forEach((row, i) => {
    row.classList.toggle("is-active", i === index);
    row.setAttribute("aria-selected", String(i === index));
  });
  const row = rows[index];
  if (!row) return;
  el("chat-input").setAttribute("aria-activedescendant", row.id);
  row.scrollIntoView({ block: "nearest" });
}

function setSlashInput(value) {
  const input = el("chat-input");
  input.value = value;
  input.selectionStart = input.selectionEnd = value.length;
  ajusterHauteurSaisie(input);
  input.focus();
}

/**
 * A command chosen in the list. `complete` (Tab): its name is written in the
 * box, nothing runs. Otherwise a command of the page runs at once; one of the
 * engine leaves as a message — unless something may follow its name and that
 * name was not typed whole yet: it is then written, ready for what follows.
 */
function chooseSlashCommand(command, complete) {
  const typedWhole = slashQuery(el("chat-input").value) === command.name;
  closeSlashMenu();
  if (complete || (command.engine && command.args && !typedWhole)) {
    setSlashInput(`/${command.name} `);
    return;
  }
  if (command.engine) {
    setSlashInput(`/${command.name}`);
    el("chat-form").requestSubmit();
    return;
  }
  setSlashInput("");
  command.run();
}

/** The keys of the open list; true when the key was its own. Called first by
 *  the box's own key handler (web/app.js), before Enter sends. */
function slashMenuKeydown(e) {
  if (!slashMenuOpen() || e.isComposing) return false;
  const count = slashMenu.items.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    setSlashActive((slashMenu.active + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
  } else if (e.key === "Enter" && !e.shiftKey) {
    chooseSlashCommand(slashMenu.items[slashMenu.active], false);
  } else if (e.key === "Tab" && !e.shiftKey) {
    chooseSlashCommand(slashMenu.items[slashMenu.active], true);
  } else if (e.key === "Escape") {
    closeSlashMenu();
  } else return false;
  e.preventDefault();
  // Escape closes the list alone: nothing under it hears it.
  e.stopPropagation();
  return true;
}

/**
 * A message about to leave that is a command of the page, typed whole and
 * alone ("/new"): it runs, and nothing is sent — true. With something after
 * its name it is a sentence, and leaves as one. A command of the engine and
 * everything else go on to the server (false).
 */
function slashCommandSubmit(text) {
  const match = /^\/([a-z0-9-]+)$/i.exec(text);
  const command = match && SLASH_COMMANDS.find((entry) => !entry.engine && entry.name === match[1].toLowerCase());
  if (!command) return false;
  closeSlashMenu();
  if (command.available && !command.available()) {
    // Its control is not there now (no turn to stop, a model that has no such setting).
    showToast(t("chat.command.unavailable", { name: command.name }), "ko");
    return true;
  }
  setSlashInput("");
  command.run();
  return true;
}

el("chat-input").addEventListener("input", renderSlashMenu);
el("chat-input").addEventListener("focus", renderSlashMenu);
el("chat-input").addEventListener("blur", closeSlashMenu);

/** The commands on the Help page (2026-12-22): every one, whatever can be
 *  used now — its name, what may follow it, what it does, and more about it
 *  for those marked `detail`. The same list as the send box's. */
function renderSlashHelp() {
  const intro = document.createElement("p");
  intro.className = "hp-commands-intro";
  intro.textContent = t("help.commands.intro");
  const rows = SLASH_COMMANDS.map((command) => {
    const row = document.createElement("div");
    row.className = "hp-command";
    const name = document.createElement("span");
    name.className = "hp-command-name";
    const code = document.createElement("code");
    code.textContent = `/${command.name}`;
    name.appendChild(code);
    if (command.args) {
      const hint = document.createElement("span");
      hint.className = "hp-command-hint";
      hint.textContent = t(command.args);
      name.appendChild(hint);
    }
    const text = document.createElement("span");
    text.className = "hp-command-text";
    text.textContent = t(`chat.command.${command.name}`);
    if (command.detail) {
      const detail = document.createElement("span");
      detail.className = "hp-command-detail";
      detail.textContent = t(`help.command.${command.name}`);
      text.appendChild(detail);
    }
    row.append(name, text);
    return row;
  });
  el("help-commands-list").replaceChildren(intro, ...rows);
}
