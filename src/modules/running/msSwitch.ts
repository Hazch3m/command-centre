import { addDays } from "../../core/time";
import { firstChangeableMonday, loadPlanFile, mondayOf, savePlan, type Plan } from "./plan";
import { buildPlan, summarizeHistory, type BuildOptions } from "./planBuilder";
import { msDefaults, type MsSettings } from "./msMethod";
import { loadOverrides, setOverride, type Run } from "./strava";
import { archiveFile, loadHistory, saveHistory, syncVersions } from "./planHistory";
import { backend } from "@backend";

export interface FitnessNow {
  speed: number;
  gap: number;
  lthr: number | null;
  hrMax: number | null;
}

/** Mondays the method could start on: the first changeable one and the four after; January's first by default. */
export function msStartChoices(today: string): { options: string[]; pick: string } {
  const first = firstChangeableMonday(today);
  const options = [0, 1, 2, 3, 4].map((i) => addDays(first, i * 7));
  const jan = options.find((m) => m.slice(5, 7) === "01" && +m.slice(8, 10) <= 7);
  return { options, pick: jan ?? options[0] };
}

function msOptions(plan: Plan, start: string, f: FitnessNow, ms: MsSettings): BuildOptions {
  const b = plan.built;
  if (!b) throw new Error("This plan wasn't built in the app, so it can't change method.");
  const { start: _s, peak: _p, longest: _l, vdot: _v, vdotEnd: _e, vdotGoal: _g, gapRace: _r, history: _h, ...opts } = b;
  return {
    ...opts,
    method: "ms",
    ms,
    anchorStart: start,
    vdotNow: f.speed,
    enduranceGap: f.gap,
    hr: f.hrMax ? { max: f.hrMax, lthr: f.lthr } : b.hr,
    resumeKm: undefined,
  };
}

/** The plan as it would be with the MS method from `start`, without saving it (for the preview). */
export function previewMs(plan: Plan, start: string, f: FitnessNow, runs: Run[], today: string, ms: MsSettings = msDefaults(start)): Plan {
  return buildPlan(plan, msOptions(plan, start, f, ms), summarizeHistory(runs, today, f.speed), today).plan;
}

/**
 * Switches the plan to the MS method from `start` (spec v1.6). Weeks before stay exactly as they are; the plan
 * history closes v1 on the day before and archives it (it happens when the app next looks, see PlanHistoryAuto).
 * Your day edits from `start` on were for the old plan's days, so they're cleared.
 */
export async function switchToMs(start: string, f: FitnessNow, runs: Run[], today: string): Promise<void> {
  const { plan } = await loadPlanFile();
  const next = previewMs(plan, start, f, runs, today);
  // The plan you had becomes a version of its own, archived as it was; the new one starts on `start`.
  const h = await loadHistory();
  const withOld = h.versions.length ? h : { ...h, versions: syncVersions(h, plan, start).versions };
  const { versions, closed } = syncVersions(withOld, next, start);
  if (closed) await backend.writeDataFile(archiveFile(closed.n), JSON.stringify(plan));
  await savePlan(next);
  await saveHistory({ ...withOld, versions });
  const ov = await loadOverrides();
  for (const d of ov.keys()) if (d >= start) await setOverride(d, null);
}

/** Changes the method's settings (VO2 max frequency, a marathon-pace cut) and re-plans the weeks still to come. */
export async function updateMs(patch: Partial<MsSettings>, f: FitnessNow, runs: Run[], today: string): Promise<void> {
  const { plan } = await loadPlanFile();
  const b = plan.built;
  if (!b || b.method !== "ms") throw new Error("The plan isn't on the MS method.");
  const ms = { ...(b.ms ?? msDefaults(b.start)), ...patch };
  const next = buildPlan(plan, msOptions(plan, b.start, f, ms), summarizeHistory(runs, today, f.speed), today).plan;
  await savePlan(next);
}

/** Next Monday (or this one, if today is Monday). */
export const nextMonday = (today: string) => (mondayOf(today) === today ? today : addDays(mondayOf(today), 7));
