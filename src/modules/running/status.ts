import { addDays, diffDays } from "../../core/time";
import type { Fitness } from "./fitness";
import { priorityOf, type Plan, type PlanRace } from "./plan";
import { consistency } from "./progression";
import { raceDistance } from "./readiness";
import type { Run } from "./strava";
import { predictTime, vdot } from "./vo2";
import { targetTime } from "./fitness";

/*
 * "How am I doing?" in three numbers and a race against a ghost.
 *
 *   The ghost   runs the path from where your fitness was when the plan started to your goal on race day
 *               (straight, in VDOT: the same path the fitness card draws). It has exactly your goal time at
 *               the finish. Where you are against it today, as time at your goal race's distance, is how far
 *               ahead or behind you are.
 *   Fitness     your VDOT and how it moved in four weeks.
 *   Training    the last four full weeks: km done against planned, and the key sessions done.
 *   Freshness   fatigue signs (resting heart rate, HRV, load), with Garmin's readiness when there is one.
 */

/** The race the plan is building to: the next A race with a goal time, else the race the plan was built for. */
export function goalRace(plan: Plan, today: string): PlanRace | null {
  const a = plan.races.filter((r) => r.date && r.date >= today && r.target && priorityOf(r) === "A").sort((x, y) => x.date!.localeCompare(y.date!));
  if (a.length) return a[0];
  const b = plan.built?.raceDate ? plan.races.find((r) => r.date === plan.built!.raceDate && r.date >= today) : null;
  return b ?? null;
}

export interface GhostPoint {
  date: string;
  /** Time at the race distance for the fitness on that date, in seconds. */
  t: number;
}
export interface Ghost {
  race: PlanRace;
  meters: number;
  /** The race has a goal time. */
  hasTarget: boolean;
  /** Seconds at the race distance: positive when you're ahead of the ghost. */
  ahead: number;
  /** Your fitness today and the ghost's, as times at the race distance. */
  youNow: number;
  ghostNow: number;
  /** The ghost's finish: the time the plan aims for. */
  goal: number;
  /** Your goal time for the race, when it has one. */
  goalTime: number | null;
  /** Race day if you keep today's gap: the goal, less the time you're ahead. */
  atThisRate: number;
  you: GhostPoint[];
  ghost: GhostPoint[];
  from: string;
}

/**
 * The ghost's path in VDOT: the fitness your plan expects each week, the VDOT its paces are set from
 * (rising from what it was built on to what it aims for by race day). Plans without those numbers: a straight
 * line from the plan's start to its aim. Null without a plan start or an aim.
 */
export function ghostPath(plan: Plan, f: Fitness, today: string) {
  const race = goalRace(plan, today);
  if (!race?.date) return null;
  const meters = raceDistance(race) * 1000;
  const b = plan.built;
  const weeks = plan.weeks.filter((w) => w.vdot != null && w.start).sort((x, y) => x.start.localeCompare(y.start));
  const targetSecs = race.target ? targetTime(race.target, meters) : null;
  const aim = (b?.raceDate === race.date ? b?.vdotEnd : null) ?? plan.vdotTargets?.find((t) => t.date === race.date)?.vdot ?? (weeks.length && weeks[weeks.length - 1].start <= race.date ? weeks[weeks.length - 1].vdot! : null) ?? (targetSecs ? vdot(meters, targetSecs) : null);
  const start = weeks.length ? { date: weeks[0].start, v: weeks[0].vdot! } : b?.start && b.vdot ? { date: b.start, v: b.vdot } : f.start ? { date: f.start.date, v: f.start.vo2 } : null;
  if (!start || aim == null || start.date >= race.date) return null;
  const line = (d: string) => (d <= start.date ? start.v : d >= race.date! ? aim : start.v + (diffDays(start.date, d) / diffDays(start.date, race.date!)) * (aim - start.v));
  // The plan's own week, where it has one; else the straight line.
  const at = (d: string) => {
    if (d >= race.date!) return aim;
    const w = weeks.find((x) => x.start <= d && (x.end ?? x.start) >= d) ?? null;
    return w ? w.vdot! : line(d);
  };
  return { race, meters, start, endV: aim, goalSecs: targetSecs, hasTarget: !!targetSecs, at };
}

export function ghostRun(plan: Plan, f: Fitness, today: string, current?: number | null): Ghost | null {
  const path = ghostPath(plan, f, today);
  // You, on the same scale the plan was built on: the fitness predictions use (form or your latest race).
  const youV = current ?? f.predictionBasis?.vdot ?? f.current;
  if (!path || youV == null) return null;
  const shift = f.current != null ? youV - f.current : 0;
  const { race, meters, at } = path;
  const T = (v: number) => predictTime(meters, v);
  const youNow = T(youV);
  const ghostNow = T(at(today));
  const goal = T(path.endV);
  const ahead = ghostNow - youNow;
  // From the plan's start (half a year back at most), so the path to race day has room.
  const from = path.start.date > addDays(today, -182) ? (path.start.date < today ? path.start.date : addDays(today, -28)) : addDays(today, -182);
  const ghost: GhostPoint[] = [];
  for (let d = from; d < race.date!; d = addDays(d, 7)) ghost.push({ date: d, t: T(at(d)) });
  ghost.push({ date: race.date!, t: goal });
  const you: GhostPoint[] = f.weekly.filter((w) => w.week >= from && w.week < today && w.smooth != null).map((w) => ({ date: w.week, t: T(w.smooth! + shift) }));
  you.push({ date: today, t: youNow });
  return { race, meters, hasTarget: path.hasTarget, goalTime: path.goalSecs, ahead, youNow, ghostNow, goal, atThisRate: goal - ahead, you, ghost, from };
}

