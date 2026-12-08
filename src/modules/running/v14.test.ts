import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import type { FitnessState } from "./currentFitness";
import { computeCurrent, gapShare, projectRace } from "./currentNow";
import { checkPace } from "./paceGuard";
import { pacesFor } from "./planBuilder";
import { replan } from "./replan";
import type { Run, RunDetail } from "./strava";
import { harryPlan } from "./valenciaRegression.test";
import { predictTime, vdot } from "./vo2";

// Spec addendum v1.4 §7, with this runner's numbers (LTHR 185, max HR 199; Lausanne 2:59:17 with 324 m of climbing).

type Lap = NonNullable<RunDetail["laps"]>[number];
const lap = (m: number, s: number, hr: number | null): Lap => ({ distance: m, moving_time: s, speed: m / s, hr });
const easy = (n: number, hr = 135) => Array.from({ length: n }, () => lap(1000, 330, hr));
const run = (id: string, date: string, laps: Lap[], extra: Partial<Run> = {}): Run =>
  ({
    id,
    date,
    start_local: date + "T12:00:00",
    name: id,
    sport: "Run",
    distance: laps.reduce((a, l) => a + l.distance, 0),
    moving_time: laps.reduce((a, l) => a + l.moving_time, 0),
    elapsed_time: laps.reduce((a, l) => a + l.moving_time, 0),
    elevation: 40,
    avg_hr: 150,
    max_hr: 190,
    workout_type: null,
    polyline: null,
    gear_id: null,
    ...extra,
  }) as Run;

const today = "2026-12-08";
// 3 Dec: threshold 5 × 6 min at 3:47, the last rep ending at 184.
const thr = [...easy(3), ...Array.from({ length: 5 }, (_, i) => [lap((360 / 227) * 1000, 360, 176 + i * 2), lap(170, 60, 150)]).flat(), ...easy(2)];
// 23 Nov: 5 × 1 km at 3:29, 2 min jog.
const kms = [...easy(3), ...Array.from({ length: 5 }, (_, i) => [lap(1000, 209, 172 + i * 2), lap(400, 120, 150)]).flat(), ...easy(2)];
// 7 Dec, as the watch recorded it: each 4-min rep a 1 km auto-lap at 3:25–3:31 plus the last 0.15 km, then 2:29 jog.
const rep = (s1: number, hr: number) => [lap(1000, s1, hr), lap(150, 31, hr + 7), lap(400, 149, 158)];
const fours = [...easy(3), ...rep(208, 175), ...rep(205, 181), ...rep(209, 180), ...rep(211, 179), ...rep(211, 181), ...easy(2)];
// 8 Oct, before Lausanne: threshold 5 × 6 min at 3:53 (about 56.7) (the fitness the gap is measured from).
const thr0 = [...easy(3), ...Array.from({ length: 5 }, (_, i) => [lap((360 / 233) * 1000, 360, 175 + i * 2), lap(170, 60, 150)]).flat(), ...easy(2)];
const lausanne = run("laus", "2026-10-25", [lap(42320, 10757, 176)], { elevation: 324, avg_hr: 176, name: "Lausanne Running" });
// Easy running every other day (so no week looks like a layoff).
const easyRuns = Array.from({ length: 50 }, (_, i) => addDays("2026-09-01", i * 2)).filter((d) => !["2026-10-08", "2026-10-25", "2026-11-23", "2026-12-03", "2026-12-07"].includes(d)).map((d) => run(`e${d}`, d, easy(10)));
const runs = [...easyRuns, run("t0", "2026-10-08", thr0), lausanne, run("k", "2026-11-23", kms), run("t", "2026-12-03", thr), run("f", "2026-12-07", fours)];
const LAPS: Record<string, Lap[]> = { t0: thr0, k: kms, t: thr, f: fours, laus: [lap(42320, 10757, 176)] };
const details = new Map<string, RunDetail>(runs.map((r) => [r.id, { id: r.id, splits: [], laps: LAPS[r.id] ?? easy(10) } as unknown as RunDetail]));
const planned: Record<string, string> = {
  "2026-10-08": "14 km with 3 km warm-up, Threshold: 5 × 6 min at 3:53–3:57, 1 min jog, 2 km cool-down",
  "2026-11-23": "11 km with 3 km warm-up, VO2 max: 5 × 1 km at 3:29–3:33, 2 min jog, 2 km cool-down",
  "2026-12-03": "14 km with 3 km warm-up, Threshold: 5 × 6 min at 3:47–3:51, 1 min jog, 2 km cool-down",
  "2026-12-07": "12 km with 3 km warm-up, VO2 max: 5 × 4 min at 3:30–3:34, 2:30 jog, 2 km cool-down",
};
const plan = (() => {
  const p = harryPlan().plan;
  // The plan's text on those days (as the overrides would have it).
  return p;
})();
const overrides = new Map(Object.entries(planned));
const stored: FitnessState = { vdot: 58.6, setOn: "2026-11-23", kind: "start", sources: ["the fitness your plan was built on"], history: [{ date: "2026-11-23", vdot: 58.6, kind: "start", why: "start" }] };
const now = computeCurrent(plan, runs, details, { stored, flags: {}, lthr: 185, hrMax: 199, health: [], overrides }, today);

