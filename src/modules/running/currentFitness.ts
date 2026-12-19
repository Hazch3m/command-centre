import { addDays, diffDays } from "../../core/time";
import { mondayOf } from "./plan";
import type { RaceRow } from "./stats";
import type { Run, RunDetail } from "./strava";
import { oxygenCost, THRESHOLD_FRACTION, vdot as vdotOf } from "./vo2";

/*
 * Current fitness (spec addendum v1.3): one VDOT that every pace comes from, kept up to date from the evidence,
 * with where it came from and when.
 *
 * Evidence (the highest wins, then the guards):
 *   A. races of 3 km or more: VDOT from distance and time; full weight for 6 weeks, fading to none at 16.
 *      A race you flag (hilly, hot, windy, not all-out) counts only as a lower bound. Marathons don't count here:
 *      they measure the endurance gap instead.
 *   B. threshold sessions: 20 min or more of reps at a steady pace (within 1.5% rep to rep), the last rep's
 *      heart rate at or below your threshold heart rate. That pace is at or slower than threshold, so the VDOT
 *      whose threshold pace it is, is a lower bound.
 *   C. VO2 max sessions: reps of 3–5 min, or 1 km reps with recoveries of 2:30 or less, 15 min of work or more,
 *      within 2%, none cut short. The pace is at or slower than 3k–5k race pace: a 5k-pace VDOT, a lower bound.
 *   D. short intervals (30/15s, 200s, 400s, strides) never count.
 * Guards:
 *   - on session evidence alone it rises at most +1.0 in 14 days (a stale value, unchanged for 14 days or more,
 *     may jump, on confirmation); a race moves it any amount, by itself, with a notice;
 *   - a rise of 0.5 or more from sessions is asked, not applied;
 *   - layoffs: from the third week in a row with fewer than 2 runs, −0.5 a week (−3 at most);
 *   - ill (your flag, or HRV low 3 days or more with resting HR 5 or more above usual): no rise for 7 days;
 *   - two threshold sessions in a row cut short, or ending at threshold HR + 3 or more at the prescribed pace:
 *     suggest −0.5.
 */

export type SourceKind = "race" | "threshold" | "vo2" | "manual" | "layoff" | "start";
export interface Evidence {
  runId: string;
  date: string;
  kind: "race" | "threshold" | "vo2";
  /** The VDOT it supports. */
  vdot: number;
  /** Only a lower bound (sessions, flagged races). */
  bound: boolean;
  /** Races: 1 for six weeks, fading to 0 at sixteen. */
  weight: number;
  /** "3 Dec threshold", "Geneva 10K (19 Dec)". */
  label: string;
  /** Sessions: the reps' average pace, s/km. */
  pace?: number;
}
export interface FitnessChange {
  date: string;
  vdot: number;
  kind: SourceKind;
  why: string;
  /** Evidence it was set from (run ids). */
  from?: string[];
}
export interface FitnessState {
  vdot: number;
  setOn: string;
  kind: SourceKind;
  /** The evidence behind it, in words: "your 3 Dec threshold and 23 Nov 5×1 km". */
  sources: string[];
  history: FitnessChange[];
  /** Ill until (inclusive), when you've said so. */
  illUntil?: string;
  /** A change made by itself (a race, a layoff), to tell you about once. */
  notice?: { text: string; on: string; seen?: boolean };
}

export interface Rep {
  /** Metres and seconds of the rep, its average heart rate, and the recovery after it (seconds). */
  m: number;
  s: number;
  hr: number | null;
  rest: number | null;
}

const pace = (r: { m: number; s: number }) => r.s / (r.m / 1000);
const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * The work in a run, from its watch laps: laps clearly faster than the run's middle pace (10% or more) are work,
 * and touching work laps (a 3 km rep auto-lapped every km) join into one rep. Recoveries are what's between.
 */
