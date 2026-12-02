import { describe, expect, it } from "vitest";
import { afterRun } from "./afterRun";
import { callWeek, effortVsUsual, effortWeeks, runEffort, usualRange } from "./effort";
import type { Run } from "./strava";

const cfg = { hrMax: 190, hrRest: 50, projection: { start: { date: "2026-01-01", vo2: null }, milestones: [] } };
const run = (id: string, date: string, min: number, hr: number | null, km = min / 5): Run =>
  ({ id, date, start_local: date + "T07:00:00", name: id, sport: "Run", distance: km * 1000, moving_time: min * 60, elapsed_time: min * 60, elevation: 0, avg_hr: hr, max_hr: hr, workout_type: null, polyline: null, gear_id: null }) as Run;

describe("relative effort", () => {
  it("about one point a minute easy, far more hard", () => {
    expect(runEffort(run("e", "2026-11-02", 60, 140), cfg)).toBeGreaterThan(60);
    expect(runEffort(run("e", "2026-11-02", 60, 140), cfg)).toBeLessThan(95);
    expect(runEffort(run("h", "2026-11-02", 60, 172), cfg)).toBeGreaterThan(150);
    expect(runEffort(run("n", "2026-11-02", 60, null), cfg)).toBe(54);
  });

  it("weeks and the usual range from the three before", () => {
    const rs = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"].map((d, i) => run("r" + i, d, i === 4 ? 200 : 100, 140));
    const ws = effortWeeks(rs, cfg, "2026-12-02", 5);
    expect(ws.map((w) => w.runs)).toEqual([1, 1, 1, 1, 1]);
    const r = usualRange(ws, 4)!;
    expect(r.lo).toBeLessThan(ws[1].effort);
    expect(callWeek(ws[4].effort, r)).toBe("above");
    expect(usualRange(ws, 1)).toBeNull();
  });

  it("compares a run with your usual of the same kind", () => {
    const rs = [run("a", "2026-11-01", 50, 140), run("b", "2026-11-05", 50, 141), run("c", "2026-11-09", 50, 139)];
    const hard = run("d", "2026-11-12", 50, 165);
    const e = effortVsUsual(hard, [...rs, hard], cfg, () => "easy")!;
    expect(e.n).toBe(3);
    expect(e.ratio).toBeGreaterThan(1.25);
    const fb = afterRun({ run: hard, runs: [...rs, hard], cfg, kindOf: () => "easy", verdict: null, week: null, pbs: ["5K"] });
    expect(fb.lines.map((l) => l.tag)).toEqual(["Effort", "PB"]);
    expect(fb.tone).toBe("warn");
    expect(fb.headline).toBe("A PB day: 5K");
  });
});
