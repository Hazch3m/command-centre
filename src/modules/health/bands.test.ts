import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import type { HealthDay } from "./data";
import { hrvMeasure, rhrMeasure, sleepMeasure, summary, measures } from "./bands";

const day = (date: string, o: Partial<HealthDay>): HealthDay => ({ date, vo2: null, hrv: null, hrv_week: null, hrv_status: null, hrv_low: null, hrv_high: null, rhr: null, sleep_secs: null, sleep_score: null, bb_high: null, bb_low: null, bb_now: null, readiness: null, readiness_level: null, readiness_note: null, sleep_end: null, pred_5k: null, pred_10k: null, pred_half: null, pred_marathon: null, ...o });
const T = "2026-12-15";
const days = (n: number, f: (i: number, d: string) => Partial<HealthDay>) => Array.from({ length: n }, (_, i) => day(addDays(T, i - n + 1), f(i, addDays(T, i - n + 1))));

describe("health bands", () => {
  it("HRV against Garmin's normal range: in it good, 10% under watch, further low", () => {
    const rows = days(3, (i) => ({ hrv: [70, 58, 50][i], hrv_low: 62, hrv_high: 84 }));
    const m = hrvMeasure(rows, addDays(T, -29));
    expect(m.points.map((p) => p.status)).toEqual(["good", "watch", "bad"]);
    expect(m.bandText).toMatch(/your normal 62–84 ms/);
    expect(m.verdict).toMatch(/Well under/);
  });
  it("resting HR against your own last 30 days: 6 over is high", () => {
    const rows = days(20, (i) => ({ rhr: i === 19 ? 53 : 47 }));
    const m = rhrMeasure(rows, addDays(T, -29));
    expect(m.latest?.status).toBe("bad");
    expect(m.verdict).toMatch(/6 over your usual/);
    expect(m.bands[m.bands.length - 1]).toMatchObject({ lo: 44, hi: 49, bad: 52 });
  });
  it("sleep: 7 h good, 6:45 watch, 6 h low", () => {
    const rows = days(3, (i) => ({ sleep_secs: [7, 6.75, 6][i] * 3600 }));
    expect(sleepMeasure(rows, addDays(T, -29)).points.map((p) => p.status)).toEqual(["good", "watch", "bad"]);
  });
  it("the morning in a line", () => {
    const rows = days(20, (i) => ({ rhr: i === 19 ? 54 : 47, hrv: i === 19 ? 45 : 70, hrv_low: 62, hrv_high: 84, sleep_secs: 7.5 * 3600 }));
    const s = summary(measures(rows, addDays(T, -29)), T);
    expect(s.status).toBe("bad");
    expect(s.line).toMatch(/hrv and resting heart rate are off/i);
  });
});
