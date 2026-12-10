import { describe, expect, it } from "vitest";
import { findSwaps, plannedType, runType, type MatchDay } from "./autoMatch";
import type { Run, RunDetail } from "./strava";

type Lap = NonNullable<RunDetail["laps"]>[number];
const lap = (m: number, s: number, hr: number | null = 150): Lap => ({ distance: m, moving_time: s, speed: m / s, hr });
const run = (id: string, date: string, km: number, name = "Saint-Genis-Pouilly Running", pace = 330): Run =>
  ({ id, date, start_local: date + "T08:00:00", name, sport: "Run", distance: km * 1000, moving_time: km * pace, elapsed_time: km * pace, elevation: 30, avg_hr: 140, max_hr: 160, workout_type: null, polyline: null, gear_id: null }) as Run;

const THR = "14 km with 3 km warm-up, Threshold: 2 × 15 min at 3:46–3:50, 3 min jog, 2 km cool-down";
const EASY = "15 km easy + 6 × 20 s strides + 20 min strength (calves, hamstrings, hips)";
const LONG = "24 km long run, last 4 at MP 4:05–4:09";
const VO2 = "12 km with 3 km warm-up, VO2 max: 5 × 4 min at 3:30–3:34, 2:30 jog, 2 km cool-down";

describe("recognising what a run was", () => {
  it("from the workout's name on the watch", () => {
    expect(runType(run("a", "2026-12-10", 14, "Saint-Genis-Pouilly - Threshold 2×15 min @ 3:34–3:3"))).toBe("threshold");
    expect(runType(run("b", "2026-12-07", 12, "Prévessin-Moëns - VO2 max 5×4 min @ 3:30–3:34"))).toBe("vo2");
    expect(runType(run("c", "2026-12-01", 25, "Prévessin-Moëns - Long 24 km"))).toBe("long");
  });
  it("from its laps when the name says nothing (2 × 15 min fast: a threshold)", () => {
    const laps = [lap(3000, 990), lap(3950, 900, 175), lap(500, 180), lap(3950, 900, 178), lap(2000, 660)];
    expect(runType(run("d", "2026-12-10", 13.4), { laps })).toBe("threshold");
    const easy = Array.from({ length: 12 }, () => lap(1000, 330));
    expect(runType(run("e", "2026-12-09", 12), { laps: easy })).toBe("easy");
  });
  it("from its length: a long run", () => {
    expect(runType(run("f", "2026-12-11", 24))).toBe("long");
    expect(runType(run("g", "2026-12-11", 18), null, 20)).toBe("long");
  });
  it("what a planned day is", () => {
    expect(plannedType(THR)).toBe("threshold");
    expect(plannedType(EASY)).toBe("easy");
    expect(plannedType(LONG, "long")).toBe("long");
    expect(plannedType("Rest")).toBe("rest");
  });
});

describe("swapping days to match what you ran", () => {
  it("this week: Wednesday's threshold run on Thursday, Thursday's easy run on Wednesday → swap them", () => {
    const days: MatchDay[] = [
      { date: "2026-12-07", text: VO2, runs: [run("m", "2026-12-07", 12.1, "VO2 max 5×4 min @ 3:30–3:34")] },
      { date: "2026-12-08", text: EASY, runs: [run("t", "2026-12-08", 15)] },
      { date: "2026-12-09", text: THR, runs: [run("w1", "2026-12-09", 8.5), run("w2", "2026-12-09", 6.8)] },
      { date: "2026-12-10", text: EASY, runs: [run("th", "2026-12-10", 14, "Saint-Genis-Pouilly - Threshold 2×15 min @ 3:34–3:3")] },
      { date: "2026-12-11", text: LONG, kind: "long", runs: [] },
      { date: "2026-12-12", text: "Rest", runs: [] },
      { date: "2026-12-13", text: "Rest", runs: [] },
    ];
    const s = findSwaps(days, new Map(), "2026-12-10");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ ran: "2026-12-10", planned: "2026-12-09", type: "threshold", ranText: THR, plannedText: EASY });
  });
  it("a session run early: Friday's long run on Thursday → Thursday's easy run moves to Friday", () => {
    const days: MatchDay[] = [
      { date: "2026-12-10", text: EASY, runs: [run("l", "2026-12-10", 24.5)] },
      { date: "2026-12-11", text: LONG, kind: "long", runs: [] },
    ];
    const s = findSwaps(days, new Map(), "2026-12-10");
    expect(s[0]).toMatchObject({ ran: "2026-12-10", planned: "2026-12-11", type: "long", ranText: LONG, plannedText: EASY });
  });
  it("leaves the week alone when what you ran matches, or nothing else in the week fits", () => {
    expect(findSwaps([{ date: "2026-12-09", text: THR, runs: [run("a", "2026-12-09", 14, "Threshold 2×15 min")] }], new Map(), "2026-12-10")).toEqual([]);
    // A threshold run on an easy day, but the week's threshold was already run as a threshold: no swap.
    const days: MatchDay[] = [
      { date: "2026-12-08", text: THR, runs: [run("a", "2026-12-08", 14, "Threshold 2×15 min")] },
      { date: "2026-12-10", text: EASY, runs: [run("b", "2026-12-10", 14, "Threshold 2×15 min")] },
    ];
    expect(findSwaps(days, new Map(), "2026-12-10")).toEqual([]);
  });
  it("an easy run on a session day isn't a reason to swap (only a session run on another day is)", () => {
    const days: MatchDay[] = [
      { date: "2026-12-09", text: THR, runs: [run("a", "2026-12-09", 10)] },
      { date: "2026-12-10", text: EASY, runs: [] },
    ];
    expect(findSwaps(days, new Map(), "2026-12-09")).toEqual([]);
  });
});
