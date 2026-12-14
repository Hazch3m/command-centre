import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import { acuteChronic, blockStats, checkpointResults, decide, fitK, hrAtRef, mpBlock, recoveryOf, signalA, signalB, signalC, signalD, signalE, signalF, signalG, type Checkpoint, type HealthRow, type MpSession, type Recovery } from "./methodCheck";
import type { Run } from "./strava";

const REF = 243; // 4:03/km
const speed = (pace: number) => 1000 / pace;
const mp = (date: string, hr: number, pace = REF, km = 12): MpSession => ({ date, km, hr, speed: speed(pace), hrAtRef: hrAtRef(hr, speed(pace), REF, 50), drift: 2 });
const run = (date: string, km: number, secs: number, race = false): Run => ({ id: date, date, start_local: `${date}T09:00`, name: race ? "Race" : "Run", sport: "Run", distance: km * 1000, moving_time: secs, elapsed_time: secs, elevation: 0, avg_hr: 160, max_hr: 180, workout_type: race ? 1 : null, polyline: null, gear_id: null });
const calm: Recovery = { hrv7: 65, hrvPct: 0, rhr7: 53, rhrUp: 0, sleep7: 7.5, acwr: 1, completion: 95, niggle: null, hrvLowDays: 0, hrvBadDays: 0, rhrHighDays: 0 };