export function repsOf(laps: NonNullable<RunDetail["laps"]>): Rep[] {
  const ls = laps.filter((l) => l.distance > 30 && l.moving_time > 5);
  if (ls.length < 2) return [];
  const ps = ls.map((l) => l.moving_time / (l.distance / 1000)).sort((a, b) => a - b);
  const mid = ps[Math.floor(ps.length / 2)];
  const fast = (l: (typeof ls)[number]) => l.moving_time / (l.distance / 1000) <= mid * 0.9 || l.moving_time / (l.distance / 1000) <= ps[0] * 1.04;
  // A run where nearly every lap is "fast" is a steady run, not reps.
  const out: Rep[] = [];
  let cur: Rep | null = null;
  let hrT = 0;
  for (const l of ls) {
    if (fast(l)) {
      if (!cur) {
        cur = { m: 0, s: 0, hr: null, rest: null };
        hrT = 0;
      }
      cur.m += l.distance;
      cur.s += l.moving_time;
      if (l.hr) hrT += l.hr * l.moving_time;
      cur.hr = hrT ? hrT / cur.s : null;
      // The last lap's heart rate is what matters for the last rep: keep the time-weighted average of the rep.
    } else if (cur) {
      out.push(cur);
      cur = null;
      out[out.length - 1].rest = l.moving_time;
    } else if (out.length) {
      out[out.length - 1].rest = (out[out.length - 1].rest ?? 0) + l.moving_time;
    }
  }
  if (cur) out.push(cur);
  // A trailing rep with nothing after has no recovery; recoveries after the last rep are the cool-down.
  if (out.length) out[out.length - 1].rest = null;
  return out.length >= 1 && out.length < ls.length ? out : [];
}

export { THRESHOLD_FRACTION };
/** The VDOT a threshold pace (s/km) implies: the oxygen cost of that pace is the threshold share of VO2 max. */
export function vdotFromThreshold(secPerKm: number): number {
  return oxygenCost(60000 / secPerKm) / THRESHOLD_FRACTION;
}
export interface SessionJudge {
  kind: "threshold" | "vo2";
  vdot: number;
  /** Mean work pace, s/km. */
  pace: number;
  workMin: number;
  /** Last rep's heart rate. */
  lastHr: number | null;
  cutShort: boolean;
  label: string;
}

/**
 * Judge a session from its reps. `planned` is the plan's text for the day, when there is one (it decides
 * threshold or VO2 max when it says); else the rep lengths decide. Null when it doesn't qualify.
 */
export function judgeSession(run: Run, reps: Rep[], lthr: number | null, planned?: string | null): SessionJudge | null {
  if (!reps.length) return null;
  // What the session was, from the plan's text that day or else the run's own name ("Threshold 5×6 min @ 3:47"):
  // a run nothing calls a session isn't judged as one (an easy run with even laps is not a threshold session).
  const txt = planned || run.name || "";
  const said = /30\/15|strides|200 ?m\b|400 ?m\b|× ?30 ?s|× ?20 ?s|× ?45 ?s|× ?1 ?min\b/i.test(txt) ? "short" : /threshold|tempo|cruise/i.test(txt) ? "threshold" : /VO2|5K pace|interval/i.test(txt) ? "vo2" : null;
  if (!said) return null;
  const work = reps.reduce((a, r) => a + r.s, 0);
  const ps = reps.map(pace);
  const avg = reps.reduce((a, r) => a + r.m, 0) > 0 ? work / (reps.reduce((a, r) => a + r.m, 0) / 1000) : 0;
  // Consistency: every rep within the limit of the session's average pace (spec v1.4 counts 7 Dec, reps 3:25–3:31).
  const spread = avg > 0 ? Math.max(...ps.map((p) => Math.abs(p / avg - 1))) : 1;
  const lens = reps.map((r) => r.s).sort((a, b) => a - b);
  const medLen = lens[Math.floor(lens.length / 2)];
  const cutShort = reps.some((r) => r.s < medLen * 0.85);
  const medRep = medLen;
  const kmReps = reps.every((r) => r.m >= 950 && r.m <= 1050);
  // D: short intervals never count.
  if (said === "short" || medRep < 150) return null;
  const kind = said === "threshold" || said === "vo2" ? said : medRep >= 330 || work >= 1500 && reps.length <= 2 ? "threshold" : "vo2";
  const last = reps[reps.length - 1];
  const dateLabel = fmtDay(run.date);
  if (kind === "threshold") {
    if (work < 20 * 60 || spread > 0.015 || cutShort) return null;
    if (last.hr == null || lthr == null || last.hr > lthr) return null;
    return { kind, vdot: vdotFromThreshold(avg), pace: avg, workMin: work / 60, lastHr: last.hr, cutShort, label: `${dateLabel} threshold` };
  }
  const shapeOk = (medRep >= 180 && medRep <= 300) || (kmReps && reps.slice(0, -1).every((r) => r.rest == null || r.rest <= 150));
  if (!shapeOk || work < 15 * 60 || spread > 0.02 || cutShort) return null;
  return { kind, vdot: vdotOf(5000, avg * 5), pace: avg, workMin: work / 60, lastHr: last.hr, cutShort, label: `${dateLabel} ${reps.length}×${kmReps ? "1 km" : `${Math.round(medRep / 60)} min`}` };
}

