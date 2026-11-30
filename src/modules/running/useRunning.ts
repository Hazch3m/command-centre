import { useSyncExternalStore } from "react";
import { useDataVersion } from "../../core/events";
import { useEvery } from "../../core/time";
import { useShared } from "../../core/useShared";
import { loadPlan, type Plan } from "./plan";
import { loadOverrides, loadRuns, runsSyncState, syncRuns, type Run, type RunsSync } from "./strava";

// One plan tick for the whole app: a plan saved here or elsewhere, the window coming back into focus, and every
// 5 minutes (a re-exported training-plan.json). Every component reads the same plan for the same tick.
let planTick = 0;
const planSubs = new Set<() => void>();
let planListening = false;
function bumpPlan() {
  planTick++;
  planSubs.forEach((f) => f());
}
function planSubscribe(f: () => void) {
  if (!planListening && typeof window !== "undefined") {
    planListening = true;
    window.addEventListener("focus", bumpPlan);
    window.addEventListener("cc:plan-changed", bumpPlan);
    window.addEventListener("cc:fitness-config", bumpPlan);
    setInterval(bumpPlan, 5 * 60_000);
  }
  planSubs.add(f);
  return () => planSubs.delete(f);
}
export const usePlanTick = () => useSyncExternalStore(planSubscribe, () => planTick);

/** Plan + cached runs + connection state, refreshed when anything changes; loaded once and shared. */
export function useRunningData() {
  const version = useDataVersion("running");
  const tick = usePlanTick();
  const plan = useShared(`plan:${tick}:${version}`, loadPlan);
  const runs = useShared(`runs:${version}`, () => loadRuns("2024-01-01"));
  const status = useShared(`runs-sync:${version}`, runsSyncState);
  return {
    plan: plan.data?.plan as Plan | undefined,
    planError: plan.data?.error ?? plan.error,
    runs: runs.data as Run[] | undefined,
    connected: !!status.data && status.data.source !== "none",
    sync: status.data as RunsSync | undefined,
  };
}

/** Keeps the Strava cache fresh: now, then every 15 minutes. */
export function useStravaSync() {
  useEvery(15 * 60_000, () => {
    syncRuns().catch(() => {});
  });
}

/** Your day edits (moved, swapped or changed sessions), loaded once and shared. */
export function useOverrides(): Map<string, string> | undefined {
  const version = useDataVersion("running");
  return useShared(`overrides:${version}`, loadOverrides).data;
}
