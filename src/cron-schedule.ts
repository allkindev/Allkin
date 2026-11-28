/**
 * Lire une fréquence cron comme un humain : la phrase qui la dit, les
 * prochaines exécutions, et si elle s'exécutera encore.
 *
 * La page « Tâches planifiées » ne montre plus d'expression brute : « 30 6 * * 1-5 »
 * ne dit rien à personne, « Du lundi au vendredi à 06:30 » dit tout. Le calcul
 * est fait ici, côté serveur, parce que c'est l'horloge de la MACHINE qui
 * compte — cron tourne à l'heure locale du serveur, pas à celle du navigateur.
 *
 * Sémantique cron standard (Vixie) : minute heure jour-du-mois mois
 * jour-de-semaine ; 0 et 7 valent dimanche ; quand jour-du-mois ET
 * jour-de-semaine sont tous deux restreints, un jour qui satisfait l'un OU
 * l'autre convient.
 */
import { currentLanguage, t, tn } from "./i18n.js";

const SHORTCUT_EXPANSION: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

interface Field {
  values: Set<number>;
  /** Le champ vaut « * » (sans pas) : il ne restreint rien. */
  any: boolean;
}

interface Parsed {
  minute: Field;
  hour: Field;
  dom: Field;
  month: Field;
  dow: Field;
}

function parseField(text: string, min: number, max: number): Field {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText ? Number(stepText) : 1;
    if (!Number.isInteger(step) || step < 1) throw new Error(t("stores.schedule.invalidStep", { part }));
    let lo = min;
    let hi = max;
    if (range !== "*") {
      const [a, b] = range.split("-");
      lo = Number(a);
      hi = b !== undefined ? Number(b) : stepText ? max : lo;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      throw new Error(t("stores.schedule.outOfRange", { part, min, max }));
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values, any: text === "*" };
}

function parse(schedule: string): Parsed | null {
  const expr = SHORTCUT_EXPANSION[schedule] ?? schedule;
  if (expr.startsWith("@")) return null; // @reboot : pas d'heure
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(t("stores.schedule.fiveFields"));
  const dow = parseField(f[4], 0, 7);
  if (dow.values.has(7)) dow.values.add(0);
  return {
    minute: parseField(f[0], 0, 59),
    hour: parseField(f[1], 0, 23),
    dom: parseField(f[2], 1, 31),
    month: parseField(f[3], 1, 12),
    dow,
  };
}

function dayMatches(p: Parsed, d: Date): boolean {
  if (!p.month.values.has(d.getMonth() + 1)) return false;
  const domOk = p.dom.values.has(d.getDate());
  const dowOk = p.dow.values.has(d.getDay());
  if (!p.dom.any && !p.dow.any) return domOk || dowOk;
  return domOk && dowOk;
}

/** Les `count` prochaines exécutions après `from`, sur au plus ~4 ans. */
export function nextRuns(schedule: string, count = 3, from = new Date()): Date[] {
  const p = parse(schedule);
  if (!p) return [];
  const runs: Date[] = [];
  const hours = [...p.hour.values].sort((a, b) => a - b);
  const minutes = [...p.minute.values].sort((a, b) => a - b);
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (let i = 0; i < 1500 && runs.length < count; i++, day.setDate(day.getDate() + 1)) {
    if (!dayMatches(p, day)) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
        if (t > from) {
          runs.push(t);
          if (runs.length >= count) return runs;
        }
      }
    }
  }
  return runs;
}

/**
 * Une tâche « à date fixe » : un jour et un mois précis, sans jour de semaine.
 * Cron ne connaît pas l'année — une telle tâche revient donc l'an prochain,
 * ce que personne n'a demandé : « rappelle-moi demain à 9 h » ne veut pas dire
 * « tous les 27 septembre ». Une fois sa date de l'année passée, elle est
 * considérée comme terminée.
 */
export function oneShotDate(schedule: string, now = new Date()): Date | null {
  const expr = SHORTCUT_EXPANSION[schedule] ?? schedule;
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || f[4] !== "*") return null;
  if (![f[0], f[1], f[2], f[3]].every((x) => /^\d+$/.test(x))) return null;
  return new Date(now.getFullYear(), Number(f[3]) - 1, Number(f[2]), Number(f[1]), Number(f[0]));
}

const pad = (n: number) => String(n).padStart(2, "0");

/* Names, times and lists are written by Intl in the language in force: the
   dictionaries only hold the sentences around them. */

/** "Monday", "lundi"… — `day` as cron counts it, 0 and 7 being Sunday. */
function dayName(day: number): string {
  // 2 January 2000 was a Sunday.
  return new Intl.DateTimeFormat(currentLanguage(), { weekday: "long" }).format(new Date(2000, 0, 2 + (day % 7)));
}

/** "January", "janvier"… — `month` from 1 to 12. */
function monthName(month: number): string {
  return new Intl.DateTimeFormat(currentLanguage(), { month: "long" }).format(new Date(2000, month - 1, 1));
}

