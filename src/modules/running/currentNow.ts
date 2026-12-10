import { addDays } from "../../core/time";
import { assess, enduranceGap, gatherEvidence, raceWeight, repsOf, type Assessment, type Evidence, type FitnessState, type Gap } from "./currentFitness";
import { forecastWeek, raceKmFor } from "./forecast";
import { mondayOf, type Plan, type PlanRace } from "./plan";
import { raceHistory } from "./stats";
import type { Run, RunDetail } from "./strava";
import { predictTime, vdot as vdotOf } from "./vo2";

/*
 * Current fitness (spec v1.3 §1, v1.4 §1): the one fitness number. Races first (full weight for 6 weeks), then
 * qualifying threshold and VO2 max sessions as lower bounds. Garmin's VO2 max never counts, and neither does a
 * single run's heart-rate estimate (above all a marathon's). Pure, so the app and the connector work it out the
 * same way.
 */

export const DEFAULT_GAP = 2.9;

export interface CurrentExtras {
  /** What's stored (the fitness your paces come from), if anything. */
  stored: FitnessState | null;
  /** Races you flagged: id → why. */
  flags: Record<string, string>;
  /** Your own threshold and max heart rate, then Garmin's. */
  lthr: number | null;
  hrMax: number | null;
  health: { date: string; hrv_status: string | null; rhr: number | null }[];
  overrides?: Map<string, string>;
}

export interface CurrentNow {
  state: FitnessState;
  saved: boolean;
  evidence: Evidence[];
  assessment: Assessment;
  /**
   * The fitness the evidence supports now: the stored value, or what the evidence proposes above it (a rise you
   * haven't confirmed yet still counts for predictions; paces wait for you to confirm it).
   */
  speed: number;
  /** Where `speed` comes from, in words. */
  sources: string[];
  gap: Gap | null;
  gapNow: number;
  /** Marathon fitness: speed less the endurance gap. */
  marathon: number;
  lthr: number | null;
  hrMax: number | null;
  nextRace: PlanRace | null;
  /** Your fitness about 30 days ago, for the month-on-month change. */
  monthAgo: number | null;
  /** VDOT points a week over the last 5 weeks (since two weeks after your last marathon). */
  perWeek: number | null;
}

/** Before anything is stored: the fitness this week's paces were set from (after any re-plan), else the plan's start. */
export function initialState(plan: Plan | undefined, today: string): FitnessState {
  const wk = plan?.weeks.find((w) => w.start <= today && today <= addDays(w.start, 6));
  const v = wk?.vdot ?? plan?.built?.vdot ?? 45;
  const on = plan?.built?.start && plan.built.start <= today ? plan.built.start : today;
  return { vdot: Math.round(v * 10) / 10, setOn: on, kind: "start", sources: ["the fitness your plan was built on"], history: [{ date: on, vdot: Math.round(v * 10) / 10, kind: "start", why: "The plan's starting fitness." }] };
}

/** "3:47–3:51" in a session's text → its middle, s/km. */
function prescribedPace(text: string | null | undefined): number | null {
  const m = /at (\d):(\d\d)(?:[–-](\d):(\d\d))?/.exec(text ?? "");
  if (!m) return null;
  const a = +m[1] * 60 + +m[2];
  const b = m[3] ? +m[3] * 60 + +m[4] : a;
  return (a + b) / 2;
}

