/**
 * The catalogue of the event log (journal.ts): every type of event Allkin
 * writes there, with its category and its level. A type is a code, never a
 * sentence: the interface writes it in the language in force, from the key
 * `journal.type.<type>` of its dictionaries, so a change of language
 * translates the whole journal again.
 *
 * Adding an event = an entry here, the logEvent() call where it happens, and
 * its sentence in the four dictionaries of the interface. A field of `data`
 * is never named `code`, nor after a secret: journal.ts masks those.
 *
 * `coalesce`: the same event repeated within a minute — same actor, same
 * target, and the parameters it names — is written once, then once more with
 * the number of repeats: for what a loop or an attack can repeat a thousand
 * times.
 */

export type JournalCategory = "security" | "agents" | "approvals" | "system" | "tools" | "tasks" | "computers" | "browser";

export type JournalLevel = "info" | "warning" | "error";

export interface JournalEventSpec {
  cat: JournalCategory;
  level: JournalLevel;
  /** Repeats within a minute make one line: `true` when the same actor acts
   *  on the same target, whatever the parameters; a list of fields of `data`
   *  that must be the same too; "data" for all of them. */
  coalesce?: boolean | "data" | readonly string[];
}

export const JOURNAL_EVENTS = {
  /* The server's life. `previous` on a start says how the run before ended:
     stopped, restarting, crashed, "abrupt" when it left no line (killed,
     power cut), "none" for a journal that starts. */
  "system.started": { cat: "system", level: "info" },
  "system.stopped": { cat: "system", level: "info" },
  "system.restarting": { cat: "system", level: "info" },
  "system.crashed": { cat: "system", level: "error" },
  /* The journal's own upkeep. */
  "journal.pruned": { cat: "system", level: "info" },
  "journal.overflow": { cat: "system", level: "warning" },

  /* Access (server/http.ts). The author is the request: the owner, or
     whoever tries to sign in, with the address and the device. Never the
     login typed, nor any secret. */
  "auth.signin.succeeded": { cat: "security", level: "info" },
  "auth.signin.failed": { cat: "security", level: "warning", coalesce: ["method"] },
  // An attempt while the address waits (too many failures before it).
  "auth.signin.blocked": { cat: "security", level: "warning", coalesce: true },
  // The failure that makes an address wait: `seconds`.
  "auth.address.locked": { cat: "security", level: "warning" },
  "auth.pin.succeeded": { cat: "security", level: "info" },
  "auth.pin.failed": { cat: "security", level: "warning", coalesce: ["reason"] },
  // Too many wrong codes: the device goes back to the password.
  "auth.device.forgotten": { cat: "security", level: "warning" },
  "auth.devices.forgotten": { cat: "security", level: "info" },
  "auth.locked": { cat: "security", level: "info" },
  "auth.signout": { cat: "security", level: "info" },
  "auth.password.changed": { cat: "security", level: "info" },
  "auth.pin.set": { cat: "security", level: "info" },
  "auth.pin.removed": { cat: "security", level: "info" },
  // A secret asked again inside a session (current password, current code), wrong.
  "auth.recheck.failed": { cat: "security", level: "warning", coalesce: ["route"] },
  "auth.setup.completed": { cat: "security", level: "info" },
  // The terms of use accepted again after sign-in (terms.ts): a machine set
  // up before the version in force. The first acceptance is on auth.setup.completed.
  "terms.accepted": { cat: "security", level: "info" },
  // A change asked by a page that is not Allkin's (refuseForeignOrigin).
  "security.origin.refused": { cat: "security", level: "warning", coalesce: "data" },
  // The ticket of an HTML preview shown from another address than the one it
  // was given to (server/html-preview.ts): it was copied.
  "security.preview.refused": { cat: "security", level: "warning", coalesce: true },

  /* What an agent may do (agents-store.ts, updateAgent): every path that
     changes it — the agent page, the conversation's switch, an approval
     card, a service removed — goes through there. */
  "agent.rights.changed": { cat: "agents", level: "info" },
  "agent.skills.changed": { cat: "agents", level: "info" },
  "agent.services.changed": { cat: "agents", level: "info" },
  // `on`: a warning when it is turned on — every command then runs unasked.
  "agent.autoapprove.changed": { cat: "agents", level: "info" },
  "agent.patterns.changed": { cat: "agents", level: "info" },
  // The agents whose requests carry its automatic approval (2026-12-18): a warning when one is added.
  "agent.autoapprove.callers": { cat: "agents", level: "info" },
  "agent.engine.changed": { cat: "agents", level: "info" },
  "agent.role.edited": { cat: "agents", level: "info" },
  // The README its export carries as a model's (agent-export.ts, 2026-11-21).
  "agent.readme.edited": { cat: "agents", level: "info" },

  /* The life of an agent. Created and deleted in agents-store.ts (every path:
     the page, a copy, an import, the terminal, an agent, a tool; a system
     agent of an older Allkin taken away at start, retired.ts); a deletion
     takes the agent's whole history with it, a warning. Renamed: its id changes, the filter of the page follows it. */
  "agent.created": { cat: "agents", level: "info" },
  "agent.deleted": { cat: "agents", level: "warning" },
  "agent.renamed": { cat: "agents", level: "info" },
  // A system agent switched off or on from its page (2026-11-01 to 2026-11-14):
  // nothing writes them any more, the lines of that time are still read.
  "agent.disabled": { cat: "agents", level: "info" },
  "agent.enabled": { cat: "agents", level: "info" },
  // A turn that ended in error (runtime/agent-session.ts), or was interrupted.
  "agent.turn.failed": { cat: "agents", level: "error", coalesce: "data" },
  "agent.turn.interrupted": { cat: "agents", level: "info" },
  // The agent's process ended by itself (supervisor.ts): restarted, until it
  // restarts too often and is left stopped.
  "agent.worker.crashed": { cat: "agents", level: "error", coalesce: true },
  "agent.worker.gaveUp": { cat: "agents", level: "error" },

  /* Approvals and refusals. A decision is signed by who answered
     (supervisor.respondApproval); a command and a refusal by a hook, by the
     agent (runtime/agent-session.ts). */
  "approval.granted": { cat: "approvals", level: "info" },
  "approval.refused": { cat: "approvals", level: "info" },
  "command.executed": { cat: "approvals", level: "info" },
  /* The work folder of a conversation (work-folder.ts), chosen or removed by
     the user: `path`, `mode` ("read" | "write"); the session as target. */
  "session.folder.set": { cat: "agents", level: "info" },
  "session.folder.cleared": { cat: "agents", level: "info" },
  /* The work file of a conversation (server/work-file.ts), chosen or removed
     by the user: `scope`, `path`; the session as target. */
  "session.file.set": { cat: "agents", level: "info" },
  "session.file.cleared": { cat: "agents", level: "info" },
  /* A session the user took out of the active ones: archived (it stays in the
     History) or deleted for good. The session as target. */
  "session.archived": { cat: "agents", level: "info" },
  // The engine summarised the beginning of a conversation to free its context:
  // `trigger`, and the tokens `before` and `after`. The session as target.
  "session.compacted": { cat: "agents", level: "info" },
  /* The goal of a conversation (server/goals.ts), the session as target —
     never its text: set (signed by who set it), paused (`reason`, a warning
     when it is not the user's doing), taken up again, met, given up.
     `relaunches`: how many times the agent was sent back to the work. */
  "goal.started": { cat: "agents", level: "info" },
  "goal.paused": { cat: "agents", level: "info" },
  "goal.resumed": { cat: "agents", level: "info" },
  "goal.changed": { cat: "agents", level: "info" },
  "goal.met": { cat: "agents", level: "info" },
  "goal.cleared": { cat: "agents", level: "info" },
  "session.deleted": { cat: "agents", level: "info" },
  // A session the user named: `title` ("" when it went back to its first message's).
  "session.renamed": { cat: "agents", level: "info" },
  // A tool call one of Allkin's hooks refused by itself (no one was asked).
  "tool.denied": { cat: "approvals", level: "warning", coalesce: "data" },
  // The commands refused to every agent (Settings › Agents).
  "rules.denyPatterns.changed": { cat: "approvals", level: "info" },
  // The rules imposed on every agent (prompts/agent-rules.md, Settings › System).
  "agents.rules.changed": { cat: "agents", level: "info" },

  /* The user's computers (server/computers.ts, computers-tool.ts): a PC
     Allkin Client lets agents reach, declared by the page it shows, gone with
     it; what an agent did there — signed by the agent, the computer as
     target —, what the computer refused (`reason`: the client's code), and
     the emergency stop cutting what ran (`calls`). A command's text goes in
     like the machine's; never a file's content. */
  "computer.connected": { cat: "computers", level: "info" },
  "computer.disconnected": { cat: "computers", level: "info" },
  "computer.command": { cat: "computers", level: "info" },
  "computer.command.refused": { cat: "computers", level: "warning", coalesce: ["reason"] },
  "computer.file.read": { cat: "computers", level: "info", coalesce: ["path"] },
  "computer.file.written": { cat: "computers", level: "info" },
  /* The machines reached over SSH (services/ssh, ssh-tool.ts, 2026-10-29),
     in the same category: signed by the agent, the service as target. A
     command's text goes in whole, as the machine's (the owner's rule: an
     event is entire); never a file's content, never the credentials, which
     no agent holds. `failed` is a call that could not reach the machine
     (`reason`: the transport's code); `hostkey.changed` a host that showed
     another key than the one trusted, refused. A fingerprint goes in by its
     head (16 characters), as the machine's SSH keys below: a whole one looks
     like a key to the journal's mask. */
  "ssh.remote.command": { cat: "computers", level: "info" },
  "ssh.remote.failed": { cat: "computers", level: "warning", coalesce: ["reason"] },
  "ssh.remote.file.read": { cat: "computers", level: "info", coalesce: ["path"] },
  "ssh.remote.file.written": { cat: "computers", level: "info" },
  "ssh.remote.hostkey.changed": { cat: "computers", level: "error" },
  "ssh.remote.hostkey.trusted": { cat: "computers", level: "info" },
  "ssh.remote.hostkey.forgotten": { cat: "computers", level: "info" },
  /* The Home Assistant installations (ha-tool.ts, 2026-11-10), in the same
     category: signed by the agent, the service as target. Only what changes
     the installation leaves a line — the commands sent, as the card showed
     them —, and a failure to reach it; a read logs nothing, and a result
     never goes in. */
  "homeassistant.command": { cat: "computers", level: "info" },
  "homeassistant.failed": { cat: "computers", level: "warning", coalesce: ["reason"] },
  /* A device of a Home Assistant installation did what an action waits for
     (ha-watch.ts, 2026-12-23): the action as target, the service, the entity,
     its new state and the one before. Written only for the devices an action
     watches; it is what starts an action "in the house" — never chosen among
     the events. A notification that could not be sent back is
     `homeassistant.failed` with the reason "notify". */
  "homeassistant.state": { cat: "computers", level: "info", coalesce: ["entity", "state"] },
  /* The screen (lot 3): a look (`tree`, `find_text`, `screenshot`, `zoom`)
     or a sequence of gestures (`act`, `steps`, `done`); never the image nor
     the tree. Not coalesced: every sequence was approved, every one a line. */
  "computer.screen": { cat: "computers", level: "info" },
  "computer.stopped": { cat: "computers", level: "warning" },

  /* A PDF an agent downloaded by its address, without its browser (pdf-tool.ts,
     2026-12-16): signed by the agent — `name`, `bytes`, `site` —, and one that
     did not come (`reason`: forbidden-site, blocked-network, too-large,
     not-a-pdf, refused, unreachable…). The site, never the whole address. */
  "web.downloaded": { cat: "agents", level: "info" },
  "web.download.refused": { cat: "agents", level: "warning", coalesce: "data" },

  /* The browser of the agent (browser/engine.ts, browser-tool.ts,
     2026-11-04): a Chrome of its own on this machine, the agent as actor and
     its browser as target — opened, closed, where it went, what it did
     (`steps`, `done`), what was refused (`reason`: secret, forbidden-site,
     blocked-network, user-active, stale-ref…), what it looked at, what it
     downloaded; the user taking the hand in the live view and giving it
     back; the download of the browser itself. Never the image, the
     snapshot, nor what the user typed in the view. */
  "browser.installed": { cat: "system", level: "info" },
  "browser.install.failed": { cat: "system", level: "error" },
  "browser.start.failed": { cat: "browser", level: "error" },
  "browser.opened": { cat: "browser", level: "info" },
  "browser.closed": { cat: "browser", level: "info" },
  "browser.navigated": { cat: "browser", level: "info", coalesce: ["site"] },
  "browser.acted": { cat: "browser", level: "info" },
  "browser.act.refused": { cat: "browser", level: "warning", coalesce: ["reason"] },
  "browser.look": { cat: "browser", level: "info", coalesce: ["action"] },
  "browser.downloaded": { cat: "browser", level: "info" },
  "browser.download.refused": { cat: "browser", level: "warning" },
  "browser.user.took-over": { cat: "browser", level: "info" },
  "browser.user.handed-back": { cat: "browser", level: "info" },
  "browser.viewed": { cat: "browser", level: "info", coalesce: true },
  "browser.stopped": { cat: "browser", level: "warning" },
  /* The Chrome of one of the user's PCs (lot 2, 2026-11-06): opened by the
     agent through Allkin Client, closed by the agent or by the user closing
     the window, or ended by a failure of the client. `computer` names it. */
  "browser.computer.opened": { cat: "browser", level: "info" },
  "browser.computer.closed": { cat: "browser", level: "info" },
  "browser.computer.user-closed": { cat: "browser", level: "info" },
  "browser.computer.failed": { cat: "browser", level: "warning" },

  /* The settings (settings-journal.ts, from PUT /api/settings): what changed,
     before and after, never a secret. */
  "settings.changed": { cat: "system", level: "info" },
  // Where the web server listens (applies at the next start).
  "network.listen.changed": { cat: "system", level: "info" },
  /* The AI accounts (Settings › AI provider): their labels, never a key. */
  "account.added": { cat: "system", level: "info" },
  "account.changed": { cat: "system", level: "info" },
  "account.removed": { cat: "system", level: "info" },
  "account.activated": { cat: "system", level: "info" },

  /* The linked Allkin account (Settings › Account and security, allkin-account.ts): this
     installation paired to a site account by a device-authorization flow, so
     a subscription opens the services it pays for. Linked and unlinked carry
     the offer and the status, never the token; a link refused at the browser
     is `failed {reason}`. Unlinked by the site (the token revoked there) is
     `unlinked {reason: revoked}`; a change of offer or status read from the
     site is `changed {plan, status, from}`. */
  "allkinAccount.linked": { cat: "security", level: "info" },
  "allkinAccount.unlinked": { cat: "security", level: "info" },
  "allkinAccount.changed": { cat: "security", level: "info" },
  "allkinAccount.failed": { cat: "security", level: "warning", coalesce: ["reason"] },

  /* A script of a competence run in its closed frame (skill-script-tool.ts, 2026-11-01). */
  "skill.script.run": { cat: "tools", level: "info" },
  /* The header of a competence's SKILL.md held more than a name and a
     description — commands the engine would have run (`hooks`), tools,
     a model — and was reduced to those two (skills-store.ts): `at` install
     or start; `removed` what was taken out of the folder the engine mounts. */
  "skill.header.cleaned": { cat: "security", level: "warning" },
  /* The workshop's routes (2026-11-03 to 2026-11-14, gone with the Forge): the
     projects of a local repository, the target the project by its kind
     (plugin, service, skill). Nothing writes these any more; the lines of
     that time are still read. */
  "workshop.project.created": { cat: "tools", level: "info" },
  "workshop.project.reverted": { cat: "tools", level: "warning" },
  "workshop.project.deleted": { cat: "tools", level: "warning" },

  /* Backups and restore. A backup with the secrets in clear is a warning. */
  "backup.downloaded": { cat: "system", level: "info" },
  "backup.written": { cat: "system", level: "info" },
  "backup.failed": { cat: "system", level: "error" },
  // Files of the machine replaced by an archive's (set aside first).
  "restore.applied": { cat: "system", level: "warning" },
  "restore.failed": { cat: "system", level: "error" },

  /* Profiles (profiles.ts): whole data folders, one in use. The journal is a
     profile's own: "switching" is the last word of the one that is left,
     "switched" the first of the one that comes — or "switch.failed", written
     where the server started after all. `profile` is its name; `source` how
     it was made: empty, copy, archive. */
  "profile.created": { cat: "system", level: "info" },
  "profile.renamed": { cat: "system", level: "info" },
  "profile.deleted": { cat: "system", level: "warning" },
  "profile.switching": { cat: "system", level: "info" },
  "profile.switched": { cat: "system", level: "info" },
  "profile.switch.failed": { cat: "system", level: "error" },

  /* Updates of Allkin and of its engine (server/updater.ts). */
  "update.available": { cat: "system", level: "info" },
  "update.started": { cat: "system", level: "info" },
  "update.completed": { cat: "system", level: "info" },
  "update.failed": { cat: "system", level: "error" },

  /* The emergency stop: every agent stopped until it is lifted. */
  "system.emergency.on": { cat: "system", level: "warning" },
  "system.emergency.off": { cat: "system", level: "info" },

  /* The date and time of the machine (Settings › System, machine-time.ts):
     the time zone, `from` and `to`; the synchronisation from the network,
     `on` — off is a warning. A change refused: `what` (zone, sync), the
     `errorCode`, and the `zone` asked when the machine knows it. */
  "time.zone.changed": { cat: "system", level: "info" },
  "time.sync.changed": { cat: "system", level: "info" },
  "time.failed": { cat: "system", level: "warning" },

  /* The network (server/network.ts): the server chosen, Tailscale. */
  "network.choice.saved": { cat: "system", level: "info" },
  "network.tailscale.connect": { cat: "system", level: "info" },
  "network.tailscale.disconnected": { cat: "system", level: "info" },
  "network.tailscale.loggedOut": { cat: "system", level: "info" },
  "network.tailscale.install": { cat: "system", level: "info" },
  "network.tailscale.failed": { cat: "system", level: "warning" },
  /* Allkin's firewall (firewall.ts): rules applied — `mode` (off, allkin,
     machine), `lan` (the local network open), `port`, `from` the mode
     before, `startup` when Allkin loaded them again as it started; a change
     taken back because the page did not confirm it (`back`: the mode put
     back); a change refused — `action` (apply, confirm, install, restore,
     rollback), `errorCode` —; nftables installed (`manager`). */
  "network.firewall.applied": { cat: "security", level: "info" },
  "network.firewall.rolledBack": { cat: "security", level: "warning" },
  "network.firewall.failed": { cat: "security", level: "warning" },
  "network.firewall.installed": { cat: "security", level: "info" },

  /* Actions on the machine (machine.ts, 2026-10-26). `via`: page, account (the
     member area of the Allkin site, machine-sync.ts) or watchdog (the
     network's safety net). Allkin's own restart is system.restarting, its
     reason user or account. */
  "machine.reboot": { cat: "system", level: "warning" },
  "machine.network.restarted": { cat: "system", level: "info" },
  // The network did not come back after its restart: the machine restarts.
  "machine.network.lost": { cat: "system", level: "error" },
  "machine.tailscale.restarted": { cat: "system", level: "info" },
  "machine.tailscale.reauth": { cat: "system", level: "info" },
  "machine.action.failed": { cat: "system", level: "warning" },

  /* The machine's SSH server (ssh-server.ts, Settings › Network and SSH): its settings —
     `port`, `passwords`, `root`, and how the server took them (`reloaded`) —,
     a warning when passwords or root are let in; the keys allowed to sign in
     as Allkin's user, by their `type`, `comment` and the head of their
     `fingerprint` (16 characters: a whole one looks like a key to the
     journal's mask) — a pair made by Allkin keeps its private half out of
     here —; a change refused,
     `action` (settings, add, generate, remove) and `errorCode`. */
  "ssh.settings.changed": { cat: "security", level: "info" },
  "ssh.key.added": { cat: "security", level: "info" },
  "ssh.key.generated": { cat: "security", level: "info" },
  "ssh.key.removed": { cat: "security", level: "info" },
  "ssh.failed": { cat: "security", level: "warning" },

  /* The files of the machine changed by hand, from the explorer in normal
     mode (allkin-files.ts), the item as target — its absolute path —:
     `action` — write, mkdir, upload, bin, erase, empty, move, copy, archive,
     extract —, `from` for what came from elsewhere (`fromScope`: the files of
     an agent, the shared folder), `to` and `toScope` for what left. Erasing
     for good is a warning. A file saved again and again (the editor saves as
     one types) makes one line, then its count; so do the files of an upload
     into one folder. */
  "explorer.changed": { cat: "system", level: "info", coalesce: ["action"] },
  /* A change refused there: `reason` — readOnly (the explorer is read only),
     secret, system (/proc, /sys, /dev), special (a socket, a pipe, a device),
     journal, holds (a folder holding one of them, taken as a whole: `holds`
     says what) —, and the `action` refused. */
  "explorer.refused": { cat: "security", level: "warning", coalesce: "data" },

  /* The Actions (2026-10-22, "Scheduled tasks" until then), the action as
     target: on a schedule (the crontab, crontab-store.ts) or on a line of
     this journal (event-triggers-store.ts). Created, changed and deleted by
     the Actions page or an agent's tool — `trigger` (schedule, event),
     `event` (the type it waits for), `changed` (the fields). A run is one
     line, written when it ends (server/actions.ts) and signed by the action
     itself: `action.ran {trigger, event?, events?, session, duration}`,
     `action.failed {reason: error | timeout | goal, …}`, and `action.skipped
     {reason: limit | paused | agent | running}` for a run that could not
     start. One that goes on until it is done (server/goals.ts) says how many
     `relaunches` it took, and unfinished, why its goal stopped (`goal`): its
     goal writes no line of its own. A line signed by an action never starts
     an action on an event. */
  "action.created": { cat: "tasks", level: "info" },
  "action.changed": { cat: "tasks", level: "info" },
  "action.deleted": { cat: "tasks", level: "info" },
  "action.ran": { cat: "tasks", level: "info" },
  "action.failed": { cat: "tasks", level: "warning" },
  "action.skipped": { cat: "tasks", level: "warning", coalesce: ["reason"] },

  /* The missions (2026-11-05), the mission as target: sent — by hand, or by
     an action (`action`, the line signed by it) — with `session`,
     `permanent` and `files` (their count); deleted from its sheet, with
     `actions`, the count of actions that sent it and went with it. */
  "mission.sent": { cat: "tasks", level: "info" },
  "mission.deleted": { cat: "tasks", level: "info" },
  /* The history of the missions sent emptied from the Missions page
     (2026-12-21), with `count`; no target. */
  "mission.history.cleared": { cat: "tasks", level: "info" },

  /* The address of an action called from outside (server/webhook.ts,
     2026-11-17): the action as target, the caller as author (`webhook`, its
     address). `method` is POST or GET; `file` names what the caller sent, kept
     in the Upload/ folder of the action's agent — its path there, with
     `size` and `contentType`; never the content. Calls that sent nothing, repeated within a minute,
     make one line. It is what starts an action "on a webhook": such an
     action waits for this type, about itself. */
  "webhook.called": { cat: "tasks", level: "info", coalesce: ["file", "method"] },

  /* A mailbox that received mail (mail-watch.ts, 2026-11-30): the service
     as target, `count` messages and their `ids` in that mailbox (the first
     twenty, for the agent to read them through the service) — never a
     sender, a subject nor a word of a message. Written only while an action
     waits for it: a mailbox nobody waits on is not looked at. */
  "mail.received": { cat: "tools", level: "info" },

  /* The shortcuts (server/shortcut-routes.ts, 2026-10-22), the shortcut as
     target: added (`kind`), changed (`fields`), removed, put in another order
     (`count`); its picture chosen and framed, or given back to the icon of its
     kind (`custom`); a script run from one, a line when it ends — `seconds`,
     `exitCode`, `cause` when it was ended (arret: stopped) —, a failure a
     warning. */
  "shortcut.created": { cat: "tasks", level: "info" },
  "shortcut.changed": { cat: "tasks", level: "info" },
  "shortcut.removed": { cat: "tasks", level: "info" },
  "shortcut.reordered": { cat: "tasks", level: "info", coalesce: true },
  "shortcut.picture": { cat: "tasks", level: "info" },
  "shortcut.ran": { cat: "tasks", level: "info" },
  "shortcut.failed": { cat: "tasks", level: "warning" },
} as const satisfies Record<string, JournalEventSpec>;

