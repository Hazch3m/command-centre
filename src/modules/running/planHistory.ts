import { backend } from "@backend";
import { addDays } from "../../core/time";
import { plannedType, runType, type SessionType } from "./autoMatch";
import { forecastWeek } from "./forecast";
import { WEEK_KEYS, type Plan, type PlanWeek } from "./plan";
import type { Run, RunDetail } from "./strava";

/*
 * Plan history (spec v1.6 §0b). Changing the plan never resets or hides what you did:
 *  - every plan is a version (v1 standard, v2 MS method…); a new one archives the old, it never overwrites it;
 *  - a finished week is frozen as it was planned (each day's session and km) with what you ran, and from then on
 *    nothing recomputes it: not new paces, not new fitness, not a new method;
 *  - a finished block is summarised once and kept.
 * Adherence is always scored against the plan that was active that week.
 */

export const HISTORY_FILE = "plan-history.json";
export const archiveFile = (n: number) => `plan-archive-v${n}.json`;

export type Method = "standard" | "ms";
export const METHOD_LABEL: Record<Method, string> = { standard: "standard", ms: "MS method" };

export interface PlanVersion {
  n: number;
  method: Method;
  title: string;
  /** First and last day it was the active plan (end null: it still is). */
  start: string;
  end: string | null;
  /** What tells this plan apart from the next build: its first Monday and method. */
  key: string;
  /** The archived plan file, once it's no longer active. */
  archive?: string;
}

export type KeyStatus = "done" | "short" | "missed";
export interface FrozenDay {
  date: string;
  text: string;
  kind: string;
  km: number | null;
  doneKm: number;
}
export interface FrozenKey {
  date: string;
  type: SessionType;
  plannedKm: number | null;
  status: KeyStatus;
  /** Run on another day of the week (moved). */
  ranOn?: string;
}
export interface FrozenWeek {
  start: string;
  version: number;
  phase: string;
  plannedKm: number;
  doneKm: number;
  runs: number;
  days: FrozenDay[];
  keys: FrozenKey[];
  frozenAt: string;
}

export interface BlockSummary {
  name: string;
  start: string;
  end: string;
  version: number;
  weeks: number;
  km: number;
  plannedKm: number;
  keyPlanned: number;
  keyDone: number;
  keyShort: number;
  longPlanned: number;
  longDone: number;
  fitnessStart: number | null;
  fitnessEnd: number | null;
  hrv: number | null;
  rhr: number | null;
  sleepH: number | null;
  text: string;
}

export interface PlanHistory {
  versions: PlanVersion[];
  weeks: Record<string, FrozenWeek>;
  blocks: BlockSummary[];
}

export const EMPTY_HISTORY: PlanHistory = { versions: [], weeks: {}, blocks: [] };

export async function loadHistory(): Promise<PlanHistory> {
  try {
    const raw = await backend.readDataFile(HISTORY_FILE);
    if (!raw) return { ...EMPTY_HISTORY, weeks: {} };
    const h = JSON.parse(raw) as Partial<PlanHistory>;
    return { versions: h.versions ?? [], weeks: h.weeks ?? {}, blocks: h.blocks ?? [] };
  } catch {
    return { ...EMPTY_HISTORY, weeks: {} };
  }
}

export async function saveHistory(h: PlanHistory) {
  await backend.writeDataFile(HISTORY_FILE, JSON.stringify(h));
}

// ---- Versions -------------------------------------------------------------------------------

