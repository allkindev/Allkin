/**
 * The forms of a mission (2026-12-20): a mission whose text is written by a
 * form rather than typed. The first one, and the only one so far, is the
 * security audit of a server — this machine, or a machine reached through an
 * SSH service.
 *
 * The form is kept on the mission (`form` of mission.json: its kind and its
 * values); the text of the mission is made from it on every write, and again
 * when it leaves, here and nowhere else (`formText`). What the agent receives
 * is an ordinary mission: one message, through the one door of a mission
 * (server/missions.ts). The text is the user's message to the agent: it is
 * written in the user's language, through the server's dictionaries.
 *
 * A form widens no right. The machine chosen must already be in the agent's
 * reach — the SSH service granted to it, or its right on this machine — and
 * the server checks it when the mission leaves (`checkMissionForm`), for
 * every agent of the mission. What the agent runs still goes through its
 * cards: the mode of the form ("observe", "propose", "correct") is an
 * instruction, the cards are the guarantee.
 */
import { t } from "./i18n.js";
import type { MessageKey } from "./locales/en.js";
import type { AgentMeta } from "./agents-store.js";
import { getService, listServices, PROVIDER_PRESETS } from "./services-store.js";

export type MissionFormKind = "security-audit";
export const MISSION_FORM_KINDS: readonly MissionFormKind[] = ["security-audit"];

export type AuditTarget = "here" | "ssh";
export type AuditMode = "look" | "propose" | "fix";
const AUDIT_MODES: readonly AuditMode[] = ["look", "propose", "fix"];

/** The checks, by family, in the order the form and the text show them;
 *  `on` is what a new form ticks. */
const AUDIT_FAMILIES = [
  { id: "access", checks: [["ssh", true], ["accounts", true], ["logins", true]] },
  { id: "network", checks: [["ports", true], ["firewall", true], ["containers", false]] },
  { id: "system", checks: [["updates", true], ["files", true], ["services", false], ["scan", false]] },
  { id: "web", checks: [["tls", true], ["headers", true]] },
] as const;
type AuditCheck = (typeof AUDIT_FAMILIES)[number]["checks"][number][0];
const AUDIT_CHECKS: readonly AuditCheck[] = AUDIT_FAMILIES.flatMap((f) => f.checks.map(([id]) => id));
/** The checks that look at the domains of the form. */
const WEB_CHECKS: readonly AuditCheck[] = ["tls", "headers"];

export interface SecurityAuditValues {
  target: AuditTarget;
  /** The SSH service of the machine, when `target` is "ssh"; "" while none. */
  serviceId: string;
  mode: AuditMode;
  checks: AuditCheck[];
  /** The domains the web checks test, as typed (normalised): "a.com, b.org". */
  domains: string;
  /** The folder of the shared folder the report goes in, "" for the reply. */
  reportDir: string;
}

export interface MissionForm {
  kind: MissionFormKind;
  values: SecurityAuditValues;
}

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const MAX_DOMAINS = 10;
const REPORT_DIR_MAX = 120;

/** A form value refused: `field` names the control it goes under. */
export class MissionFormError extends Error {
  constructor(
    message: string,
    readonly field: string
  ) {
    super(message);
  }
}

/** The SSH services of the machine, the ones a form may name. */
export function sshServices(): { id: string; label: string }[] {
  return listServices()
    .filter((service) => PROVIDER_PRESETS[service.provider]?.ssh)
    .map((service) => ({ id: service.id, label: service.label }));
}

function isSshService(id: string): boolean {
  const service = id ? getService(id) : undefined;
  return Boolean(service && PROVIDER_PRESETS[service.provider]?.ssh);
}

function defaultValues(): SecurityAuditValues {
  const ssh = sshServices();
  return {
    target: ssh.length ? "ssh" : "here",
    serviceId: ssh[0]?.id ?? "",
    mode: "look",
    checks: AUDIT_FAMILIES.flatMap((f) => f.checks.filter(([, on]) => on).map(([id]) => id)),
    domains: "",
    reportDir: "audits",
  };
}

/** The domains as typed, cleaned: lower case, no scheme nor path, no repeat. */
function cleanDomains(raw: string): string {
  const list = raw
    .split(/[\s,;]+/)
    .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/\.$/, ""))
    .filter(Boolean);
  return [...new Set(list)].join(", ");
}

/** The folder of the report, relative to the shared folder: no way out of it. */
function cleanReportDir(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
}

function reportDirProblem(dir: string): boolean {
  return dir.length > REPORT_DIR_MAX || dir.split("/").some((part) => part === "." || part === ".." || part.startsWith("~")) || /[\0<>:"|?*\n\r]/.test(dir);
}

/**
 * A form as written on a mission or sent by the page, made whole: a known
 * kind, every value known or its default. `strict` refuses what is wrong
 * (a write from the page) instead of mending it (a file read back).
 */
export function normalizeForm(raw: unknown, { strict = false } = {}): MissionForm | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as { kind?: unknown; values?: unknown };
  if (!MISSION_FORM_KINDS.includes(r.kind as MissionFormKind)) {
    if (strict) throw new MissionFormError(t("missionForm.unknown"), "form");
    return undefined;
  }
  const base = defaultValues();
  const v = (r.values && typeof r.values === "object" ? r.values : {}) as Partial<Record<keyof SecurityAuditValues, unknown>>;
  const target: AuditTarget = v.target === "here" || v.target === "ssh" ? v.target : base.target;
  const serviceId = typeof v.serviceId === "string" ? v.serviceId.trim() : base.serviceId;
  const mode: AuditMode = AUDIT_MODES.includes(v.mode as AuditMode) ? (v.mode as AuditMode) : base.mode;
  const checks = Array.isArray(v.checks) ? AUDIT_CHECKS.filter((id) => (v.checks as unknown[]).includes(id)) : base.checks;
  const domains = typeof v.domains === "string" ? cleanDomains(v.domains) : base.domains;
  const reportDir = typeof v.reportDir === "string" ? cleanReportDir(v.reportDir) : base.reportDir;
  // The domains are judged when the mission leaves (checkMissionForm): a
  // name being typed is not wrong yet.
  if (strict && reportDirProblem(reportDir)) throw new MissionFormError(t("missionForm.error.reportDir"), "reportDir");
  return {
    kind: "security-audit",
    values: {
      target,
      serviceId,
      mode,
      checks,
      domains,
      reportDir: reportDirProblem(reportDir) ? base.reportDir : reportDir,
    },
  };
}