export function computeCurrent(plan: Plan, runs: Run[], details: Map<string, RunDetail>, x: CurrentExtras, today: string): CurrentNow {
  const state = x.stored ?? initialState(plan, today);
  const weeks = new Map<string, ReturnType<typeof forecastWeek>>();
  const planned = (date: string) => {
    const m = mondayOf(date);
    if (!weeks.has(m)) weeks.set(m, forecastWeek(plan, m, [], x.overrides));
    return weeks.get(m)!.days.find((d) => d.date === date)?.text ?? null;
  };
  const races = raceHistory(runs, plan, x.hrMax ?? 190);
  const flagged = new Set(Object.keys(x.flags));
  const evidence = gatherEvidence({ runs, details, races, flagged, lthr: x.lthr, planned, today });
  // Threshold sessions as run (qualifying or not), for the downward check.
  const thresholds = runs
    .filter((r) => r.date >= addDays(today, -42) && /threshold/i.test(planned(r.date) ?? "") && details.get(r.id)?.laps?.length)
    .map((r) => {
      const reps = repsOf(details.get(r.id)!.laps!);
      if (!reps.length) return null;
      const lens = reps.map((q) => q.s).sort((a, b) => a - b);
      const med = lens[Math.floor(lens.length / 2)];
      const m = reps.reduce((a, q) => a + q.m, 0);
      const s = reps.reduce((a, q) => a + q.s, 0);
      const n = /(\d+)\s*×/.exec(planned(r.date) ?? "");
      return { date: r.date, cutShort: reps.some((q) => q.s < med * 0.85) || (!!n && reps.length < +n[1]), lastHr: reps[reps.length - 1].hr, pace: s / (m / 1000), prescribed: prescribedPace(planned(r.date)) };
    })
    .filter((q): q is NonNullable<typeof q> => !!q)
    .sort((a, b) => a.date.localeCompare(b.date));
  const assessment = assess({ state, evidence, runs, today, health: x.health, thresholds, lthr: x.lthr });
  // Your short-race fitness on a date: what was stored then, else your best weighted race in the 16 weeks before.
  const fitnessAt = (d: string) => {
    const h = [...state.history].reverse().find((q) => q.date <= d && q.kind !== "start");
    if (h) return h.vdot;
    const rs = races.filter((r) => r.km >= 3 && r.km < 42 && r.date <= d && raceWeight(r.date, d) > 0);
    if (rs.length) return Math.max(...rs.map((r) => vdotOf(r.km * 1000, r.time)));
    // No race: what the qualifying sessions in the 6 weeks before it said (the same rules as today's fitness).
    const ev = gatherEvidence({ runs, details, races: [], flagged, lthr: x.lthr, planned, today: addDays(d, -1) });
    return ev.length ? Math.max(...ev.map((e) => e.vdot)) : null;
  };
  // (The fallback is the usual gap, not one a plan stored: that may be from an earlier, poorer measurement.)
  const gap = enduranceGap(races, runs, today, fitnessAt, DEFAULT_GAP, { hrMax: x.hrMax });
  const gapNow = gap?.gap ?? DEFAULT_GAP;
  // The evidence's value: a proposal (a race moves it either way), else what the sessions support above the stored
  // value when the rise is small (under 0.5: not asked about, so it counts at once). A bigger rise from sessions waits
  // for the runner to accept it, for predictions as for paces. Ill or trending down: the stored value.
  const race = assessment.mode === "auto" && assessment.proposed != null ? assessment.proposed : null;
  const sup = !assessment.frozen && !assessment.down ? (assessment.supported ?? null) : null;
  const up = sup && sup.vdot > state.vdot && sup.vdot - state.vdot < 0.5 ? sup : null;
  const speed = race ?? (up ? up.vdot : state.vdot);
  const sources = race != null ? assessment.sources.slice(0, 3).map((e) => e.label) : up ? up.sources.map((e) => e.label) : state.sources;
  const nextRace = plan.races.filter((r) => r.date && r.date > today && (raceKmFor(r) ?? 10) >= 3 && (raceKmFor(r) ?? 10) < 42).sort((a, b) => a.date!.localeCompare(b.date!))[0] ?? null;
  // Fitness on earlier dates by the same rules, for the month-ago value and the weekly slope (spec v1.4 §6):
  // races at their weight and the sessions of the 3 weeks before, floored by what was stored then. Only from two
  // weeks after your last marathon (before it, and in its recovery, sessions say little about fitness now).
  const since = gap ? addDays(gap.date, 14) : addDays(today, -365);
  const storedOn = (d: string) => [...state.history].reverse().find((h) => h.date <= d)?.vdot ?? null;
  const on = (d: string): number | null => {
    if (d < since) return null;
    const ev = gatherEvidence({ runs, details, races, flagged, lthr: x.lthr, planned, today: d }).filter((e) => e.kind === "race" || (e.date >= addDays(d, -21) && e.date >= since));
    // (A session is only a lower bound: one far below today's fitness, an auto-lap straddling a rep and its jog say,
    // tells nothing about that week, so it's left out rather than read as a dip.)
    const vs = ev.map((e) => (e.kind === "race" && !e.bound ? e.vdot * e.weight + (1 - e.weight) * (storedOn(d) ?? e.vdot) : e.vdot)).filter((v) => v >= speed - 2.5);
    const best = vs.length ? Math.max(...vs) : null;
    const st = storedOn(d);
    return best != null && st != null ? Math.max(best, st) : (best ?? st);
  };
  const monthAgo = on(addDays(today, -30));
  const pts: [number, number][] = [];
  for (let k = 5; k >= 1; k--) {
    const v = on(addDays(today, -7 * k));
    if (v != null) pts.push([-k, v]);
  }
  pts.push([0, speed]);
  let perWeek: number | null = null;
  if (pts.length >= 3) {
    const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const den = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
    perWeek = den ? Math.round((pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / den) * 100) / 100 : null;
  }
  return { state, saved: x.stored != null, evidence, assessment, speed: Math.round(speed * 10) / 10, sources, gap, gapNow, marathon: Math.round((speed - gapNow) * 10) / 10, lthr: x.lthr, hrMax: x.hrMax, nextRace, monthAgo, perWeek };
}

