import { describe, expect, it } from "vitest";
import { addDays } from "../../core/time";
import type { Plan, PlanWeek } from "./plan";
import { blockText, freezeWeeks, judgeKeys, overlayFrozen, summarizeBlock, syncVersions, versionLabel, EMPTY_HISTORY, type PlanHistory } from "./planHistory";
import { adherence, builds, currentBuild, daysCsv, rolling, streaks, weeklyHistory, weeksCsv } from "./historyStats";
import { forecastWeek } from "./forecast";
import type { Run } from "./strava";

const week = (start: string, phase: string, sessions: PlanWeek["sessions"], km: number): PlanWeek => ({ week: "1", start, end: addDays(start, 6), phase, km: String(km), kmMin: km, kmMax: km, sessions, notes: "" });
const plan = (weeks: PlanWeek[], over: Partial<Plan> = {}): Plan => ({
  version: 1,
  title: "Valencia marathon · 2:39:00",
  exported: "2026-11-23",
  source: "",
  phases: [],
  blocks: [],
  races: [],
  weeks,
  paces: [],
  structure: [],
  strength: { A: [], B: [] },
  rules: [],
  benchmarks: [],
  ...over,
});
const std = {
  mon: "11 km with 3 km warm-up, VO2 max: 5 × 4 min at 3:30–3:34, 2:30 jog, 2 km cool-down",
  tue: "12 km easy",
  wed: "Rest",
  thu: "14 km with 3 km warm-up, Threshold: 2 × 15 min at 3:46–3:50, 3 min jog, 2 km cool-down",
  fri: "10 km easy",
  sat: "Rest",
  sun: "24 km long run",
};
let id = 0;
const run = (date: string, km: number, name = "Run"): Run => ({ id: `r${id++}`, date, start_local: `${date}T08:00`, name, sport: "Run", distance: km * 1000, moving_time: km * 300, elapsed_time: km * 300, elevation: 0, avg_hr: 140, max_hr: 160, workout_type: null, polyline: null, gear_id: null });

describe("plan versions", () => {
  it("the plan you have becomes v1; a plan built anew closes it and starts v2, which the label says", () => {
    const p1 = plan([week("2026-11-09", "Base", std, 60)], { built: { start: "2026-11-09" } as unknown as Plan["built"] });
    const a = syncVersions(EMPTY_HISTORY, p1, "2026-11-16");
    expect(a.versions).toHaveLength(1);
    expect(a.versions[0]).toMatchObject({ n: 1, method: "standard", start: "2026-11-09", end: null });
    expect(versionLabel(a.versions[0])).toBe("v1 standard (from Nov 2026)");
    const p2 = plan(p1.weeks, { built: { start: "2027-01-04", method: "ms" } as unknown as Plan["built"] });
    const b = syncVersions({ ...EMPTY_HISTORY, versions: a.versions }, p2, "2027-01-04");
    expect(b.closed?.n).toBe(1);
    expect(b.versions[0].end).toBe("2027-01-03");
    expect(versionLabel(b.versions[0])).toBe("v1 standard (Nov 2026–Jan 2027)");
    expect(versionLabel(b.versions[1])).toBe("v2 MS method (from Jan 2027)");
    // The same plan again changes nothing.
    expect(syncVersions({ ...EMPTY_HISTORY, versions: b.versions }, p2, "2027-01-11").closed).toBeNull();
  });
});

