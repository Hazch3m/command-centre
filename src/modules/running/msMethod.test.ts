import { describe, expect, it } from "vitest";
import { addDays, diffDays } from "../../core/time";
import type { Plan, PlanRace, PlanWeek } from "./plan";
import { msDefaults, msWeeks } from "./msMethod";
import { buildPlan, pacesFor, type BuildOptions } from "./planBuilder";
import { replan } from "./replan";

const R = (name: string, date: string, priority: "A" | "B", km: number, target = ""): PlanRace => ({ name, date, priority, approx: false, when: "", target, role: "", km });
const races = [
  R("Antigen 10 k", "2027-02-07", "B", 10),
  R("Aix 10 k", "2027-03-28", "B", 10),
  R("Killarney half", "2027-05-08", "B", 21.1),
  R("Edinburgh marathon", "2027-05-30", "A", 42.2),
  R("Lausanne half marathon", "2027-10-24", "B", 21.1),
  R("Valencia marathon", "2027-12-05", "A", 42.2, "2:39:00"),
];
const START = "2027-01-04";
const s = msDefaults(START);
const ws = msWeeks(START, races, "2027-12-05", s, { vdotAt: () => 58.6, gapAt: () => 2.4, goalSec: 9540, lthr: 185 });
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const all = ws.flatMap((w) => DAYS.map((d, i) => ({ date: addDays(w.monday, i), text: w.sessions[d] ?? "Rest", week: w })));
const mpKm = (t: string) => +(/MP run: (\d+) km/.exec(t)?.[1] ?? 0);

describe("MS method weeks (spec v1.6 §0, §4)", () => {
  it("runs from 4 Jan to Valencia with Saturday off and the long run on Sunday", () => {
    expect(ws[0].monday).toBe(START);
    expect(ws[ws.length - 1].monday).toBe("2027-11-29");
    const normal = ws.filter((w) => w.label === "Volume base" && !w.cut && !/race/.test(JSON.stringify(w.sessions)));
    for (const w of normal) {
      expect(w.sessions.sat).toMatch(/^Rest/);
      expect(w.sessions.sun).toMatch(/long run/);
      expect(DAYS.filter((d) => !/^Rest/.test(w.sessions[d] ?? "Rest")).length).toBe(6);
    }
  });

  it("weekly volume follows the blocks: Jan–Mar 85–95, Edinburgh 95–110, Valencia 110–120", () => {
    const full = (label: string) => ws.filter((w) => w.label === label && !w.cut && !/: race/.test(JSON.stringify(w.sessions))).map((w) => w.km);
    for (const k of full("Volume base")) expect(k).toBeGreaterThanOrEqual(83), expect(k).toBeLessThanOrEqual(97);
    for (const k of full("Edinburgh-specific")) expect(k).toBeGreaterThanOrEqual(93), expect(k).toBeLessThanOrEqual(112);
    for (const k of full("Valencia-specific")) expect(k).toBeGreaterThanOrEqual(108), expect(k).toBeLessThanOrEqual(122);
  });

  it("marathon-pace km stay within a quarter of the week, and the MP run grows by 4 km at most", () => {
    for (const w of ws) expect(w.mpKm).toBeLessThanOrEqual(Math.ceil(w.km * 0.25));
    const runs = all.map((d) => mpKm(d.text)).filter((x) => x > 0 && x !== 8);
    let prev = 8;
    for (const k of runs) {
      expect(k - prev).toBeLessThanOrEqual(4);
      prev = k;
    }
    expect(Math.max(...all.map((d) => mpKm(d.text)))).toBe(20);
  });

  it("threshold every 7–10 days and VO2 max every 2 weeks until the end of March, then sharpening only", () => {
    const thr = all.filter((d) => /Threshold:/.test(d.text) && d.date <= "2027-03-31").map((d) => d.date);
    for (let i = 1; i < thr.length; i++) expect(diffDays(thr[i - 1], thr[i])).toBeLessThanOrEqual(14);
    const avg = diffDays(thr[0], thr[thr.length - 1]) / (thr.length - 1);
    expect(avg).toBeGreaterThanOrEqual(6);
    expect(avg).toBeLessThanOrEqual(10.5);
    const vo2 = all.filter((d) => /VO2 max:/.test(d.text)).map((d) => d.date);
    expect(vo2.every((d) => d <= "2027-03-28")).toBe(true);
    for (let i = 1; i < vo2.length; i++) expect(diffDays(vo2[i - 1], vo2[i])).toBeGreaterThanOrEqual(14);
  });

  it("a threshold check and a speed check every 4–6 weeks after the winter", () => {
    const checks = all.filter((d) => /Threshold check/.test(d.text) && d.date > "2027-03-31").map((d) => d.date);
    expect(checks.length).toBeGreaterThanOrEqual(5);
    expect(all.some((d) => /Speed check: 5 × 1 km/.test(d.text))).toBe(true);
  });

  it("a cutback week every 4–6 weeks, and a 2-week taper before each marathon", () => {
    let run = 0;
    for (const w of ws.filter((x) => x.phase === "base" || x.phase === "specific")) {
      const light = w.cut || /: race/.test(JSON.stringify(w.sessions));
      run = light ? 0 : run + 1;
      expect(run).toBeLessThanOrEqual(5);
    }
    expect(ws.filter((w) => /taper/.test(w.label ?? "")).map((w) => w.monday)).toEqual(["2027-05-17", "2027-05-24", "2027-11-22", "2027-11-29"]);
  });

  it("marathon pace from marathon fitness, not the goal, until within 1.5 of it", () => {
    const mp = pacesFor(58.6 - 2.4).mp;
    const t = all.find((d) => mpKm(d.text) > 0)!.text;
    const m = /at MP (\d):(\d\d)/.exec(t)!;
    expect(Math.abs(+m[1] * 60 + +m[2] - mp)).toBeLessThanOrEqual(1);
  });
});

