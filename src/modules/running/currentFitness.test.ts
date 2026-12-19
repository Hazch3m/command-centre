import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import { assess, enduranceGap, gatherEvidence, judgeSession, lowWeeks, repsOf, setFitness, type FitnessState } from "./currentFitness";
import { harryPlan } from "./valenciaRegression.test";
import { pacesFor } from "./planBuilder";
import { replan, repaceText } from "./replan";
import type { RaceRow } from "./stats";
import type { Run, RunDetail } from "./strava";
import { predictTime } from "./vo2";

// Spec addendum v1.3 §6, with this runner's sessions: LTHR 185, max HR 199, fitness 56.3 since the Presinge 10k.
type Lap = NonNullable<RunDetail["laps"]>[number];
const lap = (m: number, s: number, hr: number | null): Lap => ({ distance: m, moving_time: s, speed: m / s, hr });
const easyLaps = (n: number, hr = 140) => Array.from({ length: n }, () => lap(1000, 290, hr));
const run = (id: string, date: string, laps: Lap[] = easyLaps(10)): Run =>
  ({
    id,
    date,
    start_local: date + "T07:00:00",
    name: id,
    sport: "Run",
    distance: laps.reduce((a, l) => a + l.distance, 0),
    moving_time: laps.reduce((a, l) => a + l.moving_time, 0),
    elapsed_time: laps.reduce((a, l) => a + l.moving_time, 0),
    elevation: 0,
    avg_hr: 150,
    max_hr: 185,
    workout_type: null,
    polyline: null,
    gear_id: null,
  }) as Run;

// 3 Dec: threshold 5 × 6 min at 3:46–3:48, last rep ending at 184.
const thresholdLaps = (secPerKm = 227, lastHr = 184, reps = 5) => [
  ...easyLaps(3),
  ...Array.from({ length: reps }, (_, i) => [lap((360 / secPerKm) * 1000, 360, 176 + (i * (lastHr - 176)) / Math.max(1, reps - 1)), lap(170, 60, 150)]).flat(),
  ...easyLaps(2),
];
// 23 Nov: 5 × 1 km at 3:27–3:29, 2 min jog, last rep 181.
const kmLaps = [...easyLaps(3), ...Array.from({ length: 5 }, (_, i) => [lap(1000, 207 + (i % 3), 170 + i * 2.75), lap(400, 120, 150)]).flat(), ...easyLaps(2)];
// 30 Nov: 30/15s at 3:11–3:15.
const shortLaps = [...easyLaps(3), ...Array.from({ length: 20 }, () => [lap(155, 30, 175), lap(60, 15, 165)]).flat(), ...easyLaps(2)];

const planned: Record<string, string> = {
  "2026-12-03": "14 km with 3 km warm-up, Threshold: 5 × 6 min at 3:48–3:52, 1 min jog, 2 km cool-down",
  "2026-11-23": "12 km with 3 km warm-up, VO2 max: 5 × 1 km at 3:28–3:32, 2 min jog, 2 km cool-down",
  "2026-11-30": "12 km with 3 km warm-up, VO2 max: 30/15s: 3 sets of 10 × 30 s at 3:14–3:18, 15 s jog",
};
// Five runs a week for twenty weeks, so no layoff; then the sessions.
const background = Array.from({ length: 140 }, (_, i) => addDays("2026-07-20", i))
  .filter((d, i) => i % 7 !== 2 && i % 7 !== 5 && !(d in planned))
  .map((d) => run("e" + d, d));
const sessions = [run("thr", "2026-12-03", thresholdLaps()), run("k1", "2026-11-23", kmLaps), run("s30", "2026-11-30", shortLaps)];
const runs = [...background, ...sessions];
const details = new Map<string, RunDetail>(sessions.map((r, i) => [r.id, { splits: [], bestEfforts: [], laps: [thresholdLaps(), kmLaps, shortLaps][i] }]));
const lausanne: RaceRow = { id: "laus", name: "Lausanne marathon", date: "2026-10-25", km: 42.2, time: Math.round(predictTime(42195, 53.6)), equiv: 0 };
const stale: FitnessState = { vdot: 56.3, setOn: "2026-03-15", kind: "race", sources: ["Presinge 10k"], history: [{ date: "2026-03-15", vdot: 56.3, kind: "race", why: "Presinge 10k" }] };
const ev = (today: string, races: RaceRow[] = [lausanne], rs = runs) => gatherEvidence({ runs: rs, details, races, flagged: new Set(), lthr: 185, planned: (d) => planned[d] ?? null, today });