export interface TrainingGauge {
  /** Km done over km planned, last four full weeks (null with nothing planned). */
  share: number | null;
  done: number;
  planned: number;
  keysDone: number;
  keysPlanned: number;
  /** Km a week, last four full weeks. */
  avgKm: number;
}

export function trainingGauge(plan: Plan, runs: Run[], today: string, overrides?: Map<string, string>): TrainingGauge {
  const ws = consistency(plan, runs, today, 5, overrides).filter((w) => diffDays(w.monday, today) >= 7);
  const withPlan = ws.filter((w) => w.planned);
  const done = withPlan.reduce((a, w) => a + w.done, 0);
  const planned = withPlan.reduce((a, w) => a + (w.planned ?? 0), 0);
  return {
    share: planned > 0 ? done / planned : null,
    done: Math.round(done),
    planned: Math.round(planned),
    keysDone: ws.reduce((a, w) => a + w.keysDone, 0),
    keysPlanned: ws.reduce((a, w) => a + w.keysPlanned, 0),
    avgKm: ws.length ? Math.round(ws.reduce((a, w) => a + w.done, 0) / ws.length) : 0,
  };
}

export type Tone = "good" | "ok" | "warn";
export interface FreshGauge {
  /** One word: Ready, Good, OK, Loaded, Watch it, Tired, Overloaded, Low. */
  label: string;
  /** Why, in a few words: the thing that decided it. */
  short: string;
  tone: Tone;
  why: string[];
}

/** A fatigue sign in three words. */
const shortFlag = (f: string) =>
  /Resting heart rate/.test(f) ? "resting HR up" : /HRV/.test(f) ? "HRV low" : /session reps/.test(f) ? "HR high in reps" : /Easy runs/.test(f) ? "easy runs harder" : "fatigue sign";

/**
 * Recovery: are you absorbing the training? Two or more fatigue signs (resting HR up, HRV low, HR high in
 * reps, easy runs less efficient) mean tired; a week much bigger than usual means loaded; otherwise Garmin's
 * readiness (or our own from sleep, HRV and resting HR), else "good" when nothing is off.
 */
export function freshGauge(flags: string[], load: Fitness["load"] | null, readiness: { score: number; level: string } | null): FreshGauge {
  const why = [...flags];
  const pct = load?.ratio != null ? Math.round(load.ratio * 100) : null;
  if (pct != null) why.push(`Training load this week is ${pct}% of your 4-week average.`);
  if (readiness) why.push(`Readiness ${readiness.score}${readiness.level ? ` (${readiness.level})` : ""}.`);
  if (flags.length >= 2) return { label: "Tired", short: `${flags.length} fatigue signs`, tone: "warn", why };
  if (load?.status === "very-high") return { label: "Overloaded", short: `week load ${pct}% of usual`, tone: "warn", why };
  if (flags.length === 1) return { label: "Watch it", short: shortFlag(flags[0]), tone: "ok", why };
  if (load?.status === "high") return { label: "Loaded", short: `week load ${pct}% of usual`, tone: "ok", why };
  if (readiness) return { label: readiness.score >= 70 ? "Ready" : readiness.score >= 45 ? "OK" : "Low", short: `readiness ${readiness.score}/100`, tone: readiness.score >= 70 ? "good" : readiness.score >= 45 ? "ok" : "warn", why };
  return { label: "Good", short: "HR, HRV normal", tone: "good", why };
}

/**
 * Fitness (VDOT, display scale) now, its change over four weeks, and how far along the path to your goal
 * fitness you are (0 at the plan's start, 1 at the goal; null without a goal above where you started).
 */
export function fitnessGauge(f: Fitness, today: string, path?: { start: { v: number }; endV: number } | null, current?: number | null): { value: number; change: number | null; toGoal: number | null } | null {
  if (f.current == null) return null;
  const then = [...f.weekly].reverse().find((w) => w.week <= addDays(today, -28) && w.smooth != null)?.smooth ?? null;
  // The VDOT your paces and predictions use (the plan's scale), moved by how your form moved.
  const v = current ?? f.predictionBasis?.vdot ?? f.current;
  const toGoal = path && path.endV > path.start.v + 0.1 ? Math.max(0, Math.min(1, (v - path.start.v) / (path.endV - path.start.v))) : null;
  return { value: v, change: then != null ? f.current - then : null, toGoal };
}

/** "1:40" / "12 s" / "1:02:10": how far, in words a runner reads. */
export function fmtGap(s: number): string {
  const a = Math.round(Math.abs(s));
  if (a < 60) return `${a} s`;
  const h = Math.floor(a / 3600);
  const m = Math.floor((a % 3600) / 60);
  const sec = a % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