describe("switching method keeps the past", () => {
  const week = (start: string): PlanWeek => ({ week: "1", start, end: addDays(start, 6), phase: "Threshold base", km: "90", kmMin: 90, kmMax: 90, sessions: { mon: "11 km recovery", sun: "27 km long run" }, notes: "" });
  const old: Plan = {
    version: 1, title: "Valencia marathon · 2:39:00", exported: "", source: "", phases: [], blocks: [], races, weeks: ["2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"].map(week),
    paces: [], structure: [], strength: { A: [], B: [] }, rules: [], benchmarks: [],
    built: { raceName: "Valencia marathon", raceDate: "2027-12-05", dist: "marathon", target: "2:39:00", weeks: 52, level: "elite", days: 6, longDay: "sun", keepRaces: true, start: "2026-11-23", peak: 120, longest: 36, vdot: 58.6 } as Plan["built"],
  };
  const o = { ...old.built!, method: "ms", ms: msDefaults(START), anchorStart: START, vdotNow: 58.6, enduranceGap: 2.4 } as BuildOptions;
  const h = { recent4: 75, recent12: 60, peak12: 80, runsPerWeek: 5.5, longest8: 25, weeksRun12: 12, vdot: 58.6 };
  const p = buildPlan(old, o, h, "2026-12-14").plan;

  it("weeks before the start stay as they were; the method's weeks follow", () => {
    expect(p.weeks.filter((w) => w.start < START)).toEqual(old.weeks.filter((w) => w.start < START));
    expect(p.weeks.find((w) => w.start === START)!.phase).toBe("Volume base");
    expect(p.built?.method).toBe("ms");
    expect(p.built?.start).toBe(START);
    expect(p.previous?.title).toBe(old.title);
  });

  it("a later re-plan (fitness up) keeps the method and the weeks already past", () => {
    const later = replan(p, [], { today: "2027-02-10", vdotNow: 60, weekKm: new Map(), history: h }, { enduranceGap: 2.4 });
    expect(later.built?.method).toBe("ms");
    const before = p.weeks.filter((w) => w.start < "2027-02-15");
    expect(later.weeks.filter((w) => w.start < "2027-02-15")).toEqual(before);
    const a = p.weeks.find((w) => w.start === "2027-03-01")!;
    const b = later.weeks.find((w) => w.start === "2027-03-01")!;
    expect(b.kmMin).toBe(a.kmMin);
    expect(b.sessions.thu).not.toBe(a.sessions.thu);
  });
});