export const methodOf = (plan: Plan): Method => (plan.built as { method?: Method } | undefined)?.method ?? "standard";
const firstMonday = (plan: Plan) => plan.weeks[0]?.start ?? plan.built?.start ?? "";
export const versionKey = (plan: Plan) => `${plan.built?.start ?? firstMonday(plan)}|${methodOf(plan)}`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthYear = (d: string) => `${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
/** "v1 standard (Nov–Dec 2026)", "v2 MS method (from Jan 2027)". */
export function versionLabel(v: PlanVersion): string {
  const name = `v${v.n} ${METHOD_LABEL[v.method]}`;
  if (!v.end) return `${name} (from ${monthYear(v.start)})`;
  const a = monthYear(v.start);
  const b = monthYear(v.end);
  if (a === b) return `${name} (${a})`;
  return v.start.slice(0, 4) === v.end.slice(0, 4) ? `${name} (${a.slice(0, 3)}–${b})` : `${name} (${a}–${b})`;
}

export const versionOn = (h: PlanHistory, date: string): PlanVersion | null =>
  h.versions.find((v) => v.start <= date && (v.end == null || date <= v.end)) ?? (h.versions.length && date < h.versions[0].start ? null : h.versions[h.versions.length - 1] ?? null);

/**
 * Keeps the version list in step with the plan. The first time, the plan you have becomes v1. A plan built anew
 * (a new first Monday or method) closes the version before it on the day before its first new week, and starts the
 * next. Returns the versions and, when one closed, its number (so its plan can be archived).
 */
export function syncVersions(h: PlanHistory, plan: Plan, changeFrom: string): { versions: PlanVersion[]; closed: PlanVersion | null } {
  const key = versionKey(plan);
  const vs = h.versions.map((v) => ({ ...v }));
  const cur = vs[vs.length - 1];
  if (!cur) {
    const start = firstMonday(plan);
    if (!start) return { versions: vs, closed: null };
    return { versions: [{ n: 1, method: methodOf(plan), title: plan.title, start, end: null, key }], closed: null };
  }
  if (cur.key === key) {
    if (cur.title !== plan.title) cur.title = plan.title;
    return { versions: vs, closed: null };
  }
  // The new plan starts on its own first Monday when that's later (a method switch from 4 Jan), else from the first
  // week that could change.
  const own = plan.built?.start;
  const from = own && own > changeFrom ? own : changeFrom;
  const start = from > cur.start ? from : addDays(cur.start, 7);
  cur.end = addDays(start, -1);
  cur.archive = archiveFile(cur.n);
  vs.push({ n: cur.n + 1, method: methodOf(plan), title: plan.title, start, end: null, key });
  return { versions: vs, closed: cur };
}

// ---- Freezing finished weeks ----------------------------------------------------------------

/** A week is frozen once it's over and the Monday after has passed, so a slip can still be tidied on the Monday. */
export const freezable = (weekStart: string, today: string) => addDays(weekStart, 7) < today;

const KEY_TYPES: SessionType[] = ["threshold", "vo2", "mp", "long", "race"];
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Which key sessions of a week were done, cut short or missed; a session run on another day still counts. */
export function judgeKeys(days: { date: string; text: string; kind: string; km: number | null; runs: Run[] }[], details?: Map<string, Pick<RunDetail, "laps">>): FrozenKey[] {
  const longKm = Math.max(0, ...days.filter((d) => plannedType(d.text, d.kind) === "long").map((d) => d.km ?? 0));
  const used = new Set<string>();
  const out: FrozenKey[] = [];
  const keys = days.filter((d) => KEY_TYPES.includes(plannedType(d.text, d.kind)));
  const km = (rs: Run[]) => rs.reduce((a, r) => a + r.distance / 1000, 0);
  const statusOf = (ran: number, planned: number | null): KeyStatus => {
    if (planned == null || planned <= 0) return ran >= 3 ? "done" : "missed";
    return ran >= planned * 0.8 ? "done" : ran >= planned * 0.3 ? "short" : "missed";
  };
  for (const d of keys) {
    const ran = km(d.runs);
    if (ran > 0) {
      used.add(d.date);
      out.push({ date: d.date, type: plannedType(d.text, d.kind), plannedKm: d.km, status: statusOf(ran, d.km) });
    } else out.push({ date: d.date, type: plannedType(d.text, d.kind), plannedKm: d.km, status: "missed" });
  }
  // Moved sessions: a missed key day, and a run of that kind on a day planned easy or rest.
  for (const k of out.filter((x) => x.status === "missed")) {
    const alt = days.find(
      (d) => !used.has(d.date) && d.runs.length && !KEY_TYPES.includes(plannedType(d.text, d.kind)) && d.runs.some((r) => runType(r, details?.get(r.id), longKm) === k.type),
    );
    if (!alt) continue;
    used.add(alt.date);
    k.status = statusOf(km(alt.runs), k.plannedKm);
    k.ranOn = alt.date;
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** The week as planned (the plan in force, with your edits) and as run, for freezing. */
export function snapshotWeek(plan: Plan, monday: string, runs: Run[], overrides: Map<string, string> | undefined, version: number, now: string, details?: Map<string, Pick<RunDetail, "laps">>): FrozenWeek | null {
  const fw = forecastWeek(plan, monday, runs, overrides);
  if (!fw.week) return null;
  const days = fw.days.map((d) => ({ date: d.date, text: d.text || "Rest", kind: d.kind, km: d.km, doneKm: r1(d.actualKm) }));
  const keys = judgeKeys(fw.days.map((d) => ({ date: d.date, text: d.text, kind: d.kind, km: d.km, runs: d.runs })), details);
  const weekRuns = fw.days.flatMap((d) => d.runs);
  return {
    start: monday,
    version,
    phase: fw.week.phase,
    plannedKm: Math.round(fw.plannedKm ?? days.reduce((a, d) => a + (d.km ?? 0), 0)),
    doneKm: r1(fw.actualKm),
    runs: weekRuns.length,
    days,
    keys,
    frozenAt: now,
  };
}

/**
 * Freezes every finished plan week not frozen yet. A frozen week is never touched again (spec: "the plan's history
 * is fixed once a week has finished"), so new paces, fitness or method can't rewrite the past.
 */
export function freezeWeeks(h: PlanHistory, plan: Plan, runs: Run[], overrides: Map<string, string> | undefined, today: string, now = new Date().toISOString(), details?: Map<string, Pick<RunDetail, "laps">>): { history: PlanHistory; added: string[] } {
  const weeks = { ...h.weeks };
  const added: string[] = [];
  for (const w of plan.weeks) {
    if (weeks[w.start] || !freezable(w.start, today)) continue;
    const v = versionOn(h, w.start)?.n ?? 1;
    const s = snapshotWeek(plan, w.start, runs, overrides, v, now, details);
    if (!s) continue;
    weeks[w.start] = s;
    added.push(w.start);
  }
  return { history: { ...h, weeks }, added };
}

/** The plan with every frozen week put back exactly as it was planned. */
export function overlayFrozen(plan: Plan, h: PlanHistory): Plan {
  if (!Object.keys(h.weeks).length) return plan;
  const weeks = plan.weeks.map((w): PlanWeek => {
    const f = h.weeks[w.start];
    if (!f) return w;
    const sessions: PlanWeek["sessions"] = {};
    f.days.forEach((d, i) => (sessions[WEEK_KEYS[i]] = d.text));
    return { ...w, sessions, phase: f.phase, km: String(f.plannedKm), kmMin: f.plannedKm, kmMax: f.plannedKm, frozen: true };
  });
  return { ...plan, weeks };
}

// ---- Blocks -----------------------------------------------------------------------------------

export interface RecoveryDay {
  date: string;
  hrv: number | null;
  rhr: number | null;
  sleep_secs: number | null;
}

const avg = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => x != null && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

const dayMonth = (d: string) => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]}`;

