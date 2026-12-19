import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import { analysePacing, bestDistance, equivalents, fitnessLine, responseWindows, yearOutlook } from "./outlook";
import type { Run } from "./strava";

const run = (km: number, secs: number): Run => ({ id: "r", date: "2026-12-19", start_local: "2026-12-19T09:36", name: "County Dublin Running", sport: "Run", distance: km * 1000, moving_time: secs, elapsed_time: secs, elevation: 18, avg_hr: 187, max_hr: 197, workout_type: null, polyline: null, gear_id: null });

describe("race pacing", () => {
  // 19 Dec 5k, 17:21: 3:21, 3:26, 3:36, 3:29, 3:25.
  const splits = [[1002, 201, 175], [1001, 206, 184], [1003, 216, 190], [1001, 209, 192], [1001, 205, 194]].map(([distance, moving_time, hr]) => ({ distance, moving_time, hr, speed: distance / moving_time, gap: null, elevation: 0 }));
  const p = analysePacing(run(5.01, 1041), { splits } as never, 5, 1035)!;
  it("reads a fast start that faded in km 3, with a kick left", () => {
    expect(p.shape).toBe("fast start, faded");
    expect(p.notes.join(" ")).toMatch(/Km 1 was 7 s quicker/);
    expect(p.notes.join(" ")).toMatch(/Km 3 was 8 s slower/);
    expect(p.advice[0]).toMatch(/Start at goal pace/);
  });
  it("gives even splits for next time, the first km held back", () => {
    expect(p.next!.splits).toHaveLength(5);
    expect(p.next!.splits[0].pace).toBeGreaterThan(p.next!.splits[4].pace);
    expect(Math.abs(p.next!.splits.reduce((a, s) => a + s.pace, 0) - 1035)).toBeLessThanOrEqual(3);
  });
  it("calls an even race even", () => {
    const even = [205, 207, 206, 206, 205].map((t) => ({ distance: 1000, moving_time: t, hr: 185 }));
    expect(analysePacing(run(5, 1029), { splits: even } as never, 5)!.shape).toBe("even");
  });
});

describe("equivalents and best distance", () => {
  it("a 17:21 5k: the tables' marathon, and yours with the endurance gap (slower)", () => {
    const e = equivalents(5000, 1041, 2.4);
    const m = e.find((x) => x.name === "Marathon")!;
    expect(m.yours).toBeGreaterThan(m.pure);
    expect(e.find((x) => x.name === "5k")!.yours).toBe(1041);
  });
  it("names the strongest distance", () => {
    const b = bestDistance(
      [
        { id: "a", name: "5k", date: "2026-12-19", km: 5, time: 1041, equiv: 0 },
        { id: "b", name: "Lausanne", date: "2026-10-25", km: 42.195, time: 10749, equiv: 0 },
      ],
      "2026-12-19",
    );
    expect(b.best?.name).toBe("5k");
    expect(b.line).toMatch(/endurance is where your biggest gains are/);
  });
});

describe("response and a year ahead", () => {
  it("tells regaining from new ground", () => {
    const line = Array.from({ length: 30 }, (_, i) => ({ date: addDays("2026-06-01", i * 7), vdot: Math.min(58, 44 + i * 0.8) }));
    const km = new Map(line.map((p) => [p.date, 60]));
    const w = responseWindows(line, km, [{ date: "2026-03-22", vdot: 56.3 }]);
    expect(w[0].kind).toBe("regain");
    expect(w[w.length - 1].kind).toBe("new");
  });
  it("more volume, more gain; a range around it", () => {
    const o = yearOutlook(58.7, 2.4, 70, 95, []);
    const at = (k: number) => o.scenarios.find((s) => s.kmWeek === k)!;
    expect(at(120).likely).toBeGreaterThan(at(80).likely);
    expect(at(80).likely).toBeGreaterThan(at(60).likely);
    expect(at(95).low).toBeLessThan(at(95).likely);
    expect(at(95).likely).toBeGreaterThan(60.5);
    expect(at(95).likely).toBeLessThan(64);
    expect(at(95).label).toMatch(/your plan/);
  });
  it("the fitness line follows races, then fades them", () => {
    const l = fitnessLine([], [{ date: "2026-12-19", vdot: 58.7, km: 5 }], [], "2026-12-14", "2027-01-31");
    expect(l[0].vdot).toBeCloseTo(58.7, 1);
    expect(l[l.length - 1].vdot).toBeLessThan(58.7);
  });
});
