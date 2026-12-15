import { useDataVersion } from "../core/events";
import { addDays } from "../core/time";
import { useShared } from "../core/useShared";
import type { ForecastDay } from "../modules/running/forecast";
import { mainRun } from "../modules/running/pace";
import { loadDetails, type Run } from "../modules/running/strava";

/** The day's session among its runs (see mainRun), with the watch laps to tell it from a warm-up or cool-down. */
export function useMainRun(d: Pick<ForecastDay, "date" | "kind" | "runs">): Run | null {
  const v = useDataVersion("running");
  const many = d.runs.length > 1;
  const details = useShared(many ? `details-from:${addDays(d.date, -1)}:${v}` : "details-none", () => (many ? loadDetails(addDays(d.date, -1)) : Promise.resolve(new Map()))).data;
  return mainRun(d, details ?? null);
}
