import { describe, expect, it } from "vitest";
import { goalProgress } from "./DistanceGoals";
import type { Run } from "../modules/running/strava";

const run = (date: string, km: number) => ({ id: date, date, distance: km * 1000 }) as Run;

describe("distance goals", () => {
  it("counts the week, month and year, with what's needed a week from here", () => {
    const rs = [run("2026-01-10", 500), run("2026-11-28", 20), run("2026-11-30", 10), run("2026-12-01", 12)];
    const ps = goalProgress({ week: 60, month: 250, year: 2000 }, rs, "2026-12-02");
    const by = Object.fromEntries(ps.map((p) => [p.id, p]));
    expect(by.week.done).toBe(22);
    expect(by.month.done).toBe(12);
    expect(by.year.done).toBe(542);
    expect(by.week.expected).toBeCloseTo(3 / 7, 3);
    expect(by.year.perWeek).toBeGreaterThan(300);
  });
  it("leaves out goals you haven't set", () => {
    expect(goalProgress({ week: 50 }, [], "2026-12-02").map((p) => p.id)).toEqual(["week"]);
  });
});
