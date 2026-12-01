import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import { BUNDLED_PLAN, type Plan, type PlanWeek } from "./plan";
import type { PaceCheck } from "./pace";
import { currentGrowth, reviewPlan } from "./review";
import type { Run } from "./strava";

const week = (start: string, n: number, km = 40): PlanWeek =>
  ({
    week: String(n),
    start,
    end: addDays(start, 6),
    phase: "Build",
    km: String(km),
    kmMin: km,
    kmMax: km,
    notes: "",
    sessions: { mon: "10 km easy", wed: "12 km with 3 km warm-up, Threshold: 3 × 3 km at 3:48–3:52", fri: "8 km easy", sun: `${km - 30} km long run` },
  }) as PlanWeek;
const plan: Plan = { ...BUNDLED_PLAN, history: undefined, weeks: ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"].map((m, i) => week(m, i + 1, 40 + i * 2)) } as Plan;
const run = (date: string, km: number): Run =>
  ({ id: date, date, start_local: date + "T07:00:00", name: "Run", sport: "Run", distance: km * 1000, moving_time: km * 300, elapsed_time: km * 300, elevation: 0, avg_hr: 140, max_hr: 150, workout_type: null, polyline: null, gear_id: null }) as Run;
// Every planned day run, at the planned km (or more).
const runsAt = (f: number) =>
  plan.weeks.flatMap((w) => [run(w.start, 10 * f), run(addDays(w.start, 2), 12 * f), run(addDays(w.start, 4), 8 * f), run(addDays(w.start, 6), (w.kmMin! - 30) * f)]).filter((r) => r.date <= "2026-12-01");
const check = (date: string, off: number): PaceCheck => ({ runId: date, date, measured: "", target: [228, 232], actual: 230 + off, off, verdict: "on-point", score: 90, inRange: null, plannedKm: 12, ranKm: 12, fastest: null, slowest: null, session: true });

describe("plan review", () => {
  it("all of the plan done, quick sessions, no fatigue: build faster and quicken the paces", () => {
    const r = reviewPlan(plan, runsAt(1), "2026-12-01", undefined, [check("2026-11-11", -6), check("2026-11-18", -5), check("2026-11-25", -7)], 0);
    expect(r.share).toBeCloseTo(1, 2);
    expect(r.rampUp).toBe("absorbing");
    expect(r.paces).toBe("up");
    expect(r.verdict.title).toBe("Ahead of the plan");
  });

  it("fatigue signs stop both", () => {
    const r = reviewPlan(plan, runsAt(1), "2026-12-01", undefined, [check("2026-11-11", -6), check("2026-11-18", -5), check("2026-11-25", -7)], 2);
    expect(r.rampUp).toBeNull();
    expect(r.paces).toBeNull();
    expect(r.verdict.tone).toBe("warn");
  });

  it("a short block: under the plan, nothing to speed up", () => {
    const r = reviewPlan(plan, runsAt(0.6), "2026-12-01", undefined, [], 0);
    expect(r.rampUp).toBeNull();
    expect(r.verdict.title).toBe("Behind the plan");
  });

  it("reads the plan's weekly rise", () => {
    expect(currentGrowth(plan, "2026-11-01")).toBeCloseTo(0.047, 2);
  });
});
