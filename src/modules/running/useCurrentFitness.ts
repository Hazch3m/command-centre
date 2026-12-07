import { useMemo } from "react";
import { kvGet, kvSet } from "../../core/db";
import { notifyChanged, useDataVersion } from "../../core/events";
import { addDays, useToday } from "../../core/time";
import { useShared } from "../../core/useShared";
import { loadHealth } from "../health/data";
import { assess, enduranceGap, gatherEvidence, raceWeight, repsOf, type FitnessState } from "./currentFitness";
import { useFitness } from "./fitness";
import { forecastWeek, raceKmFor } from "./forecast";
import { loadGarminZones, loadZoneSettings } from "./hrZones";
import { mondayOf, savePlan, type Plan } from "./plan";
import { summarizeHistory } from "./planBuilder";
import { repaceText, repaceThisWeek, replan } from "./replan";
import { DEFAULT_GAP } from "./replanChecks";
import { raceHistory } from "./stats";
import { loadDetails, setOverride, type Run } from "./strava";
import { useOverrides, useRunningData } from "./useRunning";
import { vdot as vdotOf } from "./vo2";

/*
 * Current fitness (spec v1.3): stored, with its sources; read and kept up to date here. Every pace comes from it
 * (via the re-plan), the ghost and the gauges read it, and the plan's paces screen says where it came from.
 */

const KEY = "fitness.current.v1";
const FLAGS = "race.flags.v1";
export const loadFitnessState = () => kvGet<FitnessState | null>(KEY, null);
export async function saveFitnessState(s: FitnessState) {
  await kvSet(KEY, s);
  await notifyChanged("fitness");
}
/** Races you flagged (hilly, hot, windy, not all-out): id → why. */
export const loadRaceFlags = () => kvGet<Record<string, string>>(FLAGS, {});
export async function setRaceFlag(id: string, why: string | null) {
  const cur = await loadRaceFlags();
  if (why) cur[id] = why;
  else delete cur[id];
  await kvSet(FLAGS, cur);
  await notifyChanged("fitness");
}

