import { addDays, diffDays } from "../../core/time";
import type { Fitness } from "./fitness";
import { priorityOf, type Plan, type PlanRace } from "./plan";
import { consistency } from "./progression";
import { raceDistance } from "./readiness";
import type { Run } from "./strava";
import { predictTime } from "./vo2";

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
  /** Seconds at the race distance: positive when you're ahead of the ghost. */
  ahead: number;
  /** Your fitness today and the ghost's, as times at the race distance. */
  youNow: number;
  ghostNow: number;
  /** The goal time (the ghost's finish). */
  goal: number;
  /** Race day if you keep today's gap: the goal, less the time you're ahead. */
  atThisRate: number;
  you: GhostPoint[];
  ghost: GhostPoint[];
  from: string;
}

export function ghostRun(plan: Plan, f: Fitness, today: string): Ghost | null {
  const race = goalRace(plan, today);
  if (!race?.date) return null;
  const youV = f.current;
  const ghostV = f.project(today);
  const goalV = f.project(race.date);
  if (youV == null || ghostV == null || goalV == null) return null;
  const meters = raceDistance(race) * 1000;
  const T = (v: number) => predictTime(meters, v);
  const youNow = T(youV);
  const ghostNow = T(ghostV);
  const goal = T(goalV);
  const ahead = ghostNow - youNow;
  // Half a year back at most, so the path to race day has room.
  const from = f.start && f.start.date > addDays(today, -182) ? f.start.date : addDays(today, -182);
  const ghost: GhostPoint[] = [];
  for (let d = from; d < race.date; d = addDays(d, 7)) {
    const v = f.project(d);
    if (v != null) ghost.push({ date: d, t: T(v) });
  }
  ghost.push({ date: race.date, t: goal });
  const you: GhostPoint[] = f.weekly.filter((w) => w.week >= from && w.week < today && w.smooth != null).map((w) => ({ date: w.week, t: T(w.smooth!) }));
  you.push({ date: today, t: youNow });
  return { race, meters, ahead, youNow, ghostNow, goal, atThisRate: goal - ahead, you, ghost, from };
}

export interface TrainingGauge {
  /** Km done over km planned, last four full weeks (null with nothing planned). */
  share: number | null;
  done: number;
  planned: number;
  keysDone: number;
  keysPlanned: number;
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
export function fitnessGauge(f: Fitness, today: string, raceDate?: string | null): { value: number; change: number | null; toGoal: number | null } | null {
  if (f.current == null) return null;
  const then = [...f.weekly].reverse().find((w) => w.week <= addDays(today, -28) && w.smooth != null)?.smooth ?? null;
  const goal = raceDate ? f.project(raceDate) : null;
  const start = f.start?.vo2 ?? null;
  const toGoal = goal != null && start != null && goal > start + 0.1 ? Math.max(0, Math.min(1, (f.current - start) / (goal - start))) : null;
  return { value: f.current + f.shift, change: then != null ? f.current - then : null, toGoal };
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
