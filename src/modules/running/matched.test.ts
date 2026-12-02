import { describe, expect, it } from "vitest";
import { matchedRuns, sameRoute } from "./matched";
import type { Run } from "./strava";

// Google polyline encoding, for building test routes.
function enc(pts: [number, number][]): string {
  let out = "";
  let pl = 0;
  let pg = 0;
  const one = (v: number) => {
    let s = v < 0 ? ~(v << 1) : v << 1;
    while (s >= 0x20) {
      out += String.fromCharCode((0x20 | (s & 0x1f)) + 63);
      s >>= 5;
    }
    out += String.fromCharCode(s + 63);
  };
  for (const [lat, lng] of pts) {
    const a = Math.round(lat * 1e5);
    const b = Math.round(lng * 1e5);
    one(a - pl);
    one(b - pg);
    pl = a;
    pg = b;
  }
  return out;
}
// A 5 km out-and-back-ish loop near Geneva, with an optional nudge.
const loop = (d = 0): [number, number][] => Array.from({ length: 40 }, (_, i) => [46.2 + 0.01 * Math.sin((i / 39) * Math.PI) + d, 6.1 + (0.03 * i) / 39 + d]);
const run = (id: string, date: string, pts: [number, number][], secs: number, km = 5): Run =>
  ({ id, date, start_local: date + "T07:00:00", name: id, sport: "Run", distance: km * 1000, moving_time: secs, elapsed_time: secs, elevation: 0, avg_hr: 150, max_hr: 160, workout_type: null, polyline: enc(pts), gear_id: null }) as Run;

describe("matched runs", () => {
  it("finds the same route, a little off the line, and ranks by pace", () => {
    const a = run("a", "2026-10-01", loop(), 1500, 2.9);
    const b = run("b", "2026-11-01", loop(0.0005), 1440, 2.95);
    const c = run("c", "2026-11-20", loop(), 1470, 2.9);
    const elsewhere = run("x", "2026-11-10", loop(0.05), 1400, 2.9);
    expect(sameRoute(a, b)).toBe(true);
    expect(sameRoute(a, elsewhere)).toBe(false);
    const m = matchedRuns(c, [a, b, c, elsewhere])!;
    expect(m.runs.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(m.previous?.id).toBe("b");
    expect(m.best.id).toBe("b");
    expect(m.rank).toBe(2);
  });

  it("a route run backwards is a different route", () => {
    const a = run("a", "2026-10-01", loop(), 1500, 2.9);
    const back = run("b", "2026-10-02", [...loop()].reverse(), 1500, 2.9);
    expect(sameRoute(a, back)).toBe(false);
  });
});