describe("frozen weeks", () => {
  const weeks = [week("2026-11-30", "Rebuild and sharpen", std, 71), week("2026-12-07", "Rebuild and sharpen", std, 71), week("2026-12-14", "Rebuild and sharpen", std, 71)];
  const p = plan(weeks);
  const runs = [run("2026-11-30", 11, "VO2 max 5×4 min"), run("2026-12-01", 12), run("2026-12-03", 14, "Threshold 2×15 min"), run("2026-12-04", 10), run("2026-12-06", 24, "Long 24 km")];
  const h0: PlanHistory = { ...EMPTY_HISTORY, versions: [{ n: 1, method: "standard", title: p.title, start: "2026-11-30", end: null, key: "x" }] };

  it("freezes a week once it's over and its Monday has passed, not before", () => {
    expect(freezeWeeks(h0, p, runs, undefined, "2026-12-07").added).toEqual([]);
    expect(freezeWeeks(h0, p, runs, undefined, "2026-12-08").added).toEqual(["2026-11-30"]);
  });

  it("keeps a frozen week exactly as planned when paces, fitness or method change later", () => {
    const { history } = freezeWeeks(h0, p, runs, undefined, "2026-12-15");
    expect(Object.keys(history.weeks)).toEqual(["2026-11-30", "2026-12-07"]);
    const w = history.weeks["2026-11-30"];
    expect(w.plannedKm).toBe(71);
    expect(w.doneKm).toBe(71);
    expect(w.keys.map((k) => k.status)).toEqual(["done", "done", "done"]);
    // The plan is rewritten: faster paces, another method. History doesn't move.
    const rewritten = plan(weeks.map((x) => ({ ...x, km: "100", sessions: { ...x.sessions, thu: "20 km with 14 km at MP 3:58–4:02" } })));
    const again = freezeWeeks(history, rewritten, runs, undefined, "2026-12-30");
    expect(again.history.weeks["2026-11-30"]).toEqual(w);
    const shown = forecastWeek(overlayFrozen(rewritten, again.history), "2026-11-30", runs, new Map([["2026-12-03", "Rest"]]));
    expect(shown.days[3].text).toMatch(/Threshold: 2 × 15 min at 3:46–3:50/);
    expect(shown.plannedKm).toBe(71);
  });

  it("counts a session run on another day, and one cut short", () => {
    const days = [
      { date: "2026-12-07", text: std.mon, kind: "key", km: 11, runs: [run("2026-12-07", 12, "VO2 max 5×4 min")] },
      { date: "2026-12-09", text: "15 km easy", kind: "easy", km: 15, runs: [run("2026-12-09", 14, "Threshold 2×15 min")] },
      { date: "2026-12-10", text: std.thu, kind: "key", km: 14, runs: [run("2026-12-10", 15, "Easy")] },
      { date: "2026-12-13", text: "24 km long run", kind: "long", km: 24, runs: [run("2026-12-13", 12, "Long run")] },
    ];
    const k = judgeKeys(days);
    expect(k.find((x) => x.type === "threshold")).toMatchObject({ status: "done" });
    const long = k.find((x) => x.type === "long")!;
    expect(long.status).toBe("short");
    const moved = judgeKeys([days[1], { ...days[2], runs: [] }]);
    expect(moved[0]).toMatchObject({ type: "threshold", status: "done", ranOn: "2026-12-09" });
  });
});

describe("history across plans", () => {
  // Weekly km from the runner's history (Pacelife), 19 Oct to 7 Dec 2026.
  const kms: [string, number][] = [
    ["2026-10-12", 31.1],
    ["2026-10-19", 64.8],
    ["2026-10-26", 2],
    ["2026-11-02", 43.2],
    ["2026-11-09", 61.4],
    ["2026-11-16", 69.3],
    ["2026-11-23", 70.1],
    ["2026-11-30", 75.4],
    ["2026-12-07", 80],
  ];
  const runs = kms.flatMap(([m, km]) => [run(m, km / 2), run(addDays(m, 3), km / 2)]);
  const ws = weeklyHistory(runs, EMPTY_HISTORY, "2026-12-07");

  it("the current build runs from 2 Nov: 43 → 61 → 69 → 70 → 75 → 80", () => {
    const b = currentBuild(ws)!;
    expect(b.start).toBe("2026-11-02");
    expect(b.km).toEqual([43, 61, 69, 70, 75, 80]);
    expect(builds(ws).length).toBe(2);
  });

  it("streaks and rolling averages", () => {
    const s = streaks(ws);
    expect(s.km50.now).toBe(5);
    expect(s.km50.since).toBe("2026-11-09");
    expect(rolling(ws, 4)).toBe(73.7);
    expect(rolling(ws, 52)).toBeCloseTo(497.3 / 52, 1);
  });

  it("a block summary reads the way the spec's example does", () => {
    const fw = (start: string, done: number) => ({ start, version: 1, phase: "Rebuild and sharpen", plannedKm: 70, doneKm: done, runs: 5, days: [], frozenAt: "", keys: [
      { date: start, type: "vo2" as const, plannedKm: 11, status: "done" as const },
      { date: addDays(start, 3), type: "threshold" as const, plannedKm: 14, status: start === "2026-11-23" ? ("short" as const) : ("done" as const) },
      { date: addDays(start, 6), type: "long" as const, plannedKm: 24, status: "done" as const },
    ] });
    const s = summarizeBlock("Rebuild and sharpen", [fw("2026-11-23", 70.1), fw("2026-11-30", 75.4), fw("2026-12-07", 80)], (d) => (d < "2026-12-01" ? 57.7 : 59.8), []);
    expect(s.text).toBe("Rebuild and sharpen, 23 Nov – 13 Dec 2026: 226 km in 3 weeks, every key session done except one cut short, fitness 57.7 → 59.8.");
    expect(blockText({ ...s, keyShort: 0, keyDone: s.keyPlanned })).toMatch(/every key session done, fitness/);
    expect(adherence("v1", [fw("2026-11-23", 70.1), fw("2026-11-30", 75.4)])).toMatchObject({ kmPct: 100, keyPct: 75, longPct: 100 });
  });

  it("exports every week and every planned day as CSV", () => {
    const head = weeksCsv(ws, EMPTY_HISTORY).split("\n");
    expect(head[0]).toMatch(/^week_starting,plan_version,phase,planned_km,done_km/);
    expect(head.length).toBe(ws.length + 2);
    expect(daysCsv(EMPTY_HISTORY).split("\n")[0]).toMatch(/^date,plan_version/);
  });
});