/** Before anything is stored: the fitness the plan was built on. */
export function initialState(plan: Plan | undefined, today: string): FitnessState {
  // The fitness this week's paces were set from (a re-plan may have moved it on from the plan's start).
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

export function useCurrentFitness() {
  const today = useToday();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const f = useFitness(plan);
  const fv = useDataVersion("fitness");
  const rv = useDataVersion("running");
  const hv = useDataVersion("health");
  const stored = useShared(`fitstate:${fv}`, loadFitnessState);
  const flags = useShared(`raceflags:${fv}`, loadRaceFlags).data;
  const details = useShared(`details43:${rv}:${today}`, () => loadDetails(addDays(today, -43))).data;
  const health = useShared(`health40:${hv}:${today}`, () => loadHealth(40)).data;
  const zs = useShared(`zones:${rv}`, () => Promise.all([loadZoneSettings(), loadGarminZones()])).data;
  return useMemo(() => {
    if (!plan || stored.loading || stored.data === undefined || !flags || !details || !zs) return null;
    const state = stored.data ?? initialState(plan, today);
    // Your own threshold heart rate first (spec §5): never Garmin's or an estimate over it.
    const lthr = zs[0]?.lthr ?? plan.built?.hr?.lthr ?? zs[1]?.lthr ?? null;
    const hrMax = zs[0]?.hrMax ?? plan.built?.hr?.max ?? f?.config.hrMax;
    const weeks = new Map<string, ReturnType<typeof forecastWeek>>();
    const planned = (date: string) => {
      const m = mondayOf(date);
      if (!weeks.has(m)) weeks.set(m, forecastWeek(plan, m, [], overrides));
      return weeks.get(m)!.days.find((d) => d.date === date)?.text ?? null;
    };
    const races = raceHistory(runs, plan, hrMax);
    const flagged = new Set(Object.keys(flags));
    const evidence = gatherEvidence({ runs, details, races, flagged, lthr, planned, today });
    // Threshold sessions as run (qualifying or not), for the downward check.
    const thresholds = runs
      .filter((r) => r.date >= addDays(today, -42) && /threshold/i.test(planned(r.date) ?? "") && details.get(r.id)?.laps?.length)
      .map((r) => {
        const reps = repsOf(details.get(r.id)!.laps!);
        if (!reps.length) return null;
        const lens = reps.map((x) => x.s).sort((a, b) => a - b);
        const med = lens[Math.floor(lens.length / 2)];
        const m = reps.reduce((a, x) => a + x.m, 0);
        const s = reps.reduce((a, x) => a + x.s, 0);
        const n = /(\d+)\s*×/.exec(planned(r.date) ?? "");
        return { date: r.date, cutShort: reps.some((x) => x.s < med * 0.85) || (!!n && reps.length < +n[1]), lastHr: reps[reps.length - 1].hr, pace: s / (m / 1000), prescribed: prescribedPace(planned(r.date)) };
      })
      .filter((x): x is NonNullable<typeof x> => !!x)
      .sort((a, b) => a.date.localeCompare(b.date));
    const assessment = assess({ state, evidence, runs, today, health: health ?? [], thresholds, lthr });
    // Your short-race fitness on a date: what was stored then, else your best weighted race in the 16 weeks before.
    const fitnessAt = (d: string) => {
      const h = [...state.history].reverse().find((x) => x.date <= d && x.kind !== "start");
      if (h) return h.vdot;
      const rs = races.filter((r) => r.km >= 3 && r.km < 42 && r.date <= d && raceWeight(r.date, d) > 0);
      return rs.length ? Math.max(...rs.map((r) => vdotOf(r.km * 1000, r.time))) : null;
    };
    const gap = enduranceGap(races, runs, today, fitnessAt, plan.built?.enduranceGap ?? DEFAULT_GAP);
    const gapNow = gap?.gap ?? plan.built?.enduranceGap ?? DEFAULT_GAP;
    // The next check: your next race of 3 km or more, else the next threshold or VO2 max session.
    // (Marathons measure the endurance gap, not this: the next race of 3 km up to a half.)
    const nextRace = plan.races.filter((r) => r.date && r.date > today && (raceKmFor(r) ?? 10) >= 3 && (raceKmFor(r) ?? 10) < 42).sort((a, b) => a.date!.localeCompare(b.date!))[0] ?? null;
    return { state, saved: stored.data != null, evidence, assessment, gap, gapNow, marathon: state.vdot - gapNow, lthr, hrMax, nextRace };
  }, [plan, stored.loading, stored.data, flags, details, zs, today, runs, overrides, health, f]);
}

/**
 * Set your fitness and re-plan: the weeks from next Monday re-anchored on it (when it moved 0.3 or more), and the
 * rest of this week re-paced (plan and your own edits alike). Saves the plan, then the fitness.
 */
export async function applyFitness(x: {
  plan: Plan;
  runs: Run[];
  today: string;
  from: number;
  next: FitnessState;
  gap: number;
  overrides?: Map<string, string>;
  weekKm: Map<string, number>;
}) {
  const { plan, today, from, next } = x;
  if (plan.built && Math.abs(next.vdot - from) >= 0.3) {
    const raw: Plan = { ...plan, weeks: plan.baseWeeks ?? plan.weeks, baseWeeks: undefined };
    const re = replan(raw, [], { today, vdotNow: next.vdot, weekKm: x.weekKm, history: summarizeHistory(x.runs, today, next.vdot) }, { enduranceGap: x.gap });
    await savePlan(repaceThisWeek(re, today, from, next.vdot));
    const sunday = addDays(mondayOf(today), 6);
    for (const [date, text] of x.overrides ?? []) if (date >= today && date <= sunday && text) await setOverride(date, repaceText(text, from, next.vdot));
  }
  await saveFitnessState(next);
}
