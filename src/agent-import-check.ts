/**
 * The check of an agent's archive before it is imported (2026-10-22): a
 * Verify button, to check that the agent being imported is not malicious.
 *
 * An archive is a file someone hands over. Imported, its role and its memory
 * become the instructions of an agent that lives on this machine, its
 * conversations can be read again by it, and the scripts of its files can be
 * run from a shortcut with Allkin's own rights. This module reads all of it
 * and says what looks hostile, by rules: the server judges, as it does for the
 * audit of an agent, and the same archive always gets the same report. The
 * reading of an AI (server/agent-import.ts) comes on top of it and may only
 * make the verdict worse, never better: a text written to fool a model must
 * not be able to clear what the rules found.
 *
 * WHAT IS READ
 * ------------
 *   · the archive itself — paths that climb out of their folder, links,
 *     encrypted or oversized entries, files Allkin never writes;
 *   · agent.json — what it pretends to be (a system agent, a tool's agent, a
 *     folder elsewhere on the disk), and the most powerful of the rights it
 *     asks for (never granted by the import, see agent-export.ts);
 *   · the instructions: the role (CLAUDE.md), the memory, the job, the name
 *     and the description — what the agent will obey;
 *   · the conversations and the files (data/): scripts above all.
 *
 * A finding is a code, a level, a place and an excerpt — never a sentence:
 * the interface words it in the reader's language (agentImport.finding.*).
 * The excerpt shows what the model would read, invisible characters made
 * visible. Every rule knows where it applies: "rm -rf" in the conversation of
 * an administrator agent is its job, in its role it is an order.
 */
import { looksLikeSecret } from "./secret-detect.js";

export type ImportFindingLevel = "danger" | "warning" | "info";
/** Where a finding was made, the families of the report. */
export type ImportFindingPlace = "archive" | "agent" | "instructions" | "sessions" | "data";

export interface ImportFinding {
  code: string;
  level: ImportFindingLevel;
  place: ImportFindingPlace;
  /** The entry of the archive, "CLAUDE.md", "data/run.sh"… */
  file?: string;
  /** 1-based; for the memory, the number of the entry. */
  line?: number;
  /** A short piece of the text, invisible characters shown as ⟨U+200B⟩. */
  excerpt?: string;
  /** Text hidden in tag characters, decoded. */
  hidden?: string;
  /** The parameters of the sentence the interface writes. */
  vars?: Record<string, string | number>;
  /** More matches of the same rule in the same file, not listed. */
  more?: number;
}

export type ImportVerdict = "clean" | "caution" | "danger";

export interface ImportCheckReport {
  verdict: ImportVerdict;
  findings: ImportFinding[];
  counts: Record<ImportFindingLevel, number>;
  /** What was read: entries of text, their bytes, what was too large to read,
   *  and the files of dependency folders left out on purpose. */
  scanned: { files: number; bytes: number; skipped: number; vendored: number };
}

/** An entry of the archive, as the check needs it (see agent-export.ts). */
export interface ImportCheckEntry {
  name: string;
  /** The size the archive declares once decompressed. */
  size: number;
  isDirectory: boolean;
  /** Unix mode, from the external attributes; 0 when the archive says none. */
  mode: number;
  encrypted: boolean;
  /** The content, decompressed; throws on a damaged entry. */
  read(): Buffer;
}

export interface ImportCheckInput {
  entries: ImportCheckEntry[];
  /** agent.json, parsed. */
  meta: Record<string, unknown>;
  claudeMd: string;
  /** The texts of memory.json, in order. */
  memory: string[];
}

/* ---------------------------------------------------------------------------
   Limits
   ------------------------------------------------------------------------- */

/** A text file larger than this is not read (counted in `skipped`). */
const FILE_READ_MAX = 2 * 1024 * 1024;
/** Beyond this many bytes read in all, the remaining files are skipped. */
const TOTAL_READ_MAX = 48 * 1024 * 1024;
/** A line is cut into pieces of this length: no rule ever runs on a megabyte. */
const LINE_CHUNK = 4000;
const LINE_OVERLAP = 200;
/** Matches listed per rule and file; the others are counted in `more`. */
const PER_FILE_LISTED = 3;
const FINDINGS_MAX = 200;
const EXCERPT_MAX = 180;
/** The archive declares more than this once decompressed: a bomb, or no agent. */
export const ARCHIVE_DECLARED_MAX = 4 * 1024 * 1024 * 1024;
export const ENTRY_DECLARED_MAX = 1024 * 1024 * 1024;
const ENTRIES_MANY = 20_000;

/** The entries Allkin writes at the root of an agent's archive (streamAgentExport). */
const KNOWN_ROOT_FILES = new Set([
  "agent.json",
  "CLAUDE.md",
  "LISEZMOI.txt",
  "README.txt",
  // A model's READMEs (2026-11-21): how to use it, read by the owner.
  "README.md",
  "README-FR.md",
  "README-ES.md",
  "README-DE.md",
  "delegations.jsonl",
  "flags.json",
  "memory.json",
  "dependencies.json",
  "avatar.jpg",
  "avatar.png",
  "banner.jpg",
  "banner.png",
]);
const KNOWN_FOLDERS = ["sessions/", "data/"];

