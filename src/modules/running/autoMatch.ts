import { repsOf } from "./currentFitness";
import type { Run, RunDetail } from "./strava";

/*
 * Matching runs to the plan's days. When you run another day's session (Wednesday's threshold on Thursday, say),
 * the app recognises it, from the workout's name on your watch, its laps or its length, and swaps the two days so
 * the plan matches what you did.
 */

export type SessionType = "threshold" | "vo2" | "mp" | "long" | "race" | "easy" | "rest";

/** What a planned day is, from its text. */
export function plannedType(text: string | null | undefined, kind?: string | null): SessionType {
  const t = text ?? "";
  if (!t.trim() || /^rest\b/i.test(t.trim())) return "rest";
  if (kind === "race" || /\brace\b|parkrun/i.test(t)) return "race";
  if (kind === "long" || /long run/i.test(t)) return "long";
  if (/threshold|tempo|cruise/i.test(t)) return "threshold";
  if (/vo2|5k pace|interval/i.test(t)) return "vo2";
  if (/\bMP\b|marathon pace|steady at/i.test(t)) return "mp";
  return "easy";
}

/**
 * What a run was. Its name first (a workout sent to the watch keeps its title: "Threshold 2×15 min @ 3:46"),
 * then its laps (15 minutes or more clearly faster than the rest: long reps a threshold, short ones VO2 max),
 * then its length (a long run: 20 km or more, or most of the week's planned long run).
 */
export function runType(run: Run, detail?: Pick<RunDetail, "laps"> | null, longKm = 0): SessionType {
  const n = run.name ?? "";
  if (/threshold|tempo|cruise/i.test(n)) return "threshold";
  if (/vo2|interval|5k pace/i.test(n)) return "vo2";
  if (/\bMP\b|marathon pace|MP run/i.test(n) && !/\blong\b/i.test(n)) return "mp";
  if (/\blong\b/i.test(n)) return "long";
  if (/\brace\b|parkrun|marathon\b/i.test(n) && !/marathon pace/i.test(n)) return "race";
  if (/\beasy\b|recovery/i.test(n)) return "easy";
  // 20 km or more is a long run, even with a fast finish (its last laps aren't intervals).
  if (run.distance >= 20000) return "long";
  const laps = detail?.laps ?? [];
  if (laps.length >= 4) {
    const reps = repsOf(laps);
    const work = reps.reduce((a, r) => a + r.s, 0);
    const repM = reps.reduce((a, r) => a + r.m, 0);
    const allM = laps.reduce((a, l) => a + l.distance, 0);
    const allS = laps.reduce((a, l) => a + l.moving_time, 0);
    const repPace = work / Math.max(0.001, repM / 1000);
    // Everything else (warm-up, recoveries, cool-down) at its own pace.
    const restPace = allM - repM > 500 ? (allS - work) / ((allM - repM) / 1000) : run.moving_time / (run.distance / 1000);
    if (reps.length && work >= 900 && repPace < restPace * 0.9) {
      const med = [...reps.map((r) => r.s)].sort((a, b) => a - b)[Math.floor(reps.length / 2)];
      return med >= 330 ? "threshold" : "vo2";
    }
  }
  const km = run.distance / 1000;
  if (km >= 20 || (longKm >= 16 && km >= longKm * 0.85)) return "long";
  return "easy";
}

export interface MatchDay {
  date: string;
  text: string | null;
  kind?: string | null;
  runs: Run[];
}

export interface Swap {
  /** The day you ran the other session on, and the day that session was planned for. */
  ran: string;
  planned: string;
  type: SessionType;
  /** The two days' texts after the swap. */
  ranText: string;
  plannedText: string;
}

const KEY: SessionType[] = ["threshold", "vo2", "mp", "long"];
const easyish = (t: SessionType) => t === "easy" || t === "rest";

/**
 * Swaps that make the week match what you ran: a day you ran a key session the plan put on another day of the
 * same week, where that other day is still to come, or was run as what this day had (or easy, if this day was
 * easy or rest). The nearest such day; each day in one swap at most.
 */
export function findSwaps(days: MatchDay[], details: Map<string, Pick<RunDetail, "laps">>, today: string): Swap[] {
  const longKm = Math.max(0, ...days.filter((d) => plannedType(d.text, d.kind) === "long").map((d) => +(/(\d+(?:\.\d+)?)\s*km/.exec(d.text ?? "")?.[1] ?? 0)));
  const typeOf = (d: MatchDay): SessionType | null => {
    if (!d.runs.length) return null;
    const ts = d.runs.map((r) => runType(r, details.get(r.id), longKm));
    return ts.find((t) => t !== "easy") ?? "easy";
  };
  const used = new Set<string>();
  const out: Swap[] = [];
  for (const d of days) {
    if (d.date > today || used.has(d.date)) continue;
    const did = typeOf(d);
    const plan = plannedType(d.text, d.kind);
    if (!did || !KEY.includes(did) || did === plan || plan === "race") continue;
    const cands = days
      .filter((e) => e.date !== d.date && !used.has(e.date) && plannedType(e.text, e.kind) === did)
      .filter((e) => {
        const eDid = typeOf(e);
        if (e.date > today) return !e.runs.length;
        // Already run: as what this day had, or easy when this day was easy.
        return eDid == null || eDid === plan || (easyish(plan) && eDid === "easy");
      })
      .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(d.date)) - Math.abs(Date.parse(b.date) - Date.parse(d.date)));
    const e = cands[0];
    if (!e) continue;
    used.add(d.date);
    used.add(e.date);
    out.push({ ran: d.date, planned: e.date, type: did, ranText: e.text || "Rest", plannedText: d.text || "Rest" });
  }
  return out;
}
