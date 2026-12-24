import { plannedType, runType } from "./autoMatch";
import { addDays } from "../../core/time";
import type { Run, RunDetail } from "./strava";

/** A day as it's fixed: what's planned and what was run. */
export interface FixDay {
  date: string;
  text: string;
  kind: string;
  race: boolean;
  runs: Run[];
}

export interface Fix {
  /** The day whose plan doesn't match what happened. */
  from: string;
  /** What that day was: "easy" (the run as it was), "rest" (nothing run), or another day's date (you ran that one). */
  as: string;
  /** Where the planned session goes; null drops it. */
  to: string | null;
}

export const isRestDay = (d: Pick<FixDay, "text" | "kind">) => d.kind === "rest" || d.kind === "optional" || !d.text.trim() || /^rest\b/i.test(d.text);

/** The day's plan becomes what happened, and its session moves to the day you pick (replacing what was there). */
export function fixDay(days: FixDay[], f: Fix): Map<string, string> {
  const out = new Map<string, string>();
  const src = days.find((d) => d.date === f.from);
  if (!src) return out;
  const other = days.find((d) => d.date === f.as);
  if (f.as === "rest") out.set(src.date, "Rest");
  else if (other) {
    out.set(src.date, other.text);
    out.set(other.date, "Rest");
  } else out.set(src.date, `${Math.max(1, Math.round(src.runs.reduce((a, r) => a + r.distance, 0) / 1000))} km easy`);
  if (f.to && f.to !== f.from) out.set(f.to, src.text);
  return out;
}

/** Days of the same week whose session this run could have been: not run, not a race, not rest. */
export const couldBe = (week: FixDay[], from: string) => week.filter((d) => d.date !== from && !d.runs.length && !d.race && !isRestDay(d));

/** Which of them it most likely was: an easy one of about the same length (within 15%), the nearest first. */
export function likely(week: FixDay[], from: string): string {
  const src = week.find((d) => d.date === from);
  const km = (src?.runs ?? []).reduce((a, r) => a + r.distance, 0) / 1000;
  const gap = (d: FixDay) => Math.abs(Date.parse(d.date) - Date.parse(from));
  const hit = couldBe(week, from)
    .filter((d) => d.date < from && plannedType(d.text, d.kind) === "easy")
    .filter((d) => Math.abs(+(/^(\d+(?:\.\d+)?)\s*km/.exec(d.text)?.[1] ?? 0) - km) <= km * 0.15)
    .sort((a, b) => gap(a) - gap(b))[0];
  return hit?.date ?? "easy";
}

/** A missed day's session you most likely ran on a later day of the week: that day, if one fits. */
export const likelyRanOn = (week: FixDay[], missed: string): string | null => week.find((d) => d.date > missed && d.runs.length > 0 && !d.race && likely(week, d.date) === missed)?.date ?? null;

/**
 * Planned a session, ran easy. Only said when the run's laps, its name or its pace (slower than `easy`, s/km: no
 * room for a session in it) make that clear.
 */
export function ranEasyInstead(d: FixDay, details: Map<string, Pick<RunDetail, "laps">>, easy?: number | null): boolean {
  const slow = (r: Run) => !!easy && r.distance > 0 && r.moving_time / (r.distance / 1000) > easy;
  if (!d.runs.length || d.race || !["threshold", "vo2", "mp"].includes(plannedType(d.text, d.kind))) return false;
  return d.runs.every((r) => (details.has(r.id) || slow(r) || /\beasy\b|recovery/i.test(r.name ?? "")) && runType(r, details.get(r.id)) === "easy");
}

/** The hard day beside `date` once the changes are made, if any. */
export function hardBeside(days: FixDay[], changes: Map<string, string>, date: string): FixDay | null {
  const hard = (d: FixDay) => ["threshold", "vo2", "mp", "long", "race"].includes(changes.has(d.date) ? plannedType(changes.get(d.date)) : plannedType(d.text, d.kind));
  const own = days.find((d) => d.date === date);
  if (!own || !hard(own)) return null;
  const easyRun = (d: FixDay) => d.runs.length > 0 && d.runs.every((r) => runType(r) === "easy");
  return days.find((d) => (d.date === addDays(date, 1) || d.date === addDays(date, -1)) && hard(d) && !easyRun(d)) ?? null;
}