export type JournalType = keyof typeof JOURNAL_EVENTS;

export const JOURNAL_CATEGORIES: readonly JournalCategory[] = ["security", "agents", "approvals", "system", "tools", "tasks"];

export const JOURNAL_LEVELS: readonly JournalLevel[] = ["info", "warning", "error"];

export function isJournalType(value: unknown): value is JournalType {
  return typeof value === "string" && Object.hasOwn(JOURNAL_EVENTS, value);
}

export function journalEventSpec(type: JournalType): JournalEventSpec {
  return JOURNAL_EVENTS[type];
}

/* What an action may wait for (event-triggers-store.ts): every type but the
   actions' own lines — a loop by construction —, a flood of the journal, the
   last lines of a server going down, after which nothing could run, and the
   types nothing writes any more (the system agents' switch, the Forge's
   projects: kept in the catalogue so that their old lines are still read). */
const NOT_TRIGGERS: ReadonlySet<string> = new Set([
  "journal.overflow",
  "system.stopped",
  "system.restarting",
  "system.crashed",
  "agent.disabled",
  "agent.enabled",
  // Written only in the export window: nothing to wait for.
  "agent.readme.edited",
  "workshop.project.created",
  "workshop.project.reverted",
  "workshop.project.deleted",
  // An action belongs to one profile, and these are written around a
  // restart or about another profile: nothing of its own to wait for.
  "profile.created",
  "profile.renamed",
  "profile.deleted",
  "profile.switching",
  "profile.switched",
  "profile.switch.failed",
  // A list emptied by hand: nothing an action has to follow.
  "mission.history.cleared",
]);