/** "6:30 AM", "06:30"… the way the language writes a time of day. */
function timeOfDay(hour: number, minute: number): string {
  return new Intl.DateTimeFormat(currentLanguage(), { timeStyle: "short" }).format(new Date(2000, 0, 1, hour, minute));
}

/** "a, b and c", "a, b et c"… */
function joinList(items: string[]): string {
  return new Intl.ListFormat(currentLanguage(), { style: "long", type: "conjunction" }).format(items);
}

/** "1st", "1er", "1."… the day of the month as the language writes it in a date. */
function dayOfMonth(day: number): string {
  let form = "other";
  try {
    form = new Intl.PluralRules(currentLanguage(), { type: "ordinal" }).select(day);
  } catch {
    // Unknown locale for this runtime: "other" is always there.
  }
  if (form === "one") return t("stores.schedule.dayOrdinal.one", { day });
  if (form === "two") return t("stores.schedule.dayOrdinal.two", { day });
  if (form === "few") return t("stores.schedule.dayOrdinal.few", { day });
  return t("stores.schedule.dayOrdinal.other", { day });
}

/** "06:30", "08:00 and 18:00" — or null when the times cannot simply be listed. */
function timesOf(p: Parsed): string | null {
  if (p.hour.any || p.minute.any || p.hour.values.size * p.minute.values.size > 4) return null;
  const times: string[] = [];
  for (const h of [...p.hour.values].sort((a, b) => a - b)) {
    for (const m of [...p.minute.values].sort((a, b) => a - b)) times.push(timeOfDay(h, m));
  }
  return joinList(times);
}

/** The sentence of a schedule that only restricts the days of the week. */
function daysOfWeekAt(field: Field, times: string): string {
  const v = [...field.values].filter((d) => d !== 7).sort((a, b) => a - b);
  const key = v.join(",");
  if (v.length === 7) return t("stores.schedule.dailyAt", { times });
  if (key === "0,6") return t("stores.schedule.weekendAt", { times });
  // Monday first (Sunday = 7): a week is read that way.
  const ordered = v.map((d) => (d === 0 ? 7 : d)).sort((a, b) => a - b);
  // Three consecutive days or more: "from Monday to Saturday".
  if (ordered.length >= 3 && ordered.every((d, i) => i === 0 || d === ordered[i - 1] + 1)) {
    return t("stores.schedule.dayRangeAt", { from: dayName(ordered[0]), to: dayName(ordered[ordered.length - 1]), times });
  }
  return t("stores.schedule.weekdaysAt", { days: joinList(ordered.map(dayName)), times });
}

/** The schedule as a sentence, in the language in force. Fallback: the expression itself. */
export function describeSchedule(schedule: string): string {
  if (schedule === "@reboot") return t("stores.schedule.atBoot");
  let p: Parsed | null;
  try {
    p = parse(schedule);
  } catch {
    return t("stores.schedule.expression", { schedule });
  }
  if (!p) return t("stores.schedule.expression", { schedule });
  const expr = (SHORTCUT_EXPANSION[schedule] ?? schedule).split(/\s+/);
  const allDays = p.dom.any && p.month.any && p.dow.any;

  // Intervals: */n minutes, */n hours, every hour.
  if (allDays && /^\*\/\d+$/.test(expr[0]) && expr[1] === "*") return tn("stores.schedule.everyMinutes", Number(expr[0].slice(2)));
  if (allDays && expr[0] === "*" && expr[1] === "*") return tn("stores.schedule.everyMinutes", 1);
  if (allDays && p.minute.values.size === 1 && expr[1] === "*") {
    const m = [...p.minute.values][0];
    return m === 0 ? t("stores.schedule.hourlyOnTheHour") : t("stores.schedule.hourlyAt", { minute: pad(m) });
  }
  if (allDays && p.minute.values.size === 1 && /^\*\/\d+$/.test(expr[1])) {
    const m = [...p.minute.values][0];
    const hours = Number(expr[1].slice(2));
    return m ? tn("stores.schedule.everyHoursAt", hours, { minute: pad(m) }) : tn("stores.schedule.everyHours", hours);
  }

  const at = timesOf(p);
  if (!at) return t("stores.schedule.expression", { schedule });

  if (allDays) return t("stores.schedule.dailyAt", { times: at });
  if (p.dom.any && p.month.any) return daysOfWeekAt(p.dow, at);
  if (p.dow.any && p.dom.values.size === 1) {
    const day = dayOfMonth([...p.dom.values][0]);
    if (p.month.any) return t("stores.schedule.monthlyAt", { day, times: at });
    if (p.month.values.size === 1) {
      return t("stores.schedule.yearlyAt", { day, month: monthName([...p.month.values][0]), times: at });
    }
  }
  return t("stores.schedule.expression", { schedule });
}
