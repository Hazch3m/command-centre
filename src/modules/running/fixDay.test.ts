import { describe, expect, it } from "vitest";
import { couldBe, fixDay, hardBeside, likely, likelyRanOn, ranEasyInstead, type FixDay } from "./fixDay";

const run = (id: string, name: string, km: number) => ({ id, name, distance: km * 1000, moving_time: km * 345, sport: "Run" }) as never;
const D = (date: string, text: string, kind: string, runs: never[] = []): FixDay => ({ date, text, kind, race: false, runs });
const T = "15 km with 3 km warm-up, Threshold: 4 × 8 min at 3:47–3:51, 2 min jog, 2 km cool-down";
const week = [
  D("2026-12-21", "9 km recovery + 20 min strength", "easy"),
  D("2026-12-22", T, "key", [run("a", "County Kerry Running", 9.1)]),
  D("2026-12-23", "12 km easy + 6 × 20 s strides", "easy", [run("b", "Easy 12 km + strides", 12)]),
  D("2026-12-24", "16 km with 10 km steady at 4:08–4:17", "key", [run("c", "County Kerry - Easy 16 km", 16)]),
  D("2026-12-25", "11 km easy + 6 × 20 s strides", "easy"),
  D("2026-12-26", "Rest", "rest"),
  D("2026-12-27", "27 km long run", "long"),
];

describe("fixing a day you ran differently", () => {
  it("Tuesday was Monday's run; the threshold goes to Saturday", () => {
    expect(likely(week, "2026-12-22")).toBe("2026-12-21");
    const c = fixDay(week, { from: "2026-12-22", as: "2026-12-21", to: "2026-12-26" });
    expect(Object.fromEntries(c)).toEqual({ "2026-12-22": "9 km recovery + 20 min strength", "2026-12-21": "Rest", "2026-12-26": T });
    expect(hardBeside(week, c, "2026-12-26")?.date).toBe("2026-12-27");
  });
  it("doesn't warn when the session moved is easy", () => {
    const c = fixDay(week, { from: "2026-12-21", as: "rest", to: "2026-12-26" });
    expect(hardBeside(week, c, "2026-12-26")).toBeNull();
  });
  it("from Monday: it was run on Tuesday", () => {
    expect(likelyRanOn(week, "2026-12-21")).toBe("2026-12-22");
    expect(likelyRanOn(week, "2026-12-25")).toBeNull();
  });
  it("counts as an easy run of its own length, and the session can be dropped", () => {
    expect(likely(week, "2026-12-24")).toBe("easy");
    expect(Object.fromEntries(fixDay(week, { from: "2026-12-24", as: "easy", to: null }))).toEqual({ "2026-12-24": "16 km easy" });
  });
  it("a missed day becomes rest and its session moves", () => {
    expect(Object.fromEntries(fixDay(week, { from: "2026-12-21", as: "rest", to: "2026-12-26" }))).toEqual({ "2026-12-21": "Rest", "2026-12-26": "9 km recovery + 20 min strength" });
  });
  it("offers only days with a session and no run", () => {
    expect(couldBe(week, "2026-12-22").map((d) => d.date)).toEqual(["2026-12-21", "2026-12-25", "2026-12-27"]);
  });
  it("sees a session run easy, but doesn't guess without the laps", () => {
    expect(ranEasyInstead(week[3], new Map())).toBe(true);
    expect(ranEasyInstead(week[1], new Map())).toBe(false);
    expect(ranEasyInstead(week[1], new Map([["a", { laps: [] }]]) as never)).toBe(true);
    expect(ranEasyInstead(week[1], new Map(), 303)).toBe(true);
    expect(ranEasyInstead(week[1], new Map(), 360)).toBe(false);
    expect(ranEasyInstead(week[2], new Map())).toBe(false);
  });
});