export function canTriggerAction(type: unknown): type is JournalType {
  return isJournalType(type) && !type.startsWith("action.") && !NOT_TRIGGERS.has(type);
}

/** The line an action's own address writes when it is called: an action "on
 *  a webhook" waits for it, about itself — never chosen among the events. */
export const WEBHOOK_EVENT = "webhook.called" satisfies JournalType;

/** The line a watched device of Home Assistant writes when it does what an
 *  action "in the house" waits for, about that action (ha-watch.ts) — never
 *  chosen among the events. */
export const HA_EVENT = "homeassistant.state" satisfies JournalType;

/** The line a mailbox that received mail writes: the mailboxes are watched
 *  only while an action waits for it (mail-watch.ts). */
export const MAIL_EVENT = "mail.received" satisfies JournalType;

/** The types an action may be set to wait for, in the order of the catalogue. */
export function actionTriggerTypes(): { type: JournalType; cat: JournalCategory; level: JournalLevel }[] {
  return (Object.keys(JOURNAL_EVENTS) as JournalType[])
    .filter((type) => canTriggerAction(type) && type !== WEBHOOK_EVENT && type !== HA_EVENT)
    .map((type) => ({ type, cat: JOURNAL_EVENTS[type].cat, level: JOURNAL_EVENTS[type].level }));
}
