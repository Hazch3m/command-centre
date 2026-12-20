import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import { analysePacing, bestDistance, equivalents, fitnessLine, milestones, personalYear, progression, raceSteps, responseWindows, staleness, yearOutlook } from "./outlook";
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

describe("out of date, milestones, your own progression", () => {
  const races = [
    { id: "a", name: "Charleville half", date: "2025-09-14", km: 21.0975, time: 5120, equiv: 0 },
    { id: "b", name: "Presinge 10k", date: "2026-03-22", km: 10, time: 2240, equiv: 0 },
    { id: "c", name: "Lausanne", date: "2026-10-25", km: 42.195, time: 10749, equiv: 0 },
    { id: "d", name: "Dublin 5k", date: "2026-12-19", km: 5, time: 1041, equiv: 0 },
  ];
  it("the half best is the most out of date; the 5k is up to date", () => {
    const s = staleness(races, 58.7, 2.4);
    expect(s.most?.name).toBe("Half");
    expect(s.rows.find((r) => r.name === "5k")!.behind).toBeLessThanOrEqual(1);
    expect(s.line).toMatch(/Your Half best \(1:25:20\) is the most out of date/);
  });
  it("the next barrier at each distance and the closest", () => {
    const m = milestones(58.7, 2.4, 3);
    expect(m.rows.find((r) => r.name === "5k")!.target).toBe(17 * 60);
    expect(m.rows.find((r) => r.name === "Marathon")!.target).toBe(2 * 3600 + 50 * 60);
    expect(m.closest).not.toBeNull();
    expect(m.rows.every((r) => r.awayVdot >= 0)).toBe(true);
  });
  it("fits your progression and levels off", () => {
    // Quarter bests: 19:36 (Aug 25), 18:56 (Nov), 18:04 (Feb 26), 17:58 (Sep), 17:15 (Dec); a 25:06 first quarter left out.
    const ef = [["2025-06-10", 1506], ["2025-08-15", 1176], ["2025-11-15", 1136], ["2026-02-15", 1084], ["2026-05-15", 1188], ["2026-09-24", 1078], ["2026-12-19", 1035]].map(([date, s]) => ({ date: date as string, m: 5000, seconds: s as number }));
    const p = progression(ef, 2.4, "2026-12-19")!;
    expect(p.points[0].date).toBe("2025-08-15");
    expect(p.ceiling).toBeGreaterThan(59);
    expect(p.gain).toBeGreaterThan(0.5);
    expect(p.gain).toBeLessThan(5);
    expect(p.low).toBeLessThanOrEqual(p.gain);
    expect(p.high).toBeGreaterThanOrEqual(p.gain);
    expect(p.lastYear).toBeGreaterThan(4);
    const y = personalYear(58.7, 2.4, 56, p, [60, 93, 120])!;
    expect(y[2].likely).toBeGreaterThan(y[0].likely);
  });
});

describe("fitness in races", () => {
  const R = (date: string, km: number, time: number, name = "Race") => ({ id: date, name, date, km, time, equiv: 0 });
  const races = [
    R("2025-08-24", 21.0975, 7000, "Long run - Half Marathon"),
    R("2025-09-14", 21.0975, 5149, "Charleville half"),
    R("2025-12-14", 42.195, 11567, "Malaga marathon"),
    R("2026-03-22", 10, 2240, "Presinge 10k"),
    R("2026-10-25", 42.195, 10749, "Lausanne"),
    R("2026-12-19", 5, 1041, "Dublin 5k"),
  ];
  const s = raceSteps(races, 2.4);
  it("leaves out a long run named like a race", () => {
    expect(s.map((x) => x.name)).not.toContain("Long run - Half Marathon");
  });
  it("steps up only on new bests; race by race it can go down", () => {
    const pbs = s.filter((x) => x.pb).map((x) => x.name);
    expect(pbs).toEqual(["Charleville half", "Presinge 10k", "Dublin 5k"]);
    expect(s.find((x) => x.name === "Malaga marathon")!.change).toBeLessThan(0);
    expect(s[s.length - 1].best).toBeCloseTo(58.8, 1);
    for (let i = 1; i < s.length; i++) expect(s[i].best).toBeGreaterThanOrEqual(s[i - 1].best);
  });
});
