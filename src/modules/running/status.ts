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
  /** The race has a goal time (else the ghost aims for the fitness the plan was built to reach). */
  hasTarget: boolean;
  /** Seconds at the race distance: positive when you're ahead of the ghost. */
  ahead: number;
  /** Your fitness today and the ghost's, as times at the race distance. */
  youNow: number;
  ghostNow: number;
  /** The ghost's finish: your goal time, or the plan's aim. */
  goal: number;
  /** Race day if you keep today's gap: the goal, less the time you're ahead. */
  atThisRate: number;
  you: GhostPoint[];
  ghost: GhostPoint[];
  from: string;
}

/**
 * The ghost's path in VDOT: from the plan's start (the fitness it was built on) to race day (the goal time's
 * VDOT, else what the plan was built to reach), straight. Null without a plan start or an aim.
 */
export function ghostPath(plan: Plan, f: Fitness, today: string) {
  const race = goalRace(plan, today);
  if (!race?.date) return null;
  const meters = raceDistance(race) * 1000;
  const b = plan.built;
  const start = b?.start && b.vdot ? { date: b.start, v: b.vdot } : f.start ? { date: f.start.date, v: f.start.vo2 } : null;
  const targetSecs = race.target ? targetTime(race.target, meters) : null;
  const endV = targetSecs ? vdot(meters, targetSecs) : (plan.vdotTargets?.find((t) => t.date === race.date)?.vdot ?? (b?.raceDate === race.date ? b?.vdotEnd : null) ?? null);
  if (!start || endV == null || start.date >= race.date) return null;
  const at = (d: string) => (d <= start.date ? start.v : d >= race.date! ? endV : start.v + (diffDays(start.date, d) / diffDays(start.date, race.date!)) * (endV - start.v));
  return { race, meters, start, endV, hasTarget: !!targetSecs, at };
}

export function ghostRun(plan: Plan, f: Fitness, today: string): Ghost | null {
  const path = ghostPath(plan, f, today);
  const youV = f.current;
  if (!path || youV == null) return null;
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
  const you: GhostPoint[] = f.weekly.filter((w) => w.week >= from && w.week < today && w.smooth != null).map((w) => ({ date: w.week, t: T(w.smooth!) }));
  you.push({ date: today, t: youNow });
  return { race, meters, hasTarget: path.hasTarget, ahead, youNow, ghostNow, goal, atThisRate: goal - ahead, you, ghost, from };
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
  label: string;
  tone: Tone;
  why: string[];
}

export function freshGauge(flags: string[], load: Fitness["load"] | null, readiness: { score: number; level: string } | null): FreshGauge {
  const why = [...flags];
  if (load?.ratio != null) why.push(`Training load this week is ${Math.round(load.ratio * 100)}% of your 4-week average.`);
  if (readiness) why.push(`Readiness ${readiness.score}${readiness.level ? ` (${readiness.level})` : ""}.`);
  if (flags.length >= 2) return { label: "Tired", tone: "warn", why };
  if (load?.status === "very-high") return { label: "Overloaded", tone: "warn", why };
  if (flags.length === 1 || load?.status === "high") return { label: "Loaded", tone: "ok", why };
  if (readiness) return readiness.score >= 70 ? { label: "Fresh", tone: "good", why } : readiness.score >= 45 ? { label: "OK", tone: "ok", why } : { label: "Low", tone: "warn", why };
  if (load?.status === "low") return { label: "Fresh", tone: "good", why };
  return { label: "Good", tone: "good", why };
}

/**
 * Fitness (VDOT, display scale) now, its change over four weeks, and how far along the path to your goal
 * fitness you are (0 at the plan's start, 1 at the goal; null without a goal above where you started).
 */
export function fitnessGauge(f: Fitness, today: string, path?: { start: { v: number }; endV: number } | null): { value: number; change: number | null; toGoal: number | null } | null {
  if (f.current == null) return null;
  const then = [...f.weekly].reverse().find((w) => w.week <= addDays(today, -28) && w.smooth != null)?.smooth ?? null;
  const toGoal = path && path.endV > path.start.v + 0.1 ? Math.max(0, Math.min(1, (f.current - path.start.v) / (path.endV - path.start.v))) : null;
  // The race scale, as Progress shows it.
  return { value: f.current, change: then != null ? f.current - then : null, toGoal };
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
