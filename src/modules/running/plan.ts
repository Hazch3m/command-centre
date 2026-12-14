import { backend } from "@backend";
import { addDays, diffDays, parseKey, todayKey } from "../../core/time";
import defaultPlan from "./default-plan.json";
import type { PlanAdjust } from "./planAdjust";
import type { BuildOptions } from "./planBuilder";
import type { HrZones, RunPrefs } from "./targets";

export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export const WEEK_KEYS: DayKey[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export interface PlanWeek {
  week: string;
  start: string;
  end: string;
  phase: string;
  km: string;
  kmMin: number | null;
  kmMax: number | null;
  /** Named sessions by day; days without one follow the weekly structure. */
  sessions: Partial<Record<DayKey, string>>;
  notes: string;
  /** Projected VDOT the week's paces are set from (plans built in the app). */
  vdot?: number;
  /** Paces are provisional: set from the projected VDOT, confirmed by your next race's result (or a Monday re-plan). */
  provisional?: boolean;
  /** A finished week, put back exactly as it was planned (plan history): nothing recomputes it. */
  frozen?: boolean;
}
export interface PlanRace {
  date: string | null;
  approx: boolean;
  when: string;
  name: string;
  target: string;
  role: string;
  /** A = goal race, B = a race to run well, C = training / time trial. Unset: worked out from the role. */
  priority?: "A" | "B" | "C";
  /** How the plan eases off for it. Unset: as the plan already has it. */
  taper?: "full" | "mini" | "none";
  /** Distance in km, when the name doesn't say. */
  km?: number;
  /** Race pace to plan with (s/km), confirmed in the Monday re-plan: the goal clipped to your prediction. */
  planPace?: number;
  /** For a race with an approximate date (`approx`): days either side it could fall (default 0: the nominal date only). The plan puts it
   * on its nominal date; the window only keeps focus weeks away from it. */
  window?: number;
  /** The course's climb and descent (m); slows the predicted time on a hilly course. */
  elevation?: { gain: number; loss: number; kind?: string };
}

export type RacePriority = NonNullable<PlanRace["priority"]>;
/** A race as the plan shows it: "Summer 10k (approximate date) · 34:00". */
export function raceLabel(r: PlanRace, withTarget = true): string {
  return `${r.name}${r.approx ? " (approximate date)" : ""}${withTarget && r.target ? ` · ${r.target}` : ""}`;
}
/** A race's priority: as set, else from its role ("Main goal", "Sub-2:50 attempt") and distance. */
export function priorityOf(r: PlanRace): RacePriority {
  if (r.priority) return r.priority;
  if (/time trial|check|parkrun/i.test(`${r.name} ${r.role}`)) return "C";
  if (/goal|attempt|main/i.test(r.role) && /marathon/i.test(r.name)) return "A";
  return "B";
}
export interface Benchmark {
  name: string;
  date: string | null;
  when: string;
  onTrack: string;
  behind: string;
}
export interface Plan {
  version: number;
  title: string;
  exported: string;
  source: string;
  phases: { name: string; start: string | null; end: string | null; summary?: string }[];
  blocks: { name: string; start: string | null; end: string | null; km: string; kmMin: number | null; kmMax: number | null; key: string; race: string }[];
  races: PlanRace[];
  weeks: PlanWeek[];
  paces: { zone: string; now: string; autumn: string; hr: string; use: string }[];
  structure: { day: string; phases12: string; phase3: string }[];
  strength: { A: string[]; B: string[] };
  rules: string[];
  benchmarks: Benchmark[];
  /** Set once the plan has been edited in the app; it's then the master copy. */
  editedInApp?: string;
  /** Changes while following it: easier/rest weeks, recovery mode, pace targets moved. Applied when loaded. */
  changes?: import("./planChanges").PlanChanges;
  /** Your settings on top of the plan (mileage, long runs, run days). Applied when loaded. */
  adjust?: PlanAdjust | null;
  /** The weeks as written, before `adjust` (only on a loaded plan; never saved). */
  baseWeeks?: PlanWeek[];
  /** Set when the plan was built in the app (Plan settings → Build a plan): the choices it was built from. */
  built?: BuildOptions & { start: string; peak: number; longest: number; vdot: number; vdotEnd?: number; /** The fitness the goal needs (speed scale, spec v1.4 §5) and the endurance gap expected on race day. */ vdotGoal?: number; gapRace?: number; history?: import("./planBuilder").History };
  /** Projected VDOT at each race in the plan (and the goal race), from the plan's fitness curve. */
  vdotTargets?: { date: string; name: string; approx?: boolean; vdot: number }[];
  /** The plan before the last one was built, so it can be brought back. */
  previous?: Plan;
  /** Your target settings (pace or heart rate, easy-run targets), attached when the plan loads; never saved in the plan. */
  prefs?: RunPrefs;
  /** Heart-rate zones by pace name, worked out when the plan loads. */
  hrZones?: HrZones;
  /** Past races to show on the progression page (Strava activity ids). */
  history?: { races: { id: string; name: string; km: number }[]; marathons: { name: string; date: string }[] };
}

export const PLAN_FILE = "training-plan.json";
export const BUNDLED_PLAN = defaultPlan as unknown as Plan;

/**
 * Reads training-plan.json from the data folder. On first run the plan that
 * ships with the app is written there, so it can be replaced by a fresh export.
 */
export async function loadPlan(): Promise<{ plan: Plan; error: string | null }> {
  const r0 = await loadPlanFile();
  // Your target settings and heart-rate zones ride along with the plan, so every view uses them.
  const { loadRunPrefs, hrZones } = await import("./targets");
  const { loadFitnessConfig } = await import("./fitness");
  const [prefs, cfg] = await Promise.all([loadRunPrefs().catch(() => undefined), loadFitnessConfig().catch(() => null)]);
  const r = { ...r0, plan: { ...r0.plan, prefs, hrZones: cfg ? hrZones(r0.plan.paces, cfg.hrMax, cfg.hrRest) : undefined } };
  // Finished weeks come back exactly as they were planned, whatever has changed since (plan history, spec v1.6).
  const { loadHistory, overlayFrozen } = await import("./planHistory");
  const frozen = async (x: { plan: Plan; error: string | null }): Promise<{ plan: Plan; error: string | null }> => ({ ...x, plan: overlayFrozen(x.plan, await loadHistory()) });
  if (!r.plan.adjust && !r.plan.races.some((x) => x.taper) && !r.plan.changes) return frozen(r);
  // Imported here, not at the top: planAdjust uses the forecast, which uses this file.
  const { applyAdjust, applyRaceTapers } = await import("./planAdjust");
  const { applyChanges } = await import("./planChanges");
  try {
    return frozen({ ...r, plan: applyChanges(applyRaceTapers(applyAdjust(r.plan))) });
  } catch (e) {
    return frozen({ ...r, error: `Your plan settings couldn't be applied (${(e as Error).message}); showing the plan as written.` });
  }
}

/** The plan as written in training-plan.json, without your settings applied. */
export async function loadPlanFile(): Promise<{ plan: Plan; error: string | null }> {
  const text = await backend.readDataFile(PLAN_FILE);
  if (text == null) {
    await backend.writeDataFile(PLAN_FILE, JSON.stringify(BUNDLED_PLAN, null, 2));
    return { plan: BUNDLED_PLAN, error: null };
  }
  try {
    const plan = JSON.parse(text) as Plan;
    if (!Array.isArray(plan.weeks) || !Array.isArray(plan.races)) throw new Error("missing weeks or races");
    // An app update carrying a newer export of the plan replaces the older copy.
    // (Not once you've edited the plan in the app: then your version is the master copy.)
    if (!plan.editedInApp && (BUNDLED_PLAN.exported ?? "") > (plan.exported ?? "")) {
      await backend.writeDataFile(PLAN_FILE, JSON.stringify(BUNDLED_PLAN, null, 2));
      return { plan: BUNDLED_PLAN, error: null };
    }
    return { plan: { ...plan, history: plan.history ?? BUNDLED_PLAN.history }, error: null };
  } catch (e) {
    // A half-edited file shouldn't blank the card: keep showing the bundled plan.
    return { plan: BUNDLED_PLAN, error: `training-plan.json couldn't be read (${(e as Error).message}); showing the built-in plan.` };
  }
}

export function weekFor(plan: Plan, day: string): PlanWeek | null {
  return plan.weeks.find((w) => w.start <= day && day <= w.end) ?? null;
}

export function blockFor(plan: Plan, day: string) {
  return plan.blocks.find((b) => b.start && b.end && b.start <= day && day <= b.end) ?? null;
}

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** What the plan says for a given day: the week's named session, else the weekly structure. */
export function sessionFor(plan: Plan, day: string): { text: string; key: boolean } | null {
  const w = weekFor(plan, day);
  const dow = parseKey(day).getDay();
  const key = DAY_KEYS[dow];
  if (w) {
    const named = w.sessions[key as keyof PlanWeek["sessions"]];
    if (named) return { text: named, key: true };
    // In phase 3 the mid-week quality moves to Wednesday, so Thursday is easy, and vice versa.
    const phase3 = /phase 3/i.test(w.phase);
    const row = plan.structure.find((s) => s.day.toLowerCase().startsWith(DAY_NAMES[dow].toLowerCase()));
    if (row) return { text: phase3 ? row.phase3 : row.phases12, key: false };
  }
  return null;
}

export interface RaceCountdown extends PlanRace {
  days: number;
}

export function upcomingRaces(plan: Plan, today: string): RaceCountdown[] {
  return plan.races
    .filter((r) => r.date && r.date >= today)
    .map((r) => ({ ...r, days: diffDays(today, r.date!) }))
    .sort((a, b) => a.days - b.days);
}

/**
 * Your progress through the current training block, kept whenever the plan changes: how many weeks of it
 * you've already had before `start` — the run of numbered weeks that ends the week before `start`, back to
 * its week 1. (Labels count down by one going back; "1" then "1" also counts, from plans rebuilt before
 * numbering carried on.) A rebuilt or imported plan carries on from the next number: week 3 after weeks 1 and 2.
 */
export function weeksAlreadyDone(weeks: PlanWeek[], start: string): number {
  const ws = weeks.filter((w) => w.start < start).sort((a, b) => a.start.localeCompare(b.start));
  let n = 0;
  let next = start;
  let nextLabel: number | null = null;
  let doubled = false;
  for (let i = ws.length - 1; i >= 0; i--) {
    const w = ws[i];
    const label = /^\s*\d+\s*$/.test(w.week) ? Number(w.week) : NaN;
    if (!Number.isFinite(label) || addDays(w.start, 7) !== next) break;
    if (nextLabel !== null) {
      if (label === nextLabel - 1) {
        /* counting down */
      } else if (label === 1 && nextLabel === 1 && !doubled) doubled = true;
      else break;
    }
    n++;
    next = w.start;
    nextLabel = label;
  }
  return n;
}

/** The first week a plan change may touch: past weeks and the week you're in stay as they are (it's next Monday, or today if it's Monday). */
export const firstChangeableMonday = (today: string) => (mondayOf(today) < today ? addDays(mondayOf(today), 7) : mondayOf(today));

/** Monday of the week containing `day`. */
export function mondayOf(day: string): string {
  const dow = parseKey(day).getDay();
  return addDays(day, -((dow + 6) % 7));
}

export function planWeekNumber(plan: Plan, day: string): { label: string; index: number; total: number } | null {
  const i = plan.weeks.findIndex((w) => w.start <= day && day <= w.end);
  if (i < 0) return null;
  return { label: plan.weeks[i].week, index: i, total: plan.weeks.length };
}

/** "55", "70–80", "about 35 + race" → [min, max]. */
export function kmRange(text: string): [number | null, number | null] {
  const m = /(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?/.exec(text);
  if (!m) return [null, null];
  return [+m[1], m[2] ? +m[2] : +m[1]];
}

/** Saves a plan edited in the app; from then on it's the master copy. */
export async function savePlan(plan: Plan) {
  const today = new Date().toISOString().slice(0, 10);
  const weeks = (plan.baseWeeks ?? plan.weeks).map((w) => {
    const [lo, hi] = kmRange(w.km);
    return { ...w, kmMin: lo, kmMax: hi, end: addDays(w.start, 6) };
  });
  const { baseWeeks: _b, prefs: _p, hrZones: _h, ...rest } = plan;
  const out: Plan = { ...rest, weeks, editedInApp: new Date().toISOString(), exported: plan.exported > today ? plan.exported : today };
  await backend.writeDataFile(PLAN_FILE, JSON.stringify(out, null, 2));
  window.dispatchEvent(new Event("cc:plan-changed"));
}

/** Saves the race list (dates, priorities, tapers); the plan's weeks stay as written. */
export async function savePlanRaces(races: PlanRace[]) {
  const { plan } = await loadPlanFile();
  const sorted = [...races].sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9"));
  await backend.writeDataFile(PLAN_FILE, JSON.stringify({ ...plan, races: sorted, editedInApp: new Date().toISOString() }, null, 2));
  window.dispatchEvent(new Event("cc:plan-changed"));
}

/** Brings back the plan from before the last "Build a plan". */
export async function restorePreviousPlan() {
  const { plan } = await loadPlanFile();
  if (!plan.previous) return;
  // Going back keeps what you've done since: past weeks and this week stay as they are now.
  const cut = firstChangeableMonday(todayKey());
  const prev = plan.previous;
  const weeks = [...plan.weeks.filter((w) => w.start < cut), ...prev.weeks.filter((w) => w.start >= cut)];
  await backend.writeDataFile(PLAN_FILE, JSON.stringify({ ...prev, weeks, editedInApp: new Date().toISOString() }, null, 2));
  window.dispatchEvent(new Event("cc:plan-changed"));
}

/** Throws away in-app edits and goes back to the plan from your doc (as shipped with the app). */
export async function resetPlan() {
  await backend.writeDataFile(PLAN_FILE, JSON.stringify(BUNDLED_PLAN, null, 2));
  window.dispatchEvent(new Event("cc:plan-changed"));
}

/** Saves your plan settings (null = back to the plan as written). Keeps the plan itself as it is. */
/** Saves your changes (easier/rest weeks, recovery mode, pace targets); null fields are removed. */
export async function savePlanChanges(patch: Partial<import("./planChanges").PlanChanges>) {
  const { plan } = await loadPlanFile();
  const changes = { ...(plan.changes ?? {}), ...patch };
  for (const k of Object.keys(changes) as (keyof typeof changes)[]) if (changes[k] == null) delete changes[k];
  if (changes.weeks) for (const [w, v] of Object.entries(changes.weeks)) if (!v) delete changes.weeks[w];
  await backend.writeDataFile(PLAN_FILE, JSON.stringify({ ...plan, changes }, null, 2));
  window.dispatchEvent(new Event("cc:plan-changed"));
}

export async function savePlanAdjust(adjust: PlanAdjust | null) {
  const { plan } = await loadPlanFile();
  const out: Plan = { ...plan, adjust };
  await backend.writeDataFile(PLAN_FILE, JSON.stringify(out, null, 2));
  window.dispatchEvent(new Event("cc:plan-changed"));
}