/** A race's weight: full for 6 weeks, then fading to nothing at 16. */
export const raceWeight = (raceDate: string, today: string) => {
  const w = diffDays(raceDate, today) / 7;
  return w <= 6 ? 1 : w >= 16 ? 0 : 1 - (w - 6) / 10;
};

export interface EvidenceInput {
  runs: Run[];
  details: Map<string, RunDetail>;
  races: RaceRow[];
  /** Races you flagged (hilly, hot, windy, not all-out). */
  flagged: Set<string>;
  lthr: number | null;
  /** The plan's text for a date, if any. */
  planned?: (date: string) => string | null;
  today: string;
}

/** Everything that says something about your fitness now (16 weeks of races, 6 of sessions). */
export function gatherEvidence(x: EvidenceInput): Evidence[] {
  const out: Evidence[] = [];
  const raceIds = new Set(x.races.map((r) => r.id));
  for (const r of x.races) {
    if (r.km < 3 || r.km > 42) continue; // 3 km and up; marathons measure the endurance gap instead
    const w = raceWeight(r.date, x.today);
    if (w <= 0 || r.date > x.today) continue;
    const flagged = x.flagged.has(r.id);
    out.push({ runId: r.id, date: r.date, kind: "race", vdot: vdotOf(r.km * 1000, r.time), bound: flagged, weight: w, label: `${r.name} (${fmtDay(r.date)})` });
  }
  const from = addDays(x.today, -42);
  for (const run of x.runs) {
    if (run.date < from || run.date > x.today || raceIds.has(run.id) || !/run/i.test(run.sport)) continue;
    const d = x.details.get(run.id);
    if (!d?.laps?.length) continue;
    const j = judgeSession(run, repsOf(d.laps), x.lthr, x.planned?.(run.date) ?? null);
    if (j) out.push({ runId: run.id, date: run.date, kind: j.kind, vdot: j.vdot, bound: true, weight: 1, label: j.label, pace: j.pace });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export interface Assessment {
  /** What the evidence says now (before you confirm), and the stored value. */
  now: number;
  proposed: number | null;
  /** A race: applied by itself. Sessions: asked. Layoff: applied by itself. */
  mode: "auto" | "ask" | null;
  kind: SourceKind | null;
  /** The evidence behind the proposal, best first. */
  sources: Evidence[];
  why: string | null;
  /** A suggested drop (two hard-going threshold sessions in a row). */
  down: { to: number; why: string } | null;
  /** No rise allowed (ill). */
  frozen: string | null;
  /**
   * What the evidence supports now, even when the rise is too small to ask about (under 0.5): the one fitness
   * number for predictions (spec v1.4 §1). Capped like a proposal (+1.0 in 14 days on sessions alone).
   */
  supported?: { vdot: number; sources: Evidence[] } | null;
}

export interface AssessInput {
  state: FitnessState;
  evidence: Evidence[];
  runs: Run[];
  today: string;
  /** Daily wellness: HRV status and resting HR. */
  health?: { date: string; hrv_status: string | null; rhr: number | null }[];
  /** Threshold sessions' outcomes, newest last, for the downward check. */
  thresholds?: { date: string; cutShort: boolean; lastHr: number | null; pace: number; prescribed: number | null }[];
  lthr: number | null;
}

/** Weeks in a row (ending last week) with fewer than 2 runs. */
export function lowWeeks(runs: Run[], today: string): number {
  const counts = new Map<string, number>();
  for (const r of runs) if (/run/i.test(r.sport)) counts.set(mondayOf(r.date), (counts.get(mondayOf(r.date)) ?? 0) + 1);
  let n = 0;
  for (let m = addDays(mondayOf(today), -7); n < 30; m = addDays(m, -7)) {
    if ((counts.get(m) ?? 0) >= 2) break;
    n++;
  }
  return n;
}

/** Ill by the numbers: HRV "low" for 3 days or more running, with resting HR 5 or more over its 30-day median. */
export function illByNumbers(health: NonNullable<AssessInput["health"]>, today: string): boolean {
  const recent = health.filter((h) => h.date <= today && h.date > addDays(today, -4)).sort((a, b) => a.date.localeCompare(b.date));
  if (recent.length < 3 || !recent.slice(-3).every((h) => /low|poor/i.test(h.hrv_status ?? ""))) return false;
  const base = health.filter((h) => h.rhr != null && h.date <= addDays(today, -4) && h.date > addDays(today, -34)).map((h) => h.rhr!).sort((a, b) => a - b);
  if (base.length < 7) return false;
  const med = base[Math.floor(base.length / 2)];
  const last = recent[recent.length - 1].rhr;
  return last != null && last >= med + 5;
}

export function assess(x: AssessInput): Assessment {
  const { state, today } = x;
  const now = state.vdot;
  const none: Assessment = { now, proposed: null, mode: null, kind: null, sources: [], why: null, down: null, frozen: null };

  // Ill: freeze.
  const ill = (state.illUntil && state.illUntil >= today) || (x.health && illByNumbers(x.health, today));
  const frozen = ill ? (state.illUntil && state.illUntil >= today ? `You marked yourself ill until ${fmtDay(state.illUntil)}.` : "HRV has been low for 3 days with resting heart rate up: fitness won't rise for 7 days.") : null;

  // Layoffs: from the third low week, −0.5 a week (−3 at most), applied by itself once a week.
  const low = lowWeeks(x.runs, today);
  if (low >= 3) {
    const drop = Math.min(3, 0.5 * (low - 2));
    const lastLayoff = [...state.history].reverse().find((h) => h.kind === "layoff");
    const already = lastLayoff && lastLayoff.date >= addDays(mondayOf(today), -7 * (low - 2)) ? state.history.filter((h) => h.kind === "layoff" && h.date >= addDays(mondayOf(today), -7 * low)).length * 0.5 : 0;
    const more = Math.min(drop - already, 3 - already);
    if (more > 0 && (!lastLayoff || mondayOf(lastLayoff.date) < mondayOf(today)))
      return { ...none, proposed: r1(now - 0.5), mode: "auto", kind: "layoff", why: `${low} weeks in a row with fewer than 2 runs: fitness eases by 0.5 a week from the third.`, frozen };
  }

  // The best evidence: races at their weight (an older race fades into what else you have), sessions as they are.
  const sessions = x.evidence.filter((e) => e.kind !== "race");
  const bestSession = sessions.reduce<Evidence | null>((b, e) => (!b || e.vdot > b.vdot ? e : b), null);
  const floor = bestSession?.vdot ?? now;
  const racesNew = x.evidence.filter((e) => e.kind === "race" && !e.bound && !state.history.some((h) => h.from?.includes(e.runId)) && e.date >= state.setOn);
  // A new race (not flagged, not used yet): it moves fitness any amount, up or down, by itself.
  if (racesNew.length) {
    const r = racesNew[racesNew.length - 1];
    const v = r1(r.vdot);
    if (Math.abs(v - now) >= 0.1) return { ...none, proposed: v, mode: "auto", kind: "race", sources: [r], why: `From ${r.label}.`, frozen };
  }
  // A race that set your fitness supersedes the sessions before it: they can't propose a rise over it.
  const lastRaceRun = [...state.history].reverse().find((h) => h.kind === "race")?.from?.[0];
  const lastRaceDate = lastRaceRun ? (x.evidence.find((e) => e.runId === lastRaceRun)?.date ?? null) : null;
  const cands = x.evidence
    .filter((e) => e.kind === "race" || !lastRaceDate || e.date > lastRaceDate)
    .map((e) => ({ e, v: e.kind === "race" && !e.bound ? e.weight * e.vdot + (1 - e.weight) * floor : e.vdot }));
  const ups = cands.filter((c) => c.v > now).sort((a, b) => b.v - a.v);

  // Down: two threshold sessions in a row going badly.
  const th = (x.thresholds ?? []).slice(-2);
  const hard = (t: (typeof th)[number]) => t.cutShort || (x.lthr != null && t.lastHr != null && t.lastHr >= x.lthr + 3 && (t.prescribed == null || t.pace <= t.prescribed + 2));
  const down = th.length === 2 && th.every(hard) && th[1].date > state.setOn ? { to: r1(now - 0.5), why: `Your last two threshold sessions (${th.map((t) => fmtDay(t.date)).join(", ")}) were ${th.every((t) => t.cutShort) ? "cut short" : "harder than they should be (heart rate past threshold + 3 at the prescribed pace)"}.` } : null;

  if (!ups.length || frozen) return { ...none, down, frozen };
  let target = ups[0].v;
  // +1.0 per 14 days on sessions alone, unless the value is stale (unchanged for 14 days or more).
  const recent = state.history.filter((h) => h.date > addDays(today, -14) && h.kind !== "start");
  if (recent.length) {
    const before = [...state.history].reverse().find((h) => h.date <= addDays(today, -14))?.vdot ?? recent[0].vdot;
    target = Math.min(target, before + 1);
  }
  target = r1(target);
  const used = ups.filter((c) => c.v >= target - 0.5).map((c) => c.e);
  const supported = { vdot: target, sources: used.slice(0, 3) };
  if (target - now < 0.5) return { ...none, down, frozen, supported };
  return { now, proposed: target, mode: "ask", kind: used[0]?.kind ?? "threshold", sources: used.slice(0, 3), why: `From ${joinLabels(used)}.`, down, frozen, supported };
}

export function joinLabels(es: Evidence[]): string {
  const ls = es.slice(0, 3).map((e) => `your ${e.label}`);
  return ls.length <= 1 ? ls.join("") : `${ls.slice(0, -1).join(", ")} and ${ls[ls.length - 1]}`;
}

/** Set a new value: the state after it, with the change in its history. */
export function setFitness(state: FitnessState, vdot: number, today: string, kind: SourceKind, why: string, from: Evidence[] = []): FitnessState {
  return {
    ...state,
    vdot: r1(vdot),
    setOn: today,
    kind,
    sources: from.length ? from.map((e) => e.label) : [why],
    history: [...state.history, { date: today, vdot: r1(vdot), kind, why, from: from.map((e) => e.runId) }].slice(-60),
  };
}

/* ---- The endurance gap (marathon fitness) ---- */

export interface Gap {
  /** VDOT points between your short-race fitness and your marathon. */
  gap: number;
  measured: number;
  race: string;
  date: string;
  /** 4-week blocks since that built durability (a long run of 28 km or more and 70 km a week or more). */
  blocks: number;
  /** 4-week blocks since with no long run over 22 km (the first, recovery, block aside). */
  idle: number;
  /** Seconds taken off the marathon for its climbing before measuring. */
  hillSec: number;
}

/** Seconds a marathon's climbing cost: about 0.3 s a metre (Lausanne's 324 m: about a minute and a half). */
export const hillSeconds = (gainM: number | null | undefined) => Math.max(0, (gainM ?? 0) - 60) * 0.3;

/**
 * The endurance gap (spec v1.3 §4, v1.4 §3), measured at your last marathon: your short-race fitness then less
 * the marathon's VDOT, the marathon first corrected for its climbing. A marathon is a race of 42 km or more, or a
 * run of 41.8–43.2 km run hard (average heart rate 82% of max or more). Since then: 0.3 off for each 4-week block
 * with a long run of 28 km or more and 70 km a week or more, 0.2 on for each block with no long run over 22 km
 * (not counting the first block, the recovery), never below 0.5.
 */
export function enduranceGap(
  races: RaceRow[],
  runs: Run[],
  today: string,
  fitnessAt: (date: string) => number | null,
  fallback = 2.9,
  opts: { hrMax?: number | null } = {},
): Gap | null {
  const hard = runs
    .filter((r) => r.date <= today && r.distance >= 41800 && r.distance <= 43200 && r.avg_hr != null && opts.hrMax && r.avg_hr >= 0.82 * opts.hrMax)
    .map((r) => ({ id: r.id, name: r.name, date: r.date, km: 42.195, time: r.elapsed_time || r.moving_time, equiv: 0 }));
  const all = [...races.filter((r) => r.km >= 42 && r.date <= today), ...hard.filter((h) => !races.some((r) => r.date === h.date && r.km >= 42))];
  const m = all.sort((a, b) => a.date.localeCompare(b.date)).pop();
  if (!m) return null;
  const run = runs.find((r) => r.id === m.id) ?? runs.find((r) => r.date === m.date && r.distance >= 41800);
  const hillSec = Math.round(hillSeconds(run?.elevation));
  const mv = vdotOf(42195, m.time - hillSec);
  const fit = fitnessAt(m.date);
  // Only a short-race fitness clearly above the marathon's is a measurement; otherwise the usual gap (for a hilly
  // marathon, less what its climbing cost in VDOT, since the usual gap is a flat-course one).
  const hillV = mv - vdotOf(42195, m.time);
  const measured = fit != null && fit > mv + 0.3 ? fit - mv : Math.max(0.5, fallback - hillV);
  let blocks = 0;
  let idle = 0;
  let k = 0;
  for (let s = addDays(m.date, 1); addDays(s, 27) <= today; s = addDays(s, 28), k++) {
    const rs = runs.filter((r) => r.date >= s && r.date <= addDays(s, 27));
    const longest = Math.max(0, ...rs.map((r) => r.distance));
    const perWeek = rs.reduce((a, r) => a + r.distance / 1000, 0) / 4;
    if (longest >= 28000 && perWeek >= 70) blocks++;
    else if (longest <= 22000 && k > 0) idle++;
  }
  return { gap: Math.max(0.5, r1(measured - 0.3 * blocks + 0.2 * idle)), measured: r1(measured), race: m.name, date: m.date, blocks, idle, hillSec };
}