describe("current fitness (spec v1.3)", () => {
  it("the 3 Dec threshold and 23 Nov 5 × 1 km qualify; the 30/15s don't; the marathon doesn't count", () => {
    const e = ev("2026-12-04");
    expect(e.map((x) => `${x.kind}:${x.runId}`)).toEqual(["vo2:k1", "threshold:thr"]);
    const thr = e.find((x) => x.kind === "threshold")!;
    // 88% of VO2 max at 3:47: about 57.8 (a lower bound).
    expect(thr.vdot).toBeGreaterThan(57.5);
    expect(thr.vdot).toBeLessThan(58.7);
    expect(e.find((x) => x.kind === "vo2")!.vdot).toBeGreaterThan(58.5);
  });

  it("asks to update from 56.3 to 58.6–59.0 (the old value is stale, so the jump is allowed on confirmation)", () => {
    const a = assess({ state: stale, evidence: ev("2026-12-04"), runs, today: "2026-12-04", lthr: 185 });
    expect(a.mode).toBe("ask");
    expect(a.proposed!).toBeGreaterThanOrEqual(58.6);
    expect(a.proposed!).toBeLessThanOrEqual(59.0);
    expect(a.why).toMatch(/3 Dec threshold|23 Nov/);
  });

  it("after confirming: threshold about 3:44–3:47, 5k pace 3:25–3:29, marathon pace from marathon fitness (not the 3:46 goal)", () => {
    const a = assess({ state: stale, evidence: ev("2026-12-04"), runs, today: "2026-12-04", lthr: 185 });
    const v = setFitness(stale, a.proposed!, "2026-12-04", "threshold", a.why!).vdot;
    const p = pacesFor(v);
    // (v1.4: threshold calibrated so 3:47 says 58.6; at 58.6–59.0 that's about 3:45–3:47.)
    expect(p.threshold).toBeGreaterThanOrEqual(222);
    expect(p.threshold).toBeLessThanOrEqual(227.5);
    expect(p.fivek).toBeGreaterThanOrEqual(205);
    expect(p.fivek).toBeLessThanOrEqual(209);
    const gap = enduranceGap([lausanne], runs, "2026-12-04", () => 56.5)!;
    expect(gap.gap).toBeCloseTo(2.9, 1);
    const mp = pacesFor(v - gap.gap).mp;
    expect(mp).toBeGreaterThanOrEqual(240);
    expect(mp).toBeLessThanOrEqual(248);
  });

  it("a 17:10 5k on 19 Dec sets about 59.5 by itself, with no confirmation", () => {
    const state = setFitness(stale, 58.8, "2026-12-04", "threshold", "sessions");
    const fiveK: RaceRow = { id: "5k", name: "5k", date: "2026-12-19", km: 5, time: 1030, equiv: 0 };
    const rs = [...runs, run("5k", "2026-12-19", [lap(5000, 1030, 180)])];
    const a = assess({ state, evidence: ev("2026-12-20", [lausanne, fiveK], rs), runs: rs, today: "2026-12-20", lthr: 185 });
    expect(a.mode).toBe("auto");
    expect(a.kind).toBe("race");
    expect(a.proposed!).toBeGreaterThan(59.3);
    expect(a.proposed!).toBeLessThan(59.7);
  });

  it("a 30/15 session never moves it", () => {
    expect(judgeSession(sessions[2], repsOf(shortLaps), 185, planned["2026-11-30"])).toBeNull();
  });

  it("three weeks with 0–1 runs: −0.5 from the third", () => {
    const rs = [...runs.filter((r) => r.date < "2026-12-07"), run("x", "2026-12-15")];
    expect(lowWeeks(rs, "2026-12-29")).toBe(3);
    const state = setFitness(stale, 58.8, "2026-12-04", "threshold", "sessions");
    const a = assess({ state, evidence: [], runs: rs, today: "2026-12-29", lthr: 185 });
    expect(a.mode).toBe("auto");
    expect(a.kind).toBe("layoff");
    expect(a.proposed).toBeCloseTo(58.3, 5);
  });

  it("two threshold sessions ending at 189 or more at the prescribed pace: suggest −0.5", () => {
    const state = setFitness(stale, 58.8, "2026-12-04", "threshold", "sessions");
    const thresholds = [
      { date: "2026-12-09", cutShort: false, lastHr: 189, pace: 224, prescribed: 225 },
      { date: "2026-12-16", cutShort: false, lastHr: 190, pace: 225, prescribed: 225 },
    ];
    const a = assess({ state, evidence: [], runs, today: "2026-12-17", lthr: 185, thresholds });
    expect(a.down?.to).toBeCloseTo(58.3, 5);
  });

  it("on sessions alone, at most +1.0 in 14 days after a recent change", () => {
    const recent = setFitness(stale, 57.5, "2026-11-28", "manual", "by hand");
    const a = assess({ state: recent, evidence: ev("2026-12-04"), runs, today: "2026-12-04", lthr: 185 });
    expect(a.proposed ?? recent.vdot).toBeLessThanOrEqual(58.5);
  });

  it("ill: no rise for the 7 days", () => {
    const a = assess({ state: { ...stale, illUntil: "2026-12-08" }, evidence: ev("2026-12-04"), runs, today: "2026-12-04", lthr: 185 });
    expect(a.proposed).toBeNull();
    expect(a.frozen).toMatch(/ill/);
  });

  it("the gap shrinks by 0.3 for each 4-week block with a 28 km long run and 70 km a week (0.5 at least)", () => {
    const longs = [run("l1", "2026-11-08", [lap(30000, 9000, 145)]), run("l2", "2026-12-06", [lap(30000, 9000, 145)])];
    // 70 km a week in both blocks: ten 25 km runs in each.
    const vol = [0, 1].flatMap((b) => Array.from({ length: 10 }, (_, i) => run(`v${b}${i}`, addDays(addDays("2026-10-26", 28 * b), i * 2 + 1), [lap(25000, 7500, 140)])));
    const g = enduranceGap([lausanne], [...runs, ...longs, ...vol], "2026-12-30", () => 56.5)!;
    expect(g.blocks).toBe(2);
    expect(g.gap).toBeCloseTo(2.3, 1);
    // A 28 km long run on its own (low volume) doesn't count.
    expect(enduranceGap([lausanne], [...runs, ...longs], "2026-12-30", () => 56.5)!.blocks).toBe(0);
  });

  it("the gap grows by 0.2 for a block with no long run over 22 km (after the recovery block)", () => {
    const g = enduranceGap([lausanne], runs, "2027-01-20", () => 56.5)!;
    expect(g.idle).toBeGreaterThanOrEqual(1);
    expect(g.gap).toBeGreaterThan(2.9);
  });

  it("a hilly marathon is corrected for its climbing before the gap is measured (Lausanne, 324 m: about 2.3–2.5)", () => {
    const lr = { ...run(lausanne.id, lausanne.date, [lap(42320, lausanne.time, 176)]), elevation: 324 };
    const g = enduranceGap([lausanne], [...runs, lr], "2026-12-04", () => 56.5)!;
    expect(g.hillSec).toBeGreaterThanOrEqual(60);
    expect(g.hillSec).toBeLessThanOrEqual(120);
    expect(g.gap).toBeGreaterThanOrEqual(2.2);
    expect(g.gap).toBeLessThanOrEqual(2.6);
  });

  it("a hard 42 km run counts as a marathon even when it isn't on the race list", () => {
    const lr = { ...run("lz", "2026-10-25", [lap(42320, 10757, 176)]), elevation: 324, elapsed_time: 10757, avg_hr: 176 };
    const g = enduranceGap([], [...runs, lr], "2026-12-04", () => 56.5, 2.9, { hrMax: 199 })!;
    expect(g.date).toBe("2026-10-25");
    expect(g.gap).toBeGreaterThanOrEqual(2.2);
    expect(g.gap).toBeLessThanOrEqual(2.6);
  });
});