const checkName = (id: AuditCheck) => t(`missionForm.check.${id}.name` as MessageKey);
const checkNote = (id: AuditCheck) => t(`missionForm.check.${id}.note` as MessageKey);

/** The text the form writes: what the agent reads under the title. Markdown,
 *  in the user's language. */
export function formText(form: MissionForm): string {
  const v = form.values;
  const service = v.target === "ssh" && v.serviceId ? getService(v.serviceId) : undefined;
  const intro =
    v.target === "ssh"
      ? service
        ? t("missionForm.text.introSsh", { label: service.label, id: service.id })
        : t("missionForm.text.introSshNone")
      : t("missionForm.text.introHere");
  const domains = v.domains || t("missionForm.text.domainsNone");
  const checks = v.checks.map((id, i) => `${i + 1}. **${checkName(id)}** — ${checkNote(id)}${WEB_CHECKS.includes(id) ? ` (${domains})` : ""}`);
  const rules = [t("missionForm.text.ruleAccess"), t("missionForm.text.ruleSecrets"), ...(v.mode === "fix" ? [t("missionForm.text.ruleUndo")] : [])];
  const report = v.reportDir ? t("missionForm.text.reportFile", { dir: v.reportDir }) : t("missionForm.text.reportReply");
  return [
    `${intro} ${t(`missionForm.text.mode.${v.mode}` as MessageKey)}`,
    `## ${t("missionForm.text.checks")}`,
    checks.length ? checks.join("\n") : t("missionForm.text.checksNone"),
    `## ${t("missionForm.text.rules")}`,
    rules.map((r) => `- ${r}`).join("\n"),
    `## ${t("missionForm.text.report")}`,
    report,
  ].join("\n\n");
}

/** What the page needs to draw a form: its words, its choices, the SSH
 *  services there are. In the user's language. */
export function formSchemas() {
  return {
    forms: [
      {
        kind: "security-audit" as const,
        name: t("missionForm.securityAudit.name"),
        description: t("missionForm.securityAudit.description"),
        title: t("missionForm.securityAudit.title"),
        families: AUDIT_FAMILIES.map((f) => ({
          id: f.id,
          name: t(`missionForm.family.${f.id}` as MessageKey),
          checks: f.checks.map(([id]) => ({ id, name: checkName(id), note: checkNote(id) })),
        })),
        modes: AUDIT_MODES.map((id) => ({ id, name: t(`missionForm.mode.${id}` as MessageKey), note: t(`missionForm.mode.${id}.note` as MessageKey) })),
        defaults: defaultValues(),
      },
    ],
    sshServices: sshServices(),
  };
}

/** A form that cannot leave: `code` for the page, `field` the control. */
export class MissionFormSendError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly field: string
  ) {
    super(message);
  }
}

/**
 * The machine is in reach of every agent of the mission, as the form asks:
 * the SSH service granted to it, or the right on this machine the mode needs
 * (reading to observe or propose, administering to correct). Checked when
 * the mission leaves, by hand or by an action.
 */
export function checkMissionForm(form: MissionForm, agents: AgentMeta[]): void {
  const v = form.values;
  if (v.checks.length === 0) throw new MissionFormSendError(t("missionForm.error.noChecks"), "form-checks", "checks");
  const domains = v.domains ? v.domains.split(", ") : [];
  if (domains.length > MAX_DOMAINS) throw new MissionFormSendError(t("missionForm.error.tooManyDomains", { max: MAX_DOMAINS }), "form-domains", "domains");
  const bad = domains.find((d) => !DOMAIN_PATTERN.test(d));
  if (bad) throw new MissionFormSendError(t("missionForm.error.domain", { domain: bad }), "form-domains", "domains");
  if (v.target === "ssh") {
    if (!v.serviceId) throw new MissionFormSendError(t("missionForm.error.noService"), "form-service", "target");
    if (!isSshService(v.serviceId)) throw new MissionFormSendError(t("missionForm.error.serviceGone"), "form-service", "target");
    const service = getService(v.serviceId)!;
    const without = agents.find((agent) => !(agent.enabledServiceIds ?? []).includes(service.id));
    if (without) throw new MissionFormSendError(t("missionForm.error.notGranted", { agent: without.name, service: service.label }), "form-ssh-grant", "target");
    return;
  }
  const needsAdmin = v.mode === "fix";
  const without = agents.find((agent) => !(agent.canAdminSystem || (!needsAdmin && agent.canReadSystem)));
  if (without) {
    throw new MissionFormSendError(t(needsAdmin ? "missionForm.error.noAdminRight" : "missionForm.error.noSystemRight", { agent: without.name }), "form-system-right", needsAdmin ? "mode" : "target");
  }
}