describe("Method check (spec v1.6 §5)", () => {
  it("12 km at 4:03 with HR 172, then 6 weeks later at 4:03 with HR 169: signal A green (−3)", () => {
    const today = "2027-02-22";
    const a = signalA([mp(addDays(today, -42), 172), mp(today, 169)], today, { mpHrAtRef: null, refPace: REF });
    expect(a.light).toBe("green");
    expect(a.trend).toBe("improving");
    expect(a.line).toMatch(/down 3 bpm in 6 weeks, on track/);
  });

  it("heart rate is normalised to the reference pace: slower at the same HR reads worse", () => {
    expect(hrAtRef(170, speed(250), REF, 50)).toBeGreaterThan(170);
    expect(hrAtRef(170, speed(REF), REF, 50)).toBe(170);
  });

  it("threshold checks 3:40, 3:44, 3:45 at HR 185: D amber, and the advice is a VO2 max or fast continuous session every 2 weeks", () => {
    const d = signalD(
      [
        { date: "2027-01-05", pace: 220, hr: 185 },
        { date: "2027-02-09", pace: 224, hr: 185 },
        { date: "2027-03-16", pace: 225, hr: 185 },
      ],
      220,
    );
    expect(d.light).toBe("amber");
    expect(d.line).toMatch(/5 s\/km slower.*VO2 max or fast continuous session every 2 weeks/);
    const flat = { trend: "flat" as const };
    const sig = { A: { ...signalA([], "2027-03-16", { mpHrAtRef: null, refPace: REF }), trend: "improving" as const }, B: { ...signalB([], "2027-03-16", null), trend: "improving" as const }, C: { ...signalC([], "2027-03-16", null), ...flat }, D: d, E: signalE([], null), F: signalF([], "2027-03-16"), G: signalG(calm) };
    const r = decide(sig, calm, { review: false });
    expect(r.verdict).toBe("amber");
    expect(r.actions.map((x) => x.id)).toContain("add-vo2");
  });

  it("HRV 7-day average 58 against a baseline of 65 (−11%) for 14 days: G amber, marathon-pace volume −25%", () => {
    const today = "2027-02-14";
    const health: HealthRow[] = Array.from({ length: 14 }, (_, i) => ({ date: addDays(today, -i), hrv: 58, hrv_week: 58, hrv_status: "balanced", rhr: 53, sleep_secs: 7.2 * 3600 }));
    const r = recoveryOf(health, { hrv7: 65, rhr30: 53 }, today, 1.1, 90, []);
    expect(r.hrvPct).toBe(-11);
    expect(r.hrvLowDays).toBe(14);
    const g = signalG(r);
    expect(g.light).toBe("amber");
    const sig = { A: signalA([], today, { mpHrAtRef: null, refPace: REF }), B: signalB([], today, null), C: signalC([], today, null), D: signalD([], null), E: signalE([], null), F: signalF([], today), G: g };
    const d = decide(sig, r, { review: false });
    expect(d.verdict).toBe("amber");
    expect(d.actions[0].id).toBe("mp-cut");
  });

  it("Killarney 1:19:45 and Edinburgh 2:51: two flags in a row, the method review opens", () => {
    const cps: Checkpoint[] = [
      { name: "Killarney half", date: "2027-05-08", km: 21.0975, expected: 4680, flag: 4770 },
      { name: "Edinburgh marathon", date: "2027-05-30", km: 42.195, expected: 9960, flag: 10200 },
    ];
    const runs = [run("2027-05-08", 21.0975, 4785, true), run("2027-05-30", 42.195, 10260, true)];
    const res = checkpointResults(cps, runs, 60);
    expect(res.map((r) => r.flagged)).toEqual([true, true]);
    const f = signalF(res, "2027-05-31");
    expect(f.review).toBe(true);
    expect(f.light).toBe("red");
    const d = decide({ A: signalA([], "2027-05-31", { mpHrAtRef: null, refPace: REF }), B: signalB([], "2027-05-31", null), C: signalC([], "2027-05-31", null), D: signalD([], null), E: signalE([], null), F: f, G: signalG(calm) }, calm, f);
    expect(d.actions.map((x) => x.id)).toContain("method-review");
    // The half measures the marathon gap: (speed − half VDOT) / 0.45.
    expect(res[0].gap).not.toBeNull();
  });

  it("a ski day (3 h 46 min) counts in the acute load", () => {
    const today = "2027-01-17";
    const runs = [run("2027-01-12", 14, 4200), run("2027-01-14", 16, 4800)].map((r) => ({ ...r, avg_hr: 150 }));
    const ski = [{ date: "2027-01-16", moving_time: 3 * 3600 + 46 * 60, avg_hr: 118 }];
    const hr = { hrMax: 192, hrRest: 45 };
    const without = acuteChronic(runs, [], hr, today);
    const withSki = acuteChronic(runs, ski, hr, today);
    expect(withSki.acute).toBeGreaterThan(without.acute + 50);
  });

  it("two red conditions at once: an easy week", () => {
    const r: Recovery = { ...calm, hrvBadDays: 5, rhrHighDays: 5 };
    const d = decide({ A: signalA([], "2027-02-01", { mpHrAtRef: null, refPace: REF }), B: signalB([], "2027-02-01", null), C: signalC([], "2027-02-01", null), D: signalD([], null), E: signalE([], null), F: signalF([], "2027-02-01"), G: signalG(r) }, r, { review: false });
    expect(d.verdict).toBe("red");
    expect(d.actions[0].id).toBe("easy-week");
  });

  it("finds the steady marathon-pace block in a long run's kilometres and skips its first 2 km", () => {
    const km = (pace: number, hr: number) => ({ distance: 1000, moving_time: pace, hr });
    const segs = [...Array(8)].map(() => km(330, 135)).concat([...Array(10)].map((_, i) => km(244, 165 + i * 0.5)), [km(320, 150)]);
    const b = mpBlock(segs, 245)!;
    expect(b.length).toBe(8);
    const s = blockStats(b)!;
    expect(s.km).toBe(8);
    expect(s.drift).toBeGreaterThan(0);
  });

  it("fits k from the runner's own data, else 5 bpm per 0.1 m/s", () => {
    expect(fitK([])).toBe(50);
    const xs = Array.from({ length: 60 }, (_, i) => ({ speed: 3 + (i % 12) * 0.1, hr: 130 + (i % 12) * 4 }));
    expect(fitK(xs)).toBe(40);
  });
});