describe("re-planning on current fitness", () => {
  const base = harryPlan().plan;
  const today = "2027-01-12";
  const weekKm = new Map(base.weeks.filter((w) => w.start < "2027-01-11").map((w) => [w.start, w.kmMin ?? 0]));
  const H = { recent4: 40, recent12: 43, peak12: 61, runsPerWeek: 5, longest8: 21, weeksRun12: 12, vdot: 57 };
  it("re-anchors the curve on the new fitness from the first changeable week, rising from there", () => {
    const n = replan(base, [], { today, vdotNow: 59, weekKm, history: H }, { enduranceGap: 2.9 });
    const w = n.weeks.find((x) => x.start === "2027-01-18")!;
    expect(w.vdot).toBeCloseTo(59, 0);
    const later = n.weeks.filter((x) => x.start > "2027-01-18" && x.vdot != null);
    expect(later[later.length - 1].vdot!).toBeGreaterThanOrEqual(59);
  });
  it("marathon pace in the base weeks comes from marathon fitness, not the goal", () => {
    const n = replan(base, [], { today, vdotNow: 59, weekKm, history: H }, { enduranceGap: 2.9 });
    const mpBase = pacesFor(59 - 2.9).mp;
    const sessionsWithMp = n.weeks.filter((x) => x.start >= "2027-01-18" && x.start < "2027-03-01").flatMap((x) => Object.values(x.sessions)).filter((t) => / at MP (\d):(\d\d)/.test(t ?? ""));
    for (const t of sessionsWithMp) {
      const m = / at MP (\d):(\d\d)/.exec(t!)!;
      expect(+m[1] * 60 + +m[2]).toBeGreaterThanOrEqual(Math.round(mpBase) - 6);
    }
  });
  it("re-paces the rest of this week's sessions", () => {
    const t = repaceText("Threshold: 5 × 6 min at 3:48–3:52, 1 min jog", 56.3, 58.8);
    const m = /at (\d):(\d\d)–(\d):(\d\d), 1 min jog/.exec(t)!;
    // Each pace about 2–4% quicker; the rest of the text as it was.
    expect(228 - (+m[1] * 60 + +m[2])).toBeGreaterThanOrEqual(4);
    expect(228 - (+m[1] * 60 + +m[2])).toBeLessThanOrEqual(10);
    expect(t.startsWith("Threshold: 5 × 6 min at ")).toBe(true);
  });
});

describe("a race supersedes the sessions before it", () => {
  it("no rise proposed from a session older than the race that set fitness", async () => {
    const { assess } = await import("./currentFitness");
    const state = { vdot: 58.7, setOn: "2026-12-19", kind: "race" as const, sources: ["5k"], history: [{ date: "2026-12-19", vdot: 58.7, kind: "race" as const, why: "5k", from: ["race1"] }] };
    const evidence = [
      { runId: "race1", date: "2026-12-19", kind: "race" as const, vdot: 58.7, bound: false, weight: 1, label: "5k (19 Dec)" },
      { runId: "thr", date: "2026-12-10", kind: "threshold" as const, vdot: 60.9, bound: false, weight: 1, label: "10 Dec threshold" },
    ];
    const runs = Array.from({ length: 18 }, (_, i) => ({ id: `e${i}`, date: new Date(Date.parse("2026-12-18T12:00Z") - i * 86400000).toISOString().slice(0, 10), sport: "Run", distance: 10000, moving_time: 3000, avg_hr: 140 }));
    const a = assess({ state, evidence, runs, today: "2026-12-19", health: [], thresholds: [], lthr: 185 } as never);
    expect(a.proposed).toBeNull();
  });
});