describe("v1.4 §1: one fitness number, from races and sessions", () => {
  it("comes from the three sessions (no Garmin, no marathon-day estimate): about 58.7–59", () => {
    // The spec expects 59.3–59.5. By its own conversion rules the sessions give less: each is a lower bound, and
    // the best, 7 Dec (reps averaging 3:28.3 with the short lap at each rep's end), is 58.7–58.8 at 5k-pace
    // equivalence; 3 Dec's 3:47 threshold is 58.6, 23 Nov's 5 × 1 km 58.5.
    expect(now.speed).toBeGreaterThanOrEqual(58.6);
    expect(now.speed).toBeLessThanOrEqual(59.6);
    expect(now.sources.join(" ")).toMatch(/7 Dec|5×/);
  });
  it("the marathon never counts towards it: it measures the endurance gap (hill-corrected, about 2.3–2.6)", () => {
    expect(now.evidence.some((e) => e.runId === "laus")).toBe(false);
    expect(now.gap?.hillSec).toBeGreaterThanOrEqual(60);
    expect(now.gapNow).toBeGreaterThanOrEqual(2.2);
    expect(now.gapNow).toBeLessThanOrEqual(2.8);
  });
});

describe("v1.4 §2–3: predictions from fitness less each distance's share of the gap", () => {
  const at = (m: number, v = 59.4, gap = 2.4) => predictTime(m, v - gap * gapShare(m));
  it("at 59.4 with a 2.4 gap: 5k about 17:10, 10k about 35:50, half about 1:19:50, marathon about 2:51", () => {
    expect(at(5000)).toBeGreaterThanOrEqual(17 * 60);
    expect(at(5000)).toBeLessThanOrEqual(17 * 60 + 20);
    expect(at(10000)).toBeGreaterThanOrEqual(35 * 60 + 35);
    expect(at(10000)).toBeLessThanOrEqual(36 * 60 + 5);
    expect(at(21097.5)).toBeGreaterThanOrEqual(79 * 60 + 20);
    expect(at(21097.5)).toBeLessThanOrEqual(80 * 60 + 20);
    expect(at(42195)).toBeGreaterThanOrEqual(2 * 3600 + 49 * 60);
    expect(at(42195)).toBeLessThanOrEqual(2 * 3600 + 54 * 60);
  });
  it("the marathon is never slower than the last one (2:59) while fitness is higher than it was then", () => {
    expect(at(42195, now.speed, now.gapNow)).toBeLessThan(10757);
  });
  it("race day is never slower than today when race-day fitness is higher (every distance, every race)", () => {
    for (const [m, date] of [
      [5000, "2026-12-19"],
      [10000, "2027-02-07"],
      [21097.5, "2027-05-08"],
      [42195, "2027-05-30"],
    ] as [number, string][]) {
      const p = projectRace(plan, now.speed, now.gapNow, m, date, today);
      expect(p.vdotDay).toBeGreaterThanOrEqual(p.vdotToday);
      expect(p.day).toBeLessThanOrEqual(p.today + 0.5);
      expect(p.range[0]).toBeLessThanOrEqual(p.day);
      expect(p.range[1]).toBeGreaterThanOrEqual(p.day);
    }
  });
});