/** Consecutive frozen weeks with the same phase: the plan's blocks as they were run. */
export function blockRuns(h: PlanHistory): { name: string; weeks: FrozenWeek[] }[] {
  const ws = Object.values(h.weeks).sort((a, b) => a.start.localeCompare(b.start));
  const out: { name: string; weeks: FrozenWeek[] }[] = [];
  for (const w of ws) {
    const last = out[out.length - 1];
    const contiguous = last && addDays(last.weeks[last.weeks.length - 1].start, 7) === w.start;
    if (last && contiguous && last.name === w.phase && last.weeks[0].version === w.version) last.weeks.push(w);
    else out.push({ name: w.phase || "Plan", weeks: [w] });
  }
  return out;
}

export function summarizeBlock(name: string, weeks: FrozenWeek[], fitnessAt: (d: string) => number | null, recovery: RecoveryDay[]): BlockSummary {
  const start = weeks[0].start;
  const end = addDays(weeks[weeks.length - 1].start, 6);
  const keys = weeks.flatMap((w) => w.keys);
  const nonLong = keys.filter((k) => k.type !== "long");
  const longs = keys.filter((k) => k.type === "long");
  const rec = recovery.filter((r) => r.date >= start && r.date <= end);
  const s: BlockSummary = {
    name,
    start,
    end,
    version: weeks[0].version,
    weeks: weeks.length,
    km: Math.round(weeks.reduce((a, w) => a + w.doneKm, 0)),
    plannedKm: Math.round(weeks.reduce((a, w) => a + w.plannedKm, 0)),
    keyPlanned: nonLong.length,
    keyDone: nonLong.filter((k) => k.status === "done").length,
    keyShort: nonLong.filter((k) => k.status === "short").length,
    longPlanned: longs.length,
    longDone: longs.filter((k) => k.status === "done").length,
    fitnessStart: fitnessAt(start),
    fitnessEnd: fitnessAt(end),
    hrv: avg(rec.map((r) => r.hrv)),
    rhr: avg(rec.map((r) => r.rhr)),
    sleepH: avg(rec.map((r) => (r.sleep_secs != null ? r.sleep_secs / 3600 : null))),
    text: "",
  };
  s.hrv = s.hrv != null ? Math.round(s.hrv) : null;
  s.rhr = s.rhr != null ? Math.round(s.rhr) : null;
  s.sleepH = s.sleepH != null ? r1(s.sleepH) : null;
  s.text = blockText(s);
  return s;
}

