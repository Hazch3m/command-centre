import { useMemo } from "react";
import { kvSet } from "../../core/db";
import { notifyChanged, useDataVersion } from "../../core/events";
import { addDays, useToday } from "../../core/time";
import { useShared } from "../../core/useShared";
import { loadHealth } from "../health/data";
import { type FitnessState } from "./currentFitness";
import { computeCurrent } from "./currentNow";
import { FITNESS_KEY, FLAGS_KEY, loadFitnessState, loadRaceFlags } from "./fitnessStore";
import { useFitness } from "./fitness";
import { loadGarminZones, loadZoneSettings } from "./hrZones";
import { mondayOf, savePlan, type Plan } from "./plan";
import { summarizeHistory } from "./planBuilder";
import { repaceText, repaceThisWeek, replan } from "./replan";
import { loadDetails, setOverride, type Run } from "./strava";
import { useOverrides, useRunningData } from "./useRunning";

/*
 * Current fitness (spec v1.3): stored, with its sources; read and kept up to date here. Every pace comes from it
 * (via the re-plan), the ghost and the gauges read it, and the plan's paces screen says where it came from.
 */

const KEY = FITNESS_KEY;
const FLAGS = FLAGS_KEY;
export { loadFitnessState, loadRaceFlags };
export async function saveFitnessState(s: FitnessState) {
  await kvSet(KEY, s);
  await notifyChanged("fitness");
}
export async function setRaceFlag(id: string, why: string | null) {
  const cur = await loadRaceFlags();
  if (why) cur[id] = why;
  else delete cur[id];
  await kvSet(FLAGS, cur);
  await notifyChanged("fitness");
}

export { initialState } from "./currentNow";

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
    // Your own threshold heart rate first (spec §5): never Garmin's or an estimate over it.
    const lthr = zs[0]?.lthr ?? plan.built?.hr?.lthr ?? zs[1]?.lthr ?? null;
    const hrMax = zs[0]?.hrMax ?? plan.built?.hr?.max ?? f?.config.hrMax ?? null;
    return computeCurrent(plan, runs, details, { stored: stored.data ?? null, flags, lthr, hrMax, health: health ?? [], overrides }, today);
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