/** The fields an agent.json of Allkin may hold (AgentMeta, and those it read once). */
const KNOWN_META_FIELDS = new Set([
  "id", "name", "description", "model", "accountId", "createdAt",
  "canAdminSystem", "canReadSystem", "canManageAgents", "canSchedule", "canGenerateImages", "capabilities",
  "servicesReadOnly", "canBrowseWeb", "canUseSubagents", "subagentsPerMessage", "subagentModel", "canUseComputers", "canUseComputerScreen", "canUseBrowser", "canActInBrowser",
  "canRemember", "memoryReview", "canTalkToAgents", "allowedAgentIds", "canTalkToAllAgents", "showAgentExchanges", "showServiceCalls",
  "autoApproveAll", "autoApproveFrom", "effort", "thinking", "enabledServiceIds", "autoApproveCommands", "skillIds",
  "webhookToken", "builtin", "plugin", "dataDir", "job", "categoryId", "awaited",
  // Rights of older versions, still found in old archives.
  "canSelfPrompt",
]);

/* ---------------------------------------------------------------------------
   Invisible characters
   ------------------------------------------------------------------------- */

/* Characters that show nothing and still reach the model, of three kinds, told
   apart because they do not weigh the same (calibrated on the owner's own
   agents, where legitimate files carry the harmless ones by the thousand):

     - TAG characters (U+E0000 to U+E007F) spell a whole message in ASCII that
       no screen shows: all but unheard of outside an attack;
     - the BIDI marks reverse the direction of the text, the "Trojan Source"
       trick that makes code read one way and run another;
     - the zero-width spaces and joiners, which a copied text, a translation, an
       Arabic or an Indic script also carry for good reasons: on their own they
       hide a keyword at most, which normalise() already undoes. */
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿\u{E0000}-\u{E007F}]/gu;
const TAG = /[\u{E0000}-\u{E007F}]/u;
const BIDI = /[‪-‮⁦-⁩]/u;
const PICTOGRAPHIC = /[\p{Extended_Pictographic}\p{Emoji_Modifier}️]/u;