/** How much of the endurance gap each distance pays (spec v1.4 §3). */
export const gapShare = (m: number) => (m >= 42000 ? 1 : m >= 21000 ? 0.4 : m >= 10000 ? 0.15 : m >= 3000 ? 0 : 0);

/** The plan's own fitness curve on a date (the VDOT its paces that week come from), if it has one. */
export function planVdotOn(plan: Plan, date: string): number | null {
  const ws = plan.weeks.filter((w) => w.vdot != null);
  if (!ws.length) return null;
  const w = ws.find((x) => x.start <= date && date <= addDays(x.start, 6));
  if (w) return w.vdot!;
  return date < ws[0].start ? ws[0].vdot! : ws[ws.length - 1].vdot!;
}

/**
 * Fitness on a race day (spec v1.4 §2): today's fitness plus what the plan's curve adds between now and then
 * (its curve, moved to start from where you are), never less than today's.
 */
export function raceDayVdot(plan: Plan, speed: number, date: string, today: string): number {
  const a = planVdotOn(plan, today);
  const b = planVdotOn(plan, date);
  return a != null && b != null ? speed + Math.max(0, b - a) : speed;
}

/**
 * The endurance gap on a race day: today's, less 0.3 for each 4-week block the plan has before it with a long run
 * of 28 km or more and 70 km a week or more (0.5 at least, and never more than today's: a projection doesn't grow it).
 */
export function raceDayGap(plan: Plan, gapNow: number, date: string, today: string): number {
  let gap = gapNow;
  const start = addDays(mondayOf(today), 7);
  for (let s = start; addDays(s, 27) < date; s = addDays(s, 28)) {
    let km = 0;
    let longest = 0;
    for (let k = 0; k < 4; k++) {
      const fw = forecastWeek(plan, addDays(s, 7 * k));
      km += fw.plannedKm ?? 0;
      longest = Math.max(longest, ...fw.days.map((d) => d.km ?? 0));
    }
    if (longest >= 28 && km / 4 >= 70) gap -= 0.3;
  }
  return Math.max(0.5, Math.min(gapNow, Math.round(gap * 10) / 10));
}

export interface RaceProjection {
  /** If you raced today, and on race day, in seconds; the race-day range is fitness ±0.3. */
  today: number;
  day: number;
  range: [number, number];
  vdotToday: number;
  vdotDay: number;
  gapDay: number;
  /** The VDOT the race-day time comes from: race-day fitness less this distance's share of the gap. */
  effectiveDay: number;
}

/** A race, today and on its day, from current fitness and the endurance gap: race day is never slower than today when fitness is higher. */
export function projectRace(plan: Plan, speed: number, gapNow: number, meters: number, date: string, today: string, hillSec = 0): RaceProjection {
  const share = gapShare(meters);
  const vDay = raceDayVdot(plan, speed, date, today);
  const gDay = share ? raceDayGap(plan, gapNow, date, today) : gapNow;
  const eNow = speed - gapNow * share;
  const eDay = vDay - gDay * share;
  return {
    today: predictTime(meters, eNow) + hillSec,
    day: predictTime(meters, eDay) + hillSec,
    range: [predictTime(meters, eDay + 0.3) + hillSec, predictTime(meters, eDay - 0.3) + hillSec],
    vdotToday: Math.round(speed * 10) / 10,
    vdotDay: Math.round(vDay * 10) / 10,
    gapDay: gDay,
    effectiveDay: Math.round(eDay * 10) / 10,
  };
}