export function blockText(s: BlockSummary): string {
  const missed = s.keyPlanned - s.keyDone - s.keyShort;
  const keys =
    s.keyPlanned === 0
      ? "no key sessions planned"
      : s.keyDone === s.keyPlanned
        ? "every key session done"
        : missed === 0 && s.keyShort > 0
          ? `every key session done except ${s.keyShort === 1 ? "one" : s.keyShort} cut short`
          : `${s.keyDone} of ${s.keyPlanned} key sessions done${s.keyShort ? `, ${s.keyShort} cut short` : ""}`;
  const fit = s.fitnessStart != null && s.fitnessEnd != null ? `, fitness ${s.fitnessStart.toFixed(1)} → ${s.fitnessEnd.toFixed(1)}` : "";
  const rec = s.hrv != null || s.rhr != null ? `; HRV ${s.hrv ?? "–"}, resting HR ${s.rhr ?? "–"}` : "";
  return `${s.name}, ${dayMonth(s.start)} – ${dayMonth(s.end)} ${s.end.slice(0, 4)}: ${s.km} km in ${s.weeks} week${s.weeks === 1 ? "" : "s"}, ${keys}${fit}${rec}.`;
}

/**
 * Summarises every block that has finished (all its weeks frozen, and the next week frozen or past) and isn't
 * stored yet. Stored summaries are kept as they are.
 */
export function storeBlocks(h: PlanHistory, fitnessAt: (d: string) => number | null, recovery: RecoveryDay[], phaseOn: (monday: string) => string | null): PlanHistory {
  const have = new Set(h.blocks.map((b) => `${b.start}|${b.name}`));
  const add: BlockSummary[] = [];
  const runs = blockRuns(h);
  runs.forEach((b, i) => {
    const lastStart = b.weeks[b.weeks.length - 1].start;
    // Over when a later block has started, or the plan's next week (not frozen yet) is in another phase.
    const next = phaseOn(addDays(lastStart, 7));
    const finished = i < runs.length - 1 || (next != null && next !== b.name);
    if (!finished) return;
    const k = `${b.weeks[0].start}|${b.name}`;
    if (have.has(k)) return;
    add.push(summarizeBlock(b.name, b.weeks, fitnessAt, recovery));
  });
  return add.length ? { ...h, blocks: [...h.blocks, ...add].sort((a, b) => a.start.localeCompare(b.start)) } : h;
}

/** The whole update the app does on opening: versions, frozen weeks, block summaries. Changed: something to save. */
export function updateHistory(
  h: PlanHistory,
  plan: Plan,
  runs: Run[],
  overrides: Map<string, string> | undefined,
  today: string,
  o: { changeFrom: string; fitnessAt: (d: string) => number | null; recovery: RecoveryDay[]; details?: Map<string, Pick<RunDetail, "laps">>; now?: string },
): { history: PlanHistory; changed: boolean; closed: PlanVersion | null } {
  const { versions, closed } = syncVersions(h, plan, o.changeFrom);
  let next: PlanHistory = { ...h, versions };
  const f = freezeWeeks(next, plan, runs, overrides, today, o.now, o.details);
  next = storeBlocks(f.history, o.fitnessAt, o.recovery, (m) => plan.weeks.find((w) => w.start === m)?.phase ?? null);
  const changed = JSON.stringify(next) !== JSON.stringify(h);
  return { history: next, changed, closed };
}