describe("v1.4 §4: paces from one source, checked", () => {
  it("Tue 8 Dec threshold at 3:34–3:37 fails the check; it's put back on about 3:43–3:47", () => {
    const i = checkPace("14 km with 3 km warm-up, Threshold: 2 × 15 min at 3:34–3:37, 3 min jog, 2 km cool-down", { speed: 59.4, marathon: 57 })!;
    expect(i).not.toBeNull();
    expect(i.zone).toBe("threshold");
    const m = /at (\d):(\d\d)–(\d):(\d\d), 3 min jog/.exec(i.fixed)!;
    expect(+m[1] * 60 + +m[2]).toBeGreaterThanOrEqual(221);
    expect(+m[3] * 60 + +m[4]).toBeLessThanOrEqual(228);
    // The fixed session passes.
    expect(checkPace(i.fixed, { speed: 59.4, marathon: 57 })).toBeNull();
  });
  it("a threshold at its own zone passes", () => {
    const t = Math.round(pacesFor(59.4).threshold);
    const f = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    expect(checkPace(`Threshold: 2 × 15 min at ${f(t - 1)}–${f(t + 2)}, 3 min jog`, { speed: 59.4, marathon: 57 })).toBeNull();
  });
  it("Sun 13 Dec's marathon pace 3:49–3:53 (goal pace, outside the specific block) fails; marathon fitness's is about 4:02–4:06", () => {
    const i = checkPace("24 km long run, last 4 at MP 3:49–3:53", { speed: 59.4, marathon: 57, inSpecific: false, goalMarathonSec: 9540 })!;
    expect(i).not.toBeNull();
    const m = /MP (\d):(\d\d)–(\d):(\d\d)/.exec(i.fixed)!;
    expect(+m[1] * 60 + +m[2]).toBeGreaterThanOrEqual(239);
    expect(+m[3] * 60 + +m[4]).toBeLessThanOrEqual(248);
  });
  it("goal pace only counts in the specific block, once marathon fitness is within 1.5 of the goal", () => {
    const goal = 9540; // 2:39: marathon VDOT about 61.9
    const t = "26 km long run, last 10 at MP 3:43–3:46";
    expect(checkPace(t, { speed: 63, marathon: 60.6, inSpecific: true, goalMarathonSec: goal })).toBeNull();
    expect(checkPace(t, { speed: 63, marathon: 60.6, inSpecific: false, goalMarathonSec: goal })).not.toBeNull();
    expect(checkPace(t, { speed: 61, marathon: 58.6, inSpecific: true, goalMarathonSec: goal })).not.toBeNull();
  });
  it("new plans: marathon pace outside the specific block comes from marathon fitness, even without a measured gap", () => {
    const base = harryPlan().plan;
    const t = "2027-01-12";
    const weekKm = new Map(base.weeks.filter((w) => w.start < "2027-01-11").map((w) => [w.start, w.kmMin ?? 0]));
    const H = { recent4: 60, recent12: 55, peak12: 75, runsPerWeek: 6, longest8: 25, weeksRun12: 12, vdot: 59 };
    const n = replan(base, [], { today: t, vdotNow: 59.4, weekKm, history: H });
    for (const w of n.weeks.filter((x) => x.start >= "2027-01-18" && !/specific|taper/i.test(x.phase) && x.vdot != null)) {
      for (const s of Object.values(w.sessions)) {
        const m = / at MP (\d):(\d\d)/.exec(s ?? "");
        if (!m) continue;
        // Never faster than the pace for this week's fitness less the smallest gap (0.5).
        expect(+m[1] * 60 + +m[2]).toBeGreaterThanOrEqual(Math.round(pacesFor(w.vdot! - 0.5).mp) - 3);
      }
    }
  });
});

describe("v1.4 §5: the plan's goal fitness", () => {
  it("a 2:39 marathon needs marathon VDOT about 61.9; with the gap expected on race day, about 62.5 on the speed scale", () => {
    expect(vdot(42195, 9540)).toBeGreaterThan(61.5);
    expect(vdot(42195, 9540)).toBeLessThan(62.2);
  });
  it("a re-plan stores the end of its re-anchored curve and what the goal needs", () => {
    const base = harryPlan().plan;
    const weekKm = new Map(base.weeks.filter((w) => w.start < "2027-01-11").map((w) => [w.start, w.kmMin ?? 0]));
    const H = { recent4: 60, recent12: 55, peak12: 75, runsPerWeek: 6, longest8: 25, weeksRun12: 12, vdot: 59 };
    const n = replan(base, [], { today: "2027-01-12", vdotNow: 59.4, weekKm, history: H }, { enduranceGap: 2.4 });
    const last = n.weeks.filter((w) => w.vdot != null).pop()!;
    expect(n.built?.vdotEnd).toBeCloseTo(last.vdot!, 0);
    if (n.built?.target && n.built.dist === "marathon") expect(n.built.vdotGoal!).toBeGreaterThan(vdot(42195, 9540) - 1);
  });
});

