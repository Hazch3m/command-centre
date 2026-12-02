import { addDays } from "../../core/time";
import { mondayOf } from "./plan";
import type { Run } from "./strava";
import { trimp, type Vo2Config } from "./vo2";

/*
 * Relative effort, like Strava's: one number per run for how hard it was on your heart (training impulse from
 * time and average heart rate, about one point per easy minute; a hard hour is 100 or more), and the week's
 * total against a range from the three weeks before. Without heart rate a run counts as easy running.
 */

export function runEffort(r: Run, cfg: Vo2Config): number {
  return Math.round(trimp(r.moving_time, r.avg_hr, cfg));
}

export interface EffortWeek {
  monday: string;
  effort: number;
  runs: number;
}

/** Weekly totals, Monday to Sunday, for `weeks` weeks up to and including this one. */
export function effortWeeks(runs: Run[], cfg: Vo2Config, today: string, weeks = 12): EffortWeek[] {
  const first = addDays(mondayOf(today), -7 * (weeks - 1));
  const out = new Map<string, EffortWeek>();
  for (let i = 0; i < weeks; i++) {
    const m = addDays(first, 7 * i);
    out.set(m, { monday: m, effort: 0, runs: 0 });
  }
  for (const r of runs) {
    if (r.date < first || r.date > today) continue;
    const w = out.get(mondayOf(r.date));
    if (!w) continue;
    w.effort += runEffort(r, cfg);
    w.runs++;
  }
  return [...out.values()];
}

/**
 * The usual range for a week: from the three weeks before it (their average, ±20%, and never narrower than
 * ±15 points). Below it is a recovery week; above it, a big one.
 */
export function usualRange(weeks: EffortWeek[], i: number): { lo: number; hi: number; avg: number } | null {
  const prev = weeks.slice(Math.max(0, i - 3), i).filter((w) => w.runs);
  if (prev.length < 2) return null;
  const avg = prev.reduce((a, w) => a + w.effort, 0) / prev.length;
  const half = Math.max(15, avg * 0.2);
  return { lo: Math.max(0, Math.round(avg - half)), hi: Math.round(avg + half), avg: Math.round(avg) };
}

export type EffortCall = "below" | "within" | "above";
export function callWeek(effort: number, range: { lo: number; hi: number } | null): EffortCall | null {
  if (!range) return null;
  return effort < range.lo ? "below" : effort > range.hi ? "above" : "within";
}

/**
 * How a run compares with your usual for that kind of run: the median effort of the same kind (by the type
 * function you pass) over the last 60 days before it. Null with fewer than three to compare.
 */
export function effortVsUsual(run: Run, runs: Run[], cfg: Vo2Config, kindOf: (r: Run) => string): { effort: number; usual: number; ratio: number; n: number } | null {
  const k = kindOf(run);
  const from = addDays(run.date, -60);
  const same = runs.filter((r) => r.id !== run.id && r.date >= from && r.date <= run.date && kindOf(r) === k).map((r) => runEffort(r, cfg));
  if (same.length < 3) return null;
  same.sort((a, b) => a - b);
  const usual = same[Math.floor(same.length / 2)];
  const effort = runEffort(run, cfg);
  return { effort, usual, ratio: usual ? effort / usual : 1, n: same.length };
}
