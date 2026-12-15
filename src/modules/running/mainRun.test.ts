import { describe, expect, it } from "vitest";
import { mainRun } from "./pace";
import type { Run } from "./strava";

const run = (id: string, km: number, name: string): Run => ({ id, date: "2026-12-15", start_local: "2026-12-15T11:00", name, sport: "Run", distance: km * 1000, moving_time: km * 280, elapsed_time: km * 280, elevation: 0, avg_hr: 160, max_hr: 190, workout_type: null, polyline: null, gear_id: null });

describe("the session among a day's runs", () => {
  // 15 Dec: 5 × 1 km under the workout, a track run with a friend, a separate cool-down.
  const session = run("a", 8.69, "Prévessin-Moëns - Intervals 5×1 km @ 3:25–3:29");
  const track = run("b", 5.02, "Saint-Genis-Pouilly Track Running");
  const cool = run("c", 3.01, "Saint-Genis-Pouilly Running");
  it("is the run whose name says so, not the last or the longest", () => {
    expect(mainRun({ kind: "key", runs: [session, track, cool] })?.id).toBe("a");
    expect(mainRun({ kind: "key", runs: [cool, run("d", 10, "Morning Run"), { ...session, name: "Lunch Run" }] }, new Map([["a", { laps: [1000, 400, 1000, 400, 1000, 400, 1000].map((m, i) => ({ distance: m, moving_time: i % 2 ? 160 : 204, speed: 0, hr: null })) }]]))?.id).toBe("a");
  });
  it("is the longest on an easy or long-run day", () => {
    expect(mainRun({ kind: "long", runs: [run("x", 3, "Warm-up"), run("y", 24, "Long run")] })?.id).toBe("y");
  });
});