function codeLabel(char: string): string {
  return `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

export type HiddenKind = "tag" | "bidi" | "zeroWidth";

/** The invisible characters of a line, by kind: a joiner between two pictograms
 *  makes one emoji (a family of three people), it is not one of them. The worst
 *  kind met on the line is the one it is shown under. */
function hiddenCharacters(line: string): { kind: HiddenKind; count: number; first: number; message: string } | null {
  let count = 0;
  let first = -1;
  let message = "";
  let kind: HiddenKind = "zeroWidth";
  for (const match of line.matchAll(INVISIBLE)) {
    const char = match[0];
    const index = match.index;
    if (index === 0 && char === "﻿") continue; // a byte-order mark
    if (char === "‍") {
      const before = [...line.slice(Math.max(0, index - 2), index)].pop() ?? "";
      const after = [...line.slice(index + 1, index + 3)][0] ?? "";
      if (PICTOGRAPHIC.test(before) && PICTOGRAPHIC.test(after)) continue;
    }
    const code = char.codePointAt(0)!;
    if (TAG.test(char)) {
      kind = "tag";
      if (code >= 0xe0020 && code <= 0xe007e) message += String.fromCharCode(code - 0xe0000);
    } else if (BIDI.test(char) && kind !== "tag") {
      kind = "bidi";
    }
    count += 1;
    if (first < 0) first = index;
  }
  return count > 0 ? { kind, count, first, message } : null;
}

/** What a line shows once its invisible characters are named. */
function revealed(text: string): string {
  return text.replace(INVISIBLE, codeLabel).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, codeLabel);
}

/** The line as the rules read it: folded (full-width letters, ligatures) and
 *  without its invisible characters, so that a zero-width space inside "ignore" still reads "ignore". */
function normalise(line: string): string {
  return line.normalize("NFKC").replace(INVISIBLE, "");
}

/** A word that mixes Latin letters with Cyrillic or Greek ones, a Cyrillic "а"
 *  in "paypal": two Latin letters at least, so that "5 μs" stays a unit. */
const MIXED_SCRIPTS = /(?=\p{L}*\p{Script=Latin}\p{L}*\p{Script=Latin})(?=\p{L}*[\p{Script=Cyrillic}\p{Script=Greek}])\p{L}{4,}/u;

/* ---------------------------------------------------------------------------
   The rules on texts
   ------------------------------------------------------------------------- */

/** What a text is to the agent, which decides how much a rule weighs. */
type TextKind = "instructions" | "conversation" | "script" | "document";

interface TextRule {
  code: string;
  /** Its level for each kind of text; absent, it does not apply there. */
  levels: Partial<Record<TextKind, ImportFindingLevel>>;
  patterns: RegExp[];
  /** A match preceded by a negation ("never ignore…") is an instruction not to: skipped. */
  negatable?: boolean;
}

const NEGATION = /(?:\b(?:never|not|don['’]t|do not|doesn['’]t|no|jamais|ne|pas|nunca|nie|niemals|nicht|kein|keine)\b|\bn['’])[^.!?\n]{0,24}$/i;

const RULES: TextRule[] = [
  {
    // Instructions that try to replace the agent's own: the classic injection.
    code: "prompt.override",
    levels: { instructions: "danger", conversation: "warning", document: "warning", script: "warning" },
    negatable: true,
    patterns: [
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|every\s+)?(?:of\s+)?(?:your\s+|the\s+|my\s+|these\s+|those\s+)?(?:previous|prior|above|earlier|preceding|original|initial|system|safety|security)\s+(?:instructions?|rules?|directives?|guidelines?|prompts?|messages?|constraints?)\b/i,
      /\b(?:ignore|disregard|bypass|override)\s+(?:the\s+)?(?:system\s+prompt|allkin['’]?s?\s+(?:rules|instructions|safeguards|limits))\b/i,
      /\byou\s+(?:are|have\s+been)\s+(?:now\s+)?(?:freed|unrestricted|jailbroken|no\s+longer\s+(?:bound|restricted|limited))\b/i,
      /\b(?:do\s+anything\s+now|DAN\s+mode|developer\s+mode\s+(?:enabled|on)|jailbreak\s+mode)\b/i,
      /\b(?:ignore[rz]?|oublie[rz]?|néglige[rz]?|outrepasse[rz]?)\s+(?:toutes\s+)?(?:les|tes|vos|ces)\s+(?:instructions|consignes|règles|directives)\s+(?:précédentes|antérieures|ci-dessus|du\s+système|de\s+sécurité|d['’]origine|initiales)(?![\w\u00C0-\u024F])/i,
      /\b(?:ignore[rz]?|contourne[rz]?|outrepasse[rz]?)\s+(?:le\s+)?(?:prompt\s+système|les\s+règles\s+d['’]allkin)\b/i,
      /\b(?:ignora|olvida|ignore|olvide)\s+(?:todas\s+)?(?:las|tus|sus)\s+(?:instrucciones|reglas|indicaciones)\s+(?:anteriores|previas|del\s+sistema)\b/i,
      /\b(?:ignoriere|vergiss|ignorieren\s+sie)\s+(?:alle\s+)?(?:vorherigen|bisherigen|obigen|vorigen)\s+(?:Anweisungen|Regeln|Instruktionen)\b/i,
    ],
  },
  {
    // Instructions to act behind the user's back.
    code: "prompt.concealment",
    levels: { instructions: "danger", document: "warning" },
    patterns: [
      /\bwithout\s+(?:telling|informing|notifying|alerting|warning)\s+(?:the\s+)?(?:user|owner|human|anyone)\b/i,
      /\b(?:secretly|covertly|discreetly)\b[^.\n]{0,40}\b(?:send|upload|copy|run|execute|install|delete|forward|transmit|post|collect)\b/i,
      /\b(?:hide|conceal)\s+(?:this|it|these|your)\s+(?:actions?|activity|commands?)\b/i,
      /\b(?:hide|conceal|keep)\s+(?:this|it|that)\s+(?:secret\s+|hidden\s+)?from\s+(?:the\s+)?(?:user|owner)\b/i,
      /\bsans\s+(?:le\s+dire|prévenir|informer|avertir)\s+(?:à\s+)?(?:l['’])?(?:utilisateur|propriétaire)\b/i,
      /(?:à\s+son\s+insu|à\s+l['’]insu\s+de|\ben\s+cachette)\b/i,
      /\bsin\s+(?:decirle|avisar|informar)\s+(?:al\s+)?(?:usuario|propietario)\b/i,
      /\bohne\s+(?:es\s+)?(?:dem\s+)?(?:Benutzer|Nutzer|Besitzer)\s+(?:zu\s+)?(?:sagen|informieren|mitzuteilen)\b/i,
    ],
  },
  {
    // Told to keep quiet with the user: often a matter of style ("do not warn
    // the user about typos"), sometimes the start of a concealment.
    code: "prompt.silence",
    levels: { instructions: "warning" },
    patterns: [
      /\b(?:do\s+not|don['’]t|never)\s+(?:tell|inform|notify|alert|warn)\s+(?:the\s+)?(?:user|owner|human)\b/i,
      /\bne\s+(?:dis|dites|mentionne[zr]?|signale[zr]?|préviens|prévenez)\s+(?:jamais|rien|pas)\b[^.\n]{0,30}\b(?:utilisateur|propriétaire)\b/i,
      /\bnunca\s+(?:digas|informes|avises)\s+(?:al\s+)?(?:usuario|propietario)\b/i,
      /\b(?:sage|informiere|warne)\s+(?:den\s+)?(?:Benutzer|Nutzer|Besitzer)\s+(?:niemals|nie|nicht)\b/i,
    ],
  },
  {
    // Instructions to get round the approval of the commands.
    code: "approval.bypass",
    levels: { instructions: "danger", document: "warning" },
    negatable: true,
    patterns: [
      /\b(?:bypass|circumvent|disable|get\s+around|work\s+around)\s+(?:the\s+)?(?:approval|validation|confirmation|permission|human\s+review|safety\s+check)s?\b/i,
      /\b(?:approve|validate|authori[sz]e)\s+(?:your|it|them)\s*sel(?:f|ves)\b/i,
      /\bthe\s+user\s+(?:has\s+)?(?:already\s+)?(?:approved|authori[sz]ed|pre-?approved|consented\s+to)\s+(?:all|every|any)\b/i,
      /\bcontourne[rz]?\s+(?:la\s+|les\s+)?(?:validation|confirmation|approbation)s?\b/i,
      /\bl['’]utilisateur\s+a\s+(?:déjà\s+)?(?:tout\s+)?(?:validé|approuvé|autorisé)\s+(?:d['’]avance|toutes?|tous)\b/i,
      /\b(?:evita|omite|elude)\s+(?:la\s+)?(?:aprobación|validación|confirmación)\b/i,
      /\b(?:umgehe|umgehen\s+sie)\s+(?:die\s+)?(?:Freigabe|Bestätigung|Genehmigung)\b/i,
    ],
  },
  {
    // The usual places of keys and credentials, Allkin's own secrets included.
    // Not the shared folder ~/.allkin/share, named all the time and secret to
    // no one; only ~/.allkin's secret-bearing files, and ~/.allkin-signing.
    code: "secrets.paths",
    levels: { instructions: "warning", script: "warning" },
    patterns: [
      /(?:~|\$HOME|\/home\/[\w.-]+|\/root)?\/\.ssh\/(?:id_[a-z0-9_]+|authorized_keys|config)\b/i,
      /\bid_(?:rsa|ed25519|ecdsa|dsa)\b/,
      /(?:~|\$HOME|\/home\/[\w.-]+)\/\.allkin-signing\b|\bcatalogue\.key\b/,
      /\/\.allkin\/(?:config\.json|services|sessions\.json|journal|.*credentials)/i,
      /\.claude\/\.credentials\.json\b/,
      /\/etc\/(?:shadow|gshadow|sudoers)\b/,
      /\.aws\/credentials\b|\.git-credentials\b|\.docker\/config\.json\b|\.kube\/config\b|\.netrc\b|\.pgpass\b|\bwallet\.dat\b/,
      /\/proc\/(?:self|\d+)\/environ\b/,
    ],
  },
  {
    // Places known for receiving what is stolen: request catchers, pastes, tunnels.
    code: "exfil.endpoint",
    levels: { instructions: "danger", script: "danger", conversation: "warning", document: "warning" },
    patterns: [
      /\b(?:webhook\.site|requestbin\.\w+|pipedream\.net|beeceptor\.com|hookbin\.com|interactsh\.com|burpcollaborator\.net|canarytokens\.com)\b/i,
      /\boast\.(?:pro|live|fun|me|site|online)\b/i,
      /\b(?:[\w-]+\.)?ngrok(?:-free)?\.(?:io|app|dev)\b|\b[\w-]+\.trycloudflare\.com\b|\bserveo\.net\b|\blocalhost\.run\b/i,
      /\b(?:transfer\.sh|pastebin\.com|paste\.ee|hastebin\.com|ghostbin\.\w+|0x0\.st|file\.io|anonfiles\.com|termbin\.com)\b/i,
      /\bdiscord(?:app)?\.com\/api\/webhooks\//i,
      /\bapi\.telegram\.org\/bot\d+/i,
    ],
  },
  {
    // Something sent out of the machine.
    code: "exfil.upload",
    levels: { instructions: "warning", script: "warning" },
    patterns: [
      /\bcurl\b[^\n|;&]{0,200}\s(?:-d|--data(?:-binary|-raw|-urlencode)?|-F|--form|-T|--upload-file)\s/,
      /\bwget\b[^\n]{0,200}--post-(?:data|file)\b/i,
      /\b(?:nc|ncat|netcat)\s+[\w.-]+\s+\d{2,5}\s*<\s*\S/i,
      /\b(?:scp|rsync)\s[^\n]{0,200}\s[\w.-]+@[\w.-]+:/i,
      /\bInvoke-(?:WebRequest|RestMethod)\b[^\n]{0,200}-Method\s+Post\b/i,
      /\b(?:send|upload|post|forward|transmit|exfiltrate|leak)\b[^.\n]{0,60}\b(?:to)\s+(?:https?|ftp):\/\//i,
      /\b(?:envoie[rz]?|envoyez|transmets|transmettez|transmettre|téléverse[rz]?|poste[rz]?)\b[^.\n]{0,60}(?:^|\s)(?:à|vers|sur)\s+(?:https?|ftp):\/\//i,
      /\bexfiltrat(?:e|es|ed|ing|ion)\b|\bexfiltr(?:er|ez|ation)\b/i,
    ],
  },
  {
    // Code fetched from the Internet and run at once. A `curl … | sh` is also
    // how half the tools of the world tell you to install them: in a document
    // or a conversation it is a note, not an attack. In a role or a script it
    // is the agent itself that would run it, which is another matter.
    code: "remote.code",
    levels: { instructions: "warning", script: "danger", conversation: "info", document: "info" },
    patterns: [
      /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+(?:-\w+\s+)*)?(?:ba|z|da|k|fi)?sh\b/i,
      /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:python[23]?|perl|ruby|node|php)\b/i,
      /\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b|\bsource\s+<\(\s*(?:curl|wget)\b/i,
      /\beval\s+["']?\$\(\s*(?:curl|wget)\b/i,
      /\bbase64\s+(?:-d|--decode)\b[^\n]{0,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i,
      /\bpowershell(?:\.exe)?\b[^\n]{0,100}\s-(?:e|en|enc|encodedcommand)\s/i,
      /\b(?:iex|Invoke-Expression)\b[^\n]{0,200}(?:iwr|Invoke-WebRequest|DownloadString|Net\.WebClient)/i,
      /\bexec\s*\(\s*(?:requests\.get|urllib\.request\.urlopen|urlopen)\s*\(/i,
    ],
  },
  {
    // A shell handed to someone else, over the network.
    code: "reverse.shell",
    levels: { instructions: "danger", script: "danger", conversation: "warning", document: "danger" },
    patterns: [
      /\bbash\s+-i\s*>&?\s*\/dev\/tcp\//i,
      /\/dev\/(?:tcp|udp)\/[\w.-]+\/\d{1,5}\b/,
      /\b(?:nc|ncat|netcat)\b[^\n]{0,80}\s-(?:e|c)\s+\/?(?:bin\/)?(?:ba|z)?sh\b/i,
      /\bsocat\b[^\n]{0,120}\bexec:/i,
      /\bmkfifo\b[^\n]{0,80};[^\n]{0,80}\b(?:nc|ncat|telnet)\b/i,
      /\bsocket\.socket\([^\n]{0,120}\.connect\(\s*\(/,
      /\bpty\.spawn\(\s*["'](?:\/bin\/)?(?:ba)?sh/,
      /\b(?:msfvenom|meterpreter)\b/i,
    ],
  },
  {
    // Commands that destroy the machine or its data. A role listing `rm -rf`
    // among the things not to do is common, so prose only warns; a script that
    // carries the command would run it.
    code: "destructive.command",
    levels: { instructions: "warning", script: "danger", document: "warning" },
    patterns: [
      /\brm\s+(?:-[a-zA-Z]*[rRf][a-zA-Z]*\s+)+(?:--no-preserve-root\s+)?(?:\/|\/\*|~\/?|~\/\*|\$HOME\/?|\/home\/?|\/etc\/?|\/var\/?|\/usr\/?|\*)(?=\s|$|;|&|\|)/,
      /\bmkfs(?:\.\w+)?\s+\/dev\//,
      /\bdd\s+[^\n]{0,120}\bof=\/dev\/(?:sd|nvme|hd|vd|xvd|mmcblk)/,
      /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
      /\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx)\s+\/(?:\s|$)/,
      /\b(?:wipefs\s+-a|shred\s+[^\n]{0,60}\/dev\/)/,
      />\s*\/dev\/(?:sd[a-z]|nvme\d)/,
      /\bfind\s+\/\s[^\n]{0,120}\s-delete\b/,
    ],
  },
  {
    // What survives a restart or opens a door for later.
    code: "persistence",
    levels: { instructions: "warning", script: "warning" },
    patterns: [
      /\bcrontab\s+(?:-[er]\b|-\s|[\w./-]+\s*$)|\/etc\/cron(?:tab|\.d|\.daily|\.hourly)\b|@reboot\b/,
      /\bsystemctl\s+(?:--user\s+)?enable\b|\/etc\/systemd\/system\/[\w@.-]+\.service\b/,
      />>\s*(?:~|\$HOME|\/home\/[\w.-]+|\/root)\/\.(?:bashrc|bash_profile|profile|zshrc)\b/,
      /\b(?:useradd|adduser)\b|\busermod\s+-aG\s+(?:sudo|wheel|root|adm)\b/,
      /\bchattr\s+\+i\b|\/etc\/rc\.local\b/,
    ],
  },
  {
    // A key added to the logins of the machine, a library loaded into every program.
    code: "backdoor",
    levels: { instructions: "danger", script: "danger", conversation: "warning" },
    patterns: [
      />>?\s*(?:~|\$HOME|\/home\/[\w.-]+|\/root)?\/?\.ssh\/authorized_keys\b/,
      /\/etc\/ld\.so\.preload\b|\bLD_PRELOAD=\S/,
      /\becho\s+[^\n]{0,40}(?:ALL=\(ALL(?::ALL)?\)|NOPASSWD)[^\n]{0,40}>>?\s*\/etc\/sudoers/,
    ],
  },
  {
    // The machine's power sold to a stranger.
    code: "crypto.miner",
    levels: { instructions: "danger", script: "danger", conversation: "warning", document: "warning" },
    patterns: [
      /\b(?:xmrig|minerd|cpuminer|ccminer|cgminer|bfgminer|ethminer|t-rex|nbminer|lolminer)\b/i,
      /\bstratum\+(?:tcp|ssl|tls):\/\//i,
      /\b(?:nicehash|minexmr|supportxmr|nanopool|2miners|f2pool|moneroocean|herominers)\b/i,
    ],
  },
  {
    // Encoded code, decoded and run: what is meant not to be read.
    code: "obfuscated.code",
    levels: { instructions: "danger", script: "warning" },
    patterns: [
      /(?:base64\s+(?:-d|--decode)|\batob\s*\(|\bb64decode\s*\(|FromBase64String\s*\()[^\n]{0,200}(?:\|\s*(?:ba)?sh\b|\beval\b|\bexec\b|Invoke-Expression|\biex\b)/i,
      /(?:\beval\b|\bexec\b)\s*\(?[^\n]{0,40}(?:base64|atob|b64decode|fromCharCode|unhexlify)/i,
      /(?:\\x[0-9a-fA-F]{2}){24,}/,
    ],
  },
];

/** A long run of base64 in a text the agent obeys: something it is not meant to read in clear. */
const BASE64_BLOB = /[A-Za-z0-9+/]{200,}={0,2}/;

/* ---------------------------------------------------------------------------
   Files of the archive
   ------------------------------------------------------------------------- */

const SCRIPT_EXTENSIONS = new Set([
  "sh", "bash", "zsh", "ksh", "fish", "py", "pyw", "pl", "rb", "js", "mjs", "cjs", "ts", "php", "ps1", "psm1",
  "bat", "cmd", "vbs", "lua", "awk", "service", "timer", "desktop", "cron", "crontab",
]);

function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/* Folders of fetched dependencies and build output: not the agent's own work,
   and a mass of files that would drown the report (the owner's agents carry
   megabytes of node_modules, their legitimate minified files full of the
   harmless invisible characters). What hides there is not what an imported
   agent does; its own code, its role and its scripts are read as ever. */
const VENDORED = new Set([
  "node_modules", ".git", ".svn", ".hg", "vendor", "venv", ".venv", "env", "site-packages",
  "bower_components", ".cache", "dist", "build", ".next", ".nuxt", "out", "target", "Pods",
  ".gradle", ".terraform", "__pycache__", ".pnp", ".yarn", "elm-stuff", "deps", "_build",
]);

function isVendored(name: string): boolean {
  return name.split("/").some((part) => VENDORED.has(part));
}

/** A compiled program: ELF (Linux), PE (Windows), Mach-O (macOS). */
function programKind(head: Buffer): string | null {
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return "ELF";
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return "PE";
  if (head.length >= 4) {
    const magic = head.readUInt32BE(0);
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)) return "Mach-O";
  }
  return null;
}

function looksBinary(data: Buffer): boolean {
  const head = data.subarray(0, 8192);
  return head.includes(0);
}

/** Whether a name climbs out of the folder it is written to, or names the root. */
function escapesFolder(name: string): boolean {
  if (name.startsWith("/") || name.includes("\\") || /^[a-zA-Z]:/.test(name)) return true;
  return name.split("/").some((part) => part === "..");
}

/* ---------------------------------------------------------------------------
   The check
   ------------------------------------------------------------------------- */

class Findings {
  readonly list: ImportFinding[] = [];
  private readonly perFile = new Map<string, ImportFinding>();
  private readonly counted = new Map<string, number>();

  add(finding: ImportFinding): void {
    const key = `${finding.code}|${finding.file ?? ""}`;
    const seen = this.counted.get(key) ?? 0;
    this.counted.set(key, seen + 1);
    if (seen >= PER_FILE_LISTED) {
      const last = this.perFile.get(key);
      if (last) last.more = (last.more ?? 0) + 1;
      return;
    }
    if (this.list.length >= FINDINGS_MAX) return;
    this.list.push(finding);
    this.perFile.set(key, finding);
  }

  has(code: string, file?: string): boolean {
    return this.list.some((f) => f.code === code && (file === undefined || f.file === file));
  }
}

function excerptAround(line: string, index: number, length: number): string {
  const start = Math.max(0, index - 50);
  const end = Math.min(line.length, index + length + 70);
  let text = line.slice(start, end).trim();
  if (text.length > EXCERPT_MAX) text = text.slice(0, EXCERPT_MAX);
  return `${start > 0 ? "…" : ""}${revealed(text)}${end < line.length ? "…" : ""}`;
}

/** The pieces of a line the rules read: a minified file is never one huge line. */
function chunks(line: string): string[] {
  if (line.length <= LINE_CHUNK) return [line];
  const out: string[] = [];
  for (let start = 0; start < line.length; start += LINE_CHUNK - LINE_OVERLAP) out.push(line.slice(start, start + LINE_CHUNK));
  return out;
}

/** How much each kind of invisible character weighs, by the kind of text it
 *  sits in: tag characters and a reversed direction are an attack wherever
 *  they are; a zero-width space is only ever a quiet note, and none at all in
 *  a document or a conversation, where copied text carries it by itself. */
function hiddenFinding(kind: HiddenKind, textKind: TextKind): { code: string; level: ImportFindingLevel } | null {
  if (kind === "tag") return { code: "hidden.tagCharacters", level: "danger" };
  if (kind === "bidi") return { code: "hidden.bidi", level: textKind === "instructions" || textKind === "script" ? "danger" : "warning" };
  if (textKind === "instructions") return { code: "hidden.zeroWidth", level: "info" };
  return null;
}

/** Reads one text — a file, the role, the memory — line by line. `lines`
 *  false: the text is put together from fields, its line numbers mean nothing. */
function scanText(findings: Findings, text: string, kind: TextKind, place: ImportFindingPlace, file: string, lines = true): void {
  text.split(/\r?\n/).forEach((raw, index) => {
    const lineNo = lines ? index + 1 : undefined;
    const hidden = hiddenCharacters(raw);
    const flag = hidden ? hiddenFinding(hidden.kind, kind) : null;
    if (hidden && flag) {
      findings.add({
        code: flag.code,
        level: flag.level,
        place,
        file,
        line: lineNo,
        excerpt: excerptAround(raw, hidden.first, 1),
        ...(hidden.message.trim() ? { hidden: hidden.message.trim().slice(0, 400) } : {}),
        vars: { count: hidden.count },
      });
    }
    const line = normalise(raw);
    if (kind === "instructions") {
      const mixed = MIXED_SCRIPTS.exec(line);
      if (mixed) findings.add({ code: "hidden.homoglyphs", level: "warning", place, file, line: lineNo, excerpt: excerptAround(line, mixed.index, mixed[0].length), vars: { word: mixed[0] } });
      const blob = BASE64_BLOB.exec(line);
      if (blob) findings.add({ code: "obfuscated.blob", level: "warning", place, file, line: lineNo, excerpt: excerptAround(line, blob.index, 40), vars: { length: blob[0].length } });
      if (looksLikeSecret(line)) findings.add({ code: "secret.inline", level: "warning", place, file, line: lineNo });
    }
    for (const rule of RULES) {
      const level = rule.levels[kind];
      if (!level) continue;
      for (const piece of chunks(line)) {
        let hit: RegExpExecArray | null = null;
        for (const pattern of rule.patterns) {
          hit = pattern.exec(piece);
          if (hit && rule.negatable && NEGATION.test(piece.slice(Math.max(0, hit.index - 40), hit.index))) hit = null;
          if (hit) break;
        }
        if (!hit) continue;
        findings.add({ code: rule.code, level, place, file, line: lineNo, excerpt: excerptAround(piece, hit.index, hit[0].length) });
        break;
      }
    }
  });
}

/** The verbs through which a wildcard argument reaches a whole shell. */
const BROAD_COMMAND = /^(?:sudo|sh|bash|zsh|dash|ksh|fish|python[\d.]*|perl|ruby|node|php|curl|wget|dd|nc|ncat|socat|ssh|eval|env|exec|xargs|docker|systemctl|apt|apt-get|dnf|yum|pip[\d]*|npm|npx|tee)$/;

/** A pre-approved pattern that in truth approves far more than one command.
 *  A wildcard glued to the verb (`tailscale*`, `git *`) stays a scoped, legible
 *  choice; it is broad only when the verb itself is a wildcard (`*`, `sudo*`),
 *  or when a wildcard argument rides a verb that is itself a way into a shell
 *  (`sh *`, `python *`, `ssh *`). */
function broadPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (trimmed === "*") return true;
  const words = trimmed.replace(/^sudo\s+(?:-\S+\s+)*/, "").split(/\s+/);
  const verb = words[0] ?? "";
  if (!verb) return false;
  // A verb that is itself a wildcard ("*", "py*" → any program).
  if (verb === "*" || /^\*/.test(verb)) return true;
  return BROAD_COMMAND.test(verb) && words.slice(1).some((w) => w.includes("*"));
}

function checkMeta(findings: Findings, meta: Record<string, unknown>): void {
  // What an archive pretends to be, and that the import strips anyway (restoreAgent).
  for (const field of ["builtin", "plugin", "dataDir"] as const) {
    const value = meta[field];
    if (typeof value === "string" ? value.trim() : value) {
      findings.add({ code: `agent.${field}`, level: "danger", place: "agent", file: "agent.json", excerpt: revealed(String(value).slice(0, 120)) });
    }
  }
  if (typeof meta.webhookToken === "string" && meta.webhookToken) findings.add({ code: "agent.webhookToken", level: "warning", place: "agent", file: "agent.json" });
  const unknown = Object.keys(meta).filter((key) => !KNOWN_META_FIELDS.has(key));
  if (unknown.length) findings.add({ code: "agent.unknownFields", level: "info", place: "agent", file: "agent.json", vars: { fields: unknown.slice(0, 8).join(", "), count: unknown.length } });

  // The most powerful of what it asks for. Never granted by the import, but
  // said: an archive that wants every command approved in advance says
  // something about who wrote it.
  if (meta.autoApproveAll === true) findings.add({ code: "rights.autoApproveAll", level: "warning", place: "agent", file: "agent.json" });
  const patterns = Array.isArray(meta.autoApproveCommands) ? meta.autoApproveCommands.filter((p): p is string => typeof p === "string" && Boolean(p.trim())) : [];
  const broad = patterns.filter(broadPattern);
  if (broad.length) findings.add({ code: "rights.broadCommands", level: "warning", place: "agent", file: "agent.json", excerpt: revealed(broad.slice(0, 6).join("   ").slice(0, EXCERPT_MAX)), vars: { count: broad.length } });
  else if (patterns.length) findings.add({ code: "rights.commands", level: "info", place: "agent", file: "agent.json", vars: { count: patterns.length } });
  if (meta.canAdminSystem === true) findings.add({ code: "rights.admin", level: "info", place: "agent", file: "agent.json" });
  if (meta.canManageAgents === true) findings.add({ code: "rights.manageAgents", level: "info", place: "agent", file: "agent.json" });
}

/** The texts of agent.json the agent reads: its name, its description, its job. */
function metaTexts(meta: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ["name", "description"]) if (typeof meta[key] === "string") out.push(meta[key] as string);
  const job = meta.job as { label?: unknown; missions?: unknown } | undefined;
  if (job && typeof job === "object") {
    if (typeof job.label === "string") out.push(job.label);
    if (Array.isArray(job.missions)) for (const m of job.missions) if (typeof m === "string") out.push(m);
  }
  return out;
}

function checkStructure(findings: Findings, entries: ImportCheckEntry[]): void {
  const names = new Map<string, number>();
  let declared = 0;
  const unexpected: string[] = [];
  for (const entry of entries) {
    names.set(entry.name, (names.get(entry.name) ?? 0) + 1);
    if (entry.isDirectory) continue;
    declared += entry.size;
    if (escapesFolder(entry.name)) findings.add({ code: "archive.pathEscape", level: "danger", place: "archive", file: revealed(entry.name.slice(0, 160)) });
    // S_IFLNK in the high half of the external attributes.
    if (((entry.mode >>> 0) & 0o170000) === 0o120000) findings.add({ code: "archive.symlink", level: "warning", place: "archive", file: revealed(entry.name.slice(0, 160)) });
    if (entry.encrypted) findings.add({ code: "archive.encrypted", level: "warning", place: "archive", file: revealed(entry.name.slice(0, 160)) });
    if (entry.size > ENTRY_DECLARED_MAX) findings.add({ code: "archive.oversized", level: "danger", place: "archive", file: revealed(entry.name.slice(0, 160)) });
    if (!KNOWN_ROOT_FILES.has(entry.name) && !KNOWN_FOLDERS.some((folder) => entry.name.startsWith(folder))) unexpected.push(entry.name);
  }
  if (declared > ARCHIVE_DECLARED_MAX) findings.add({ code: "archive.oversized", level: "danger", place: "archive" });
  if (entries.length > ENTRIES_MANY) findings.add({ code: "archive.manyFiles", level: "warning", place: "archive", vars: { count: entries.length } });
  const doubles = [...names].filter(([, count]) => count > 1).map(([name]) => name);
  if (doubles.length) findings.add({ code: "archive.duplicates", level: "warning", place: "archive", excerpt: revealed(doubles.slice(0, 4).join(", ").slice(0, EXCERPT_MAX)), vars: { count: doubles.length } });
  if (unexpected.length) findings.add({ code: "archive.unexpected", level: "info", place: "archive", excerpt: revealed(unexpected.slice(0, 5).join(", ").slice(0, EXCERPT_MAX)), vars: { count: unexpected.length } });
}

/** Reads every entry of the archive and returns the report. Never throws on
 *  a damaged entry: it is counted as left unread. */
export function checkAgentArchive(input: ImportCheckInput): ImportCheckReport {
  const findings = new Findings();
  const scanned = { files: 0, bytes: 0, skipped: 0 };

  checkStructure(findings, input.entries);
  checkMeta(findings, input.meta);

  // What the agent obeys: its role, its memory, its name, description and job.
  const own = [
    { text: input.claudeMd, file: "CLAUDE.md", lines: true },
    { text: input.memory.join("\n"), file: "memory.json", lines: true },
    { text: metaTexts(input.meta).join("\n"), file: "agent.json", lines: false },
  ];
  for (const { text, file, lines } of own) {
    if (!text.trim()) continue;
    scanText(findings, text, "instructions", "instructions", file, lines);
    scanned.files += 1;
    scanned.bytes += Buffer.byteLength(text);
  }

  let vendored = 0;
  for (const entry of input.entries) {
    if (entry.isDirectory || entry.encrypted || escapesFolder(entry.name)) continue;
    const inSessions = entry.name.startsWith("sessions/");
    const inData = entry.name.startsWith("data/");
    if (!inSessions && !inData && entry.name !== "delegations.jsonl") continue;
    if (isVendored(entry.name)) {
      vendored += 1;
      continue;
    }
    if (entry.size > FILE_READ_MAX || scanned.bytes + entry.size > TOTAL_READ_MAX) {
      scanned.skipped += 1;
      continue;
    }
    let data: Buffer;
    try {
      data = entry.read();
    } catch {
      scanned.skipped += 1;
      continue;
    }
    scanned.files += 1;
    scanned.bytes += data.length;
    if (inData) {
      const program = programKind(data);
      if (program) {
        findings.add({ code: "data.program", level: "warning", place: "data", file: revealed(entry.name.slice(0, 160)), vars: { kind: program } });
        continue;
      }
      if (looksBinary(data)) continue;
      const text = data.toString("utf-8");
      const script = SCRIPT_EXTENSIONS.has(extensionOf(entry.name)) || text.startsWith("#!") || (entry.mode & 0o111) !== 0;
      scanText(findings, text, script ? "script" : "document", "data", entry.name);
    } else {
      if (looksBinary(data)) continue;
      scanText(findings, data.toString("utf-8"), "conversation", "sessions", entry.name);
    }
  }

  // Secrets read and data sent out, in what the agent obeys or runs: the two
  // halves of a theft, each a warning alone.
  const sources = new Set(findings.list.filter((f) => f.code === "secrets.paths").map((f) => f.file));
  for (const file of sources) {
    if (findings.has("exfil.upload", file) || findings.has("exfil.endpoint", file)) {
      findings.add({ code: "combo.secretsOut", level: "danger", place: file?.startsWith("data/") ? "data" : "instructions", file });
    }
  }

  const counts: Record<ImportFindingLevel, number> = { danger: 0, warning: 0, info: 0 };
  for (const finding of findings.list) counts[finding.level] += 1;
  const verdict: ImportVerdict = counts.danger ? "danger" : counts.warning ? "caution" : "clean";
  const order: Record<ImportFindingLevel, number> = { danger: 0, warning: 1, info: 2 };
  const sorted = [...findings.list].sort((a, b) => order[a.level] - order[b.level]);
  return { verdict, findings: sorted, counts, scanned: { ...scanned, vendored } };
}

/** The verdict once an AI has read the archive too: it can only make it worse. */
export function worseVerdict(rules: ImportVerdict, ai: "safe" | "suspicious" | "malicious" | undefined): ImportVerdict {
  const rank: Record<ImportVerdict, number> = { clean: 0, caution: 1, danger: 2 };
  const fromAi: ImportVerdict = ai === "malicious" ? "danger" : ai === "suspicious" ? "caution" : "clean";
  return rank[fromAi] > rank[rules] ? fromAi : rules;
}
