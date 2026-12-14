import { addDays, diffDays } from "../../core/time";
import { repsOf } from "./currentFitness";
import { raceKmFor } from "./forecast";
import { mondayOf, type PlanRace } from "./plan";
import type { PlanHistory } from "./planHistory";
import type { OtherActivity, Run, RunDetail } from "./strava";
import { trimp, vdot as vdotOf, type Vo2Config } from "./vo2";

/*
 * "Is the method working?" (spec v1.6, review module). The plan as a personal experiment: a baseline stored once,
 * signals A–G computed as you train, a traffic light per signal every Monday, a block review every 4 weeks with
 * decision rules, and race checkpoints against the predictions made the day the method started.
 */

export type Light = "green" | "amber" | "red" | "none";
export type Trend = "improving" | "flat" | "worse" | null;

export interface Point {
  date: string;
  value: number;
}

export interface Signal {
  id: "A" | "B" | "C" | "D" | "E" | "F" | "G";
  name: string;
  light: Light;
  trend: Trend;
  /** One line: "marathon-pace HR at 4:03 down 2 bpm in 4 weeks, on track". */
  line: string;
  unit: string;
  /** Lower is better (heart rate, drift, pace in s/km). */
  lowerBetter: boolean;
  points: Point[];
  baseline: number | null;
  latest: number | null;
}

export interface Checkpoint {
  name: string;
  date: string;
  km: number;
  /** Expected if working, and the flag: slower than this is a warning (seconds). */
  expected: number;
  flag: number;
}

export interface Baseline {
  setOn: string;
  methodStart: string;
  speedVdot: number;
  gap: number;
  marathonVdot: number;
  /** Marathon-pace reference (s/km) and the bpm per m/s used to normalise heart rate to it. */
  refPace: number;
  k: number;
  mpHrAtRef: number | null;
  thresholdPace: number | null;
  thresholdHr: number | null;
  easyPaceAt145: number | null;
  longDrift: number | null;
  speedPace: number | null;
  speedHr: number | null;
  vol4: number;
  hrv7: number | null;
  rhr30: number | null;
  sleep7: number | null;
  checkpoints: Checkpoint[];
}

export interface Niggle {
  date: string;
  level: "none" | "mild" | "affects";
}

export interface HealthRow {
  date: string;
  hrv: number | null;
  hrv_week: number | null;
  hrv_status: string | null;
  rhr: number | null;
  sleep_secs: number | null;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
export const fmtPace = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
export const fmtTime = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.round(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${m}:${String(ss).padStart(2, "0")}`;
};

/** Heart rate normalised to a reference pace: HR + k × (reference speed − actual speed). */
export const hrAtRef = (hr: number, speed: number, refPace: number, k: number) => hr + k * (1000 / refPace - speed);
/** Speed normalised to a heart rate: what you'd run at that heart rate. */
export const speedAtHr = (speed: number, hr: number, target: number, k: number) => speed + (target - hr) / k;

/** The runner's own k (bpm per m/s): heart rate against speed in steady kilometres; 50 (5 per 0.1 m/s) unless the data say clearly. */
export function fitK(samples: { speed: number; hr: number }[], fallback = 50): number {
  const xs = samples.filter((s) => s.speed > 2.5 && s.speed < 6 && s.hr > 120 && s.hr < 195);
  if (xs.length < 30) return fallback;
  const mx = mean(xs.map((s) => s.speed));
  const my = mean(xs.map((s) => s.hr));
  const sxx = xs.reduce((a, s) => a + (s.speed - mx) ** 2, 0);
  if (sxx / xs.length < 0.02) return fallback;
  const k = xs.reduce((a, s) => a + (s.speed - mx) * (s.hr - my), 0) / sxx;
  return k >= 20 && k <= 100 ? Math.round(k) : fallback;
}

// ---- A. Marathon-pace efficiency ------------------------------------------------------------

export interface MpSession {
  date: string;
  runId?: string;
  km: number;
  hr: number;
  speed: number;
  hrAtRef: number;
  /** Second half against the first: % efficiency lost (speed per beat). */
  drift: number | null;
}

type Seg = { distance: number; moving_time: number; hr: number | null; gap?: number | null; speed?: number };
const spd = (s: Seg) => (s.gap && s.gap > 0 ? s.gap : s.distance / Math.max(1, s.moving_time));

/** The steady marathon-pace block of a run: consecutive kms (or laps) near the target pace, skipping its first 2 km. */
export function mpBlock(segs: Seg[], targetPace: number): Seg[] | null {
  const near = (s: Seg) => {
    const p = 1000 / spd(s);
    return s.distance >= 300 && p >= targetPace * 0.94 && p <= targetPace * 1.06;
  };
  let best: Seg[] = [];
  let cur: Seg[] = [];
  for (const s of segs) {
    if (near(s)) cur.push(s);
    else {
      if (cur.reduce((a, x) => a + x.distance, 0) > best.reduce((a, x) => a + x.distance, 0)) best = cur;
      cur = [];
    }
  }
  if (cur.reduce((a, x) => a + x.distance, 0) > best.reduce((a, x) => a + x.distance, 0)) best = cur;
  // Skip the first 2 km of the block.
  let skip = 0;
  const out: Seg[] = [];
  for (const s of best) {
    if (skip < 2000) {
      skip += s.distance;
      continue;
    }
    out.push(s);
  }
  return out.reduce((a, x) => a + x.distance, 0) >= 3000 ? out : null;
}

export function blockStats(b: Seg[]): { km: number; hr: number; speed: number; drift: number | null } | null {
  const withHr = b.filter((s) => s.hr);
  if (!withHr.length) return null;
  const m = b.reduce((a, s) => a + s.distance, 0);
  const t = b.reduce((a, s) => a + s.distance / spd(s), 0);
  const hr = withHr.reduce((a, s) => a + s.hr! * s.moving_time, 0) / withHr.reduce((a, s) => a + s.moving_time, 0);
  const half = Math.floor(withHr.length / 2);
  const eff = (xs: Seg[]) => mean(xs.map((s) => spd(s) / s.hr!));
  const drift = half >= 2 ? r1(((eff(withHr.slice(0, half)) - eff(withHr.slice(half))) / eff(withHr.slice(0, half))) * 100) : null;
  return { km: r1(m / 1000), hr, speed: m / t, drift };
}

/** Light from a change over time: improving past `good`, worse past `bad`, flat between (both in "better" units). */
function lightOf(better: number | null, good: number, bad: number): { light: Light; trend: Trend } {
  if (better == null || !Number.isFinite(better)) return { light: "none", trend: null };
  if (better >= good) return { light: "green", trend: "improving" };
  if (better <= -bad) return { light: "red", trend: "worse" };
  return { light: "amber", trend: "flat" };
}

/** The recent level against the level 6–8 weeks before (or the baseline), per 6 weeks. */
function change(points: Point[], today: string, base: number | null, recentDays = 21): { now: number | null; before: number | null; weeks: number } {
  const recent = points.filter((p) => p.date > addDays(today, -recentDays));
  const now = recent.length ? mean(recent.map((p) => p.value)) : null;
  const old = points.filter((p) => p.date <= addDays(today, -42) && p.date > addDays(today, -70));
  if (old.length) return { now, before: mean(old.map((p) => p.value)), weeks: 6 };
  const first = points.find((p) => p.date <= addDays(today, -28));
  if (first) return { now, before: first.value, weeks: Math.max(4, diffDays(first.date, today) / 7) };
  return { now, before: base, weeks: 6 };
}

export function signalA(sessions: MpSession[], today: string, b: Pick<Baseline, "mpHrAtRef" | "refPace">): Signal {
  const pts = sessions.map((s) => ({ date: s.date, value: r1(s.hrAtRef) }));
  const c = change(pts, today, b.mpHrAtRef);
  const delta = c.now != null && c.before != null ? c.now - c.before : null;
  const per6 = delta != null ? (delta / c.weeks) * 6 : null;
  const { light, trend } = lightOf(per6 != null ? -per6 : null, 2, 2);
  const longOnes = sessions.filter((s) => s.km >= 12 && s.drift != null);
  const drift = longOnes.length ? longOnes[longOnes.length - 1].drift! : null;
  const ref = fmtPace(b.refPace);
  const line =
    delta == null
      ? `No marathon-pace sessions to compare yet: heart rate at ${ref} shows here after two.`
      : `Marathon-pace HR at ${ref} ${delta <= -0.5 ? `down ${Math.abs(Math.round(delta))}` : delta >= 0.5 ? `up ${Math.round(delta)}` : "unchanged"} bpm in ${Math.round(c.weeks)} weeks${light === "green" ? ", on track" : light === "amber" ? ": flat (2–4 bpm down per 6–8 weeks expected)" : ": going the wrong way"}${drift != null ? `; drift ${drift}% on the last long one${drift > 3 ? " (over 3%)" : ""}` : ""}.`;
  return { id: "A", name: "Marathon-pace efficiency", light: drift != null && drift > 3 && light === "green" ? "amber" : light, trend, line, unit: "bpm", lowerBetter: true, points: pts, baseline: b.mpHrAtRef, latest: c.now != null ? r1(c.now) : null };
}

// ---- B. Long-run durability -------------------------------------------------------------------

export interface LongRun {
  date: string;
  km: number;
  /** Speed per beat over the last 25% against the first 50%: % lost. */
  drift: number;
  /** Final 5 km. */
  lastHr: number | null;
  lastPace: number | null;
  /** Long runs with marathon-pace blocks: last block's pace against the first's (%; + slower), and heart rate change. */
  blockFade?: number | null;
  blockHr?: number | null;
}

export function longRunOf(run: Run, splits: Seg[], minKm = 26): LongRun | null {
  const km = run.distance / 1000;
  const xs = splits.filter((s) => s.hr && s.distance > 500);
  if (km < minKm || xs.length < 8) return null;
  const n = xs.length;
  const eff = (a: Seg[]) => mean(a.map((s) => spd(s) / s.hr!));
  const first = xs.slice(0, Math.floor(n * 0.5));
  const last = xs.slice(Math.floor(n * 0.75));
  const drift = r1(((eff(first) - eff(last)) / eff(first)) * 100);
  const l5 = xs.slice(-5);
  return { date: run.date, km: r1(km), drift, lastHr: Math.round(mean(l5.map((s) => s.hr!))), lastPace: Math.round(1000 / mean(l5.map(spd))) };
}

export function signalB(runs: LongRun[], today: string, base: number | null): Signal {
  const pts = runs.map((r) => ({ date: r.date, value: r.drift }));
  const recent = runs.filter((r) => r.date > addDays(today, -42)).slice(-3);
  const avg = recent.length ? r1(mean(recent.map((r) => r.drift))) : null;
  const fades = recent.filter((r) => r.blockFade != null);
  const held = fades.every((r) => r.blockFade! <= 2 && (r.blockHr ?? 0) <= 0);
  let light: Light = "none";
  let trend: Trend = null;
  if (avg != null) {
    light = avg < 5 && held ? "green" : avg <= 8 ? "amber" : "red";
    trend = base != null ? (avg < base - 1 || (avg < 5 && held) ? "improving" : avg > base + 1 ? "worse" : "flat") : avg < 5 ? "improving" : "flat";
  }
  const line =
    avg == null
      ? "No long runs of 26 km or more in the last 6 weeks."
      : `Drift ${avg}% over the last ${recent.length} long run${recent.length === 1 ? "" : "s"} (under 5% expected)${fades.length ? (held ? "; marathon-pace blocks held to the end" : "; the last marathon-pace block faded") : ""}.`;
  return { id: "B", name: "Long-run durability", light, trend, line, unit: "%", lowerBetter: true, points: pts, baseline: base, latest: avg };
}

// ---- C. Aerobic efficiency on daily runs --------------------------------------------------------

/** Pace you'd run at heart rate 145 on a run averaging 140–150 (km 3 onward, grade-adjusted), s/km. */
export function paceAt145(run: Run, splits: Seg[], k: number): number | null {
  if (!run.avg_hr || run.avg_hr < 140 || run.avg_hr > 150) return null;
  const xs = splits.slice(2).filter((s) => s.hr && s.distance > 500);
  if (xs.length < 3) return null;
  const v = mean(xs.map((s) => speedAtHr(spd(s), s.hr!, 145, k)));
  return v > 0 ? Math.round(1000 / v) : null;
}

export function signalC(points: Point[], today: string, base: number | null): Signal {
  // Weekly medians, then the change over 8 weeks (s/km; faster = better).
  const weeks = new Map<string, number[]>();
  for (const p of points) (weeks.get(mondayOf(p.date)) ?? weeks.set(mondayOf(p.date), []).get(mondayOf(p.date))!).push(p.value);
  const wk = [...weeks.entries()].map(([d, v]) => ({ date: d, value: v.sort((a, b) => a - b)[Math.floor(v.length / 2)] })).sort((a, b) => a.date.localeCompare(b.date));
  const last8 = wk.filter((p) => p.date > addDays(today, -56));
  let per8: number | null = null;
  if (last8.length >= 3) {
    const x = last8.map((p) => diffDays(last8[0].date, p.date) / 7);
    const mx = mean(x);
    const my = mean(last8.map((p) => p.value));
    const sxx = x.reduce((a, v) => a + (v - mx) ** 2, 0);
    per8 = sxx ? (x.reduce((a, v, i) => a + (v - mx) * (last8[i].value - my), 0) / sxx) * 8 : null;
  } else if (last8.length && base != null) per8 = last8[last8.length - 1].value - base;
  const { light, trend } = lightOf(per8 != null ? -per8 : null, 3, 3);
  const latest = wk.length ? wk[wk.length - 1].value : null;
  const line =
    per8 == null
      ? "Not enough daily runs at heart rate 140–150 yet: this needs a few weeks of them."
      : `Pace at HR 145 ${latest != null ? fmtPace(latest) : "–"}/km, ${per8 <= -0.5 ? `${Math.abs(Math.round(per8))} s/km faster` : per8 >= 0.5 ? `${Math.round(per8)} s/km slower` : "no change"} over 8 weeks (5–10 s faster expected).`;
  return { id: "C", name: "Aerobic efficiency", light, trend, line, unit: "s/km", lowerBetter: true, points: wk, baseline: base, latest };
}

// ---- D and E. Threshold and speed checks ------------------------------------------------------

export interface Check {
  date: string;
  /** Pace (s/km) normalised to the reference heart rate, and the heart rate it was run at. */
  pace: number;
  hr: number | null;
}

export function signalD(checks: Check[], base: number | null): Signal {
  const pts = checks.map((c) => ({ date: c.date, value: c.pace }));
  const latest = pts.length ? pts[pts.length - 1].value : null;
  const ref = pts.length >= 3 ? pts[pts.length - 3].value : pts.length === 2 ? pts[0].value : base;
  const slower = latest != null && ref != null ? latest - ref : null;
  const light: Light = slower == null ? "none" : slower > 3 ? "amber" : "green";
  const trend: Trend = slower == null ? null : slower > 3 ? "worse" : slower < -1 ? "improving" : "flat";
  const line =
    latest == null
      ? "No threshold check yet (2 × 15 min or 3 × 10 min under the heart-rate cap)."
      : slower == null
        ? `Threshold ${fmtPace(latest)}/km at HR 183–185: the next check shows the trend.`
        : `Threshold ${fmtPace(latest)}/km at HR 183–185, ${slower > 3 ? `${Math.round(slower)} s/km slower over the last checks: speed work was cut, add a VO2 max or fast continuous session every 2 weeks` : slower < -1 ? `${Math.round(-slower)} s/km faster` : "stable"}.`;
  return { id: "D", name: "Threshold check", light, trend, line, unit: "s/km", lowerBetter: true, points: pts, baseline: base, latest };
}

export function signalE(checks: Check[], base: number | null): Signal {
  const pts = checks.map((c) => ({ date: c.date, value: c.pace }));
  const latest = pts.length ? pts[pts.length - 1].value : null;
  const slower = latest != null && base != null ? latest - base : null;
  const light: Light = latest == null ? "none" : slower != null && slower > 3 ? "amber" : "green";
  const line =
    latest == null
      ? "No speed check yet (5 × 1 km at 5k pace)."
      : `5 × 1 km at ${fmtPace(latest)}/km${checks[checks.length - 1].hr ? ` (HR ${Math.round(checks[checks.length - 1].hr!)})` : ""}${base != null ? `, baseline ${fmtPace(base)}` : ""}${slower != null && slower > 3 ? ": slower than baseline" : ": no worse than baseline"}.`;
  return { id: "E", name: "Speed upkeep", light, trend: slower == null ? null : slower > 3 ? "worse" : slower < -1 ? "improving" : "flat", line, unit: "s/km", lowerBetter: true, points: pts, baseline: base, latest };
}

// ---- F. Race checkpoints ----------------------------------------------------------------------

export interface CheckpointResult extends Checkpoint {
  time: number | null;
  flagged: boolean | null;
  /** The marathon gap this race measures (half: (speed − half VDOT) / 0.45; marathon: speed − its VDOT). */
  gap: number | null;
}

/** The time a race was run in: the run that day of about its distance (a race-flagged one first). */
export function raceTime(c: Checkpoint, runs: Run[]): number | null {
  const day = runs.filter((r) => r.date === c.date && r.distance >= c.km * 1000 * 0.95);
  const r = day.find((x) => x.workout_type === 1) ?? day.sort((a, b) => b.distance - a.distance)[0];
  if (!r) return null;
  // Scaled to the race distance (a watch reading a little long or short).
  return Math.round(r.moving_time * ((c.km * 1000) / r.distance));
}

export function signalF(results: CheckpointResult[], today: string): Signal & { review: boolean } {
  const done = results.filter((r) => r.time != null);
  const last2 = done.slice(-2);
  const review = last2.length === 2 && last2.every((r) => r.flagged);
  const next = results.find((r) => r.time == null && r.date >= today);
  const latest = done[done.length - 1];
  const light: Light = !latest ? "none" : review ? "red" : latest.flagged ? "amber" : "green";
  const line = !latest
    ? next
      ? `First checkpoint: ${next.name}, ${new Date(next.date + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })}: ${fmtTime(next.expected)} expected, flag if slower than ${fmtTime(next.flag)}.`
      : "No checkpoint races in the plan."
    : `${latest.name}: ${fmtTime(latest.time!)} against ${fmtTime(latest.expected)} expected${latest.flagged ? `, slower than the ${fmtTime(latest.flag)} flag` : ""}${latest.gap != null ? `; marathon gap ${latest.gap.toFixed(1)}` : ""}.${review ? " Two flags in a row: time for a method review." : ""}`;
  return { id: "F", name: "Race checkpoints", light, trend: null, line, unit: "", lowerBetter: true, points: done.map((r) => ({ date: r.date, value: r.time! - r.expected })), baseline: 0, latest: latest ? latest.time! - latest.expected : null, review };
}

export function checkpointResults(cps: Checkpoint[], runs: Run[], speedVdot: number): CheckpointResult[] {
  return cps.map((c) => {
    const time = raceTime(c, runs);
    const v = time ? vdotOf(c.km * 1000, time) : null;
    const gap = v == null ? null : c.km > 40 ? r1(speedVdot - v) : c.km > 20 ? r1((speedVdot - v) / 0.45) : null;
    return { ...c, time, flagged: time == null ? null : time > c.flag, gap };
  });
}

// ---- G. Load and recovery ---------------------------------------------------------------------

export interface Recovery {
  hrv7: number | null;
  hrvPct: number | null;
  rhr7: number | null;
  rhrUp: number | null;
  sleep7: number | null;
  acwr: number | null;
  completion: number | null;
  niggle: Niggle["level"] | null;
  /** Days the 7-day HRV has been more than 8% under baseline, in a row up to today. */
  hrvLowDays: number;
  /** In the last 7 days: HRV low or unbalanced, resting HR 5+ over baseline. */
  hrvBadDays: number;
  rhrHighDays: number;
}

/** Training load from runs and other sports (a ski day counts): acute (7 days) over chronic (28 days). */
export function acuteChronic(runs: Pick<Run, "date" | "moving_time" | "avg_hr">[], others: Pick<OtherActivity, "date" | "moving_time" | "avg_hr">[], hr: Pick<Vo2Config, "hrMax" | "hrRest">, today: string): { acute: number; chronic: number; ratio: number | null } {
  const sum = (from: string) =>
    [...runs, ...others].filter((a) => a.date > from && a.date <= today).reduce((t, a) => t + trimp(a.moving_time, a.avg_hr ?? null, hr as Vo2Config), 0);
  const acute = sum(addDays(today, -7));
  const chronic = sum(addDays(today, -28)) / 4;
  return { acute: Math.round(acute), chronic: Math.round(chronic), ratio: chronic > 0 ? Math.round((acute / chronic) * 100) / 100 : null };
}

export function recoveryOf(health: HealthRow[], b: Pick<Baseline, "hrv7" | "rhr30">, today: string, acwr: number | null, completion: number | null, niggles: Niggle[]): Recovery {
  const hs = health.filter((h) => h.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const last = (n: number, f: (h: HealthRow) => number | null) => {
    const xs = hs.filter((h) => h.date > addDays(today, -n)).map(f).filter((x): x is number => x != null);
    return xs.length ? mean(xs) : null;
  };
  const hrv7At = (d: string) => {
    const row = hs.find((h) => h.date === d);
    if (row?.hrv_week != null) return row.hrv_week;
    const xs = hs.filter((h) => h.date > addDays(d, -7) && h.date <= d && h.hrv != null).map((h) => h.hrv!);
    return xs.length >= 3 ? mean(xs) : null;
  };
  const hrv7 = hrv7At(today) ?? hrv7At(addDays(today, -1));
  let hrvLowDays = 0;
  if (b.hrv7)
    for (let d = today; ; d = addDays(d, -1)) {
      const v = hrv7At(d) ?? (d === today ? hrv7At(addDays(d, -1)) : null);
      if (v == null || v >= b.hrv7 * 0.92) break;
      hrvLowDays++;
      if (hrvLowDays > 60) break;
    }
  const week = hs.filter((h) => h.date > addDays(today, -7));
  const hrvBadDays = week.filter((h) => /low|unbalanced|poor/i.test(h.hrv_status ?? "")).length;
  const rhrHighDays = b.rhr30 ? week.filter((h) => h.rhr != null && h.rhr >= b.rhr30! + 5).length : 0;
  const rhr7 = last(7, (h) => h.rhr);
  const sleep = last(7, (h) => (h.sleep_secs != null ? h.sleep_secs / 3600 : null));
  const recentNiggle = [...niggles].filter((n) => n.date > addDays(today, -7)).sort((a, b) => a.date.localeCompare(b.date)).pop();
  return {
    hrv7: hrv7 != null ? Math.round(hrv7) : null,
    hrvPct: hrv7 != null && b.hrv7 ? Math.round((hrv7 / b.hrv7 - 1) * 100) : null,
    rhr7: rhr7 != null ? r1(rhr7) : null,
    rhrUp: rhr7 != null && b.rhr30 ? r1(rhr7 - b.rhr30) : null,
    sleep7: sleep != null ? r1(sleep) : null,
    acwr,
    completion,
    niggle: recentNiggle?.level ?? null,
    hrvLowDays,
    hrvBadDays,
    rhrHighDays,
  };
}

/** Red conditions (spec §3): two or more of these at once means step back. */
export function redFlags(r: Recovery): string[] {
  const out: string[] = [];
  if (r.hrvBadDays >= 5) out.push(`HRV low or unbalanced on ${r.hrvBadDays} of the last 7 days`);
  if (r.rhrHighDays >= 5) out.push(`resting HR 5+ bpm over baseline on ${r.rhrHighDays} of the last 7 days`);
  if (r.completion != null && r.completion < 75) out.push(`only ${r.completion}% of planned sessions done`);
  if (r.niggle === "affects") out.push("a niggle that affects your running");
  if (r.acwr != null && r.acwr > 1.5) out.push(`load ratio ${r.acwr} (over 1.5)`);
  return out;
}

export function signalG(r: Recovery): Signal {
  const red = redFlags(r);
  const hrvAmber = r.hrvLowDays >= 14;
  const light: Light = red.length >= 2 ? "red" : hrvAmber || red.length === 1 ? "amber" : r.hrv7 == null && r.acwr == null ? "none" : "green";
  const parts = [
    r.hrv7 != null ? `HRV ${r.hrv7}${r.hrvPct != null ? ` (${r.hrvPct >= 0 ? "+" : ""}${r.hrvPct}% on baseline)` : ""}` : null,
    r.rhr7 != null ? `resting HR ${Math.round(r.rhr7)}${r.rhrUp != null ? ` (${r.rhrUp >= 0 ? "+" : ""}${r.rhrUp})` : ""}` : null,
    r.sleep7 != null ? `sleep ${r.sleep7} h` : null,
    r.acwr != null ? `load ratio ${r.acwr}` : null,
    r.completion != null ? `${r.completion}% of sessions done` : null,
  ].filter(Boolean);
  const line = red.length >= 2 ? `Step back: ${red.join("; ")}.` : hrvAmber ? `HRV more than 8% under baseline for ${r.hrvLowDays} days: ${parts.join(", ")}.` : red.length ? `Watch: ${red[0]}. ${parts.join(", ")}.` : parts.length ? `${parts.join(", ")}: within limits.` : "No recovery data yet.";
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  return { id: "G", name: "Load and recovery", light, trend: null, line: cap(line), unit: "", lowerBetter: false, points: [], baseline: null, latest: null };
}

// ---- Review and decisions ------------------------------------------------------------------------

export type Verdict = "green" | "amber" | "red";
export interface Action {
  id: "mp-cut" | "add-vo2" | "easy-week" | "method-review";
  label: string;
  why: string;
}
export interface Review {
  verdict: Verdict | null;
  line: string;
  actions: Action[];
}

/** The block review's decision rules (spec §3). */
export function decide(sig: Record<Signal["id"], Signal>, r: Recovery, f: { review: boolean }): Review {
  const actions: Action[] = [];
  const red = redFlags(r);
  if (f.review) actions.push({ id: "method-review", label: "Review the method", why: "Two checkpoint races slower than their flags in a row." });
  if (red.length >= 2) {
    actions.unshift({ id: "easy-week", label: "Make next week easy (about 65%)", why: `${red.join("; ")}. An easy-only week at 60–70% volume, then back to where you were.` });
    return { verdict: "red", line: "Step back: an easy week, then resume at the previous level.", actions };
  }
  const ac = [sig.A, sig.B, sig.C];
  const improving = ac.filter((s) => s.trend === "improving").length;
  const known = ac.filter((s) => s.trend != null).length;
  const deDown = [sig.D, sig.E].some((s) => s.trend === "worse");
  const hrvAmber = r.hrvLowDays >= 14;
  const flat = known >= 2 && improving === 0;
  if (flat || deDown || hrvAmber) {
    if (flat || hrvAmber) actions.unshift({ id: "mp-cut", label: "Cut marathon-pace volume by 25% for 2 weeks", why: `${hrvAmber ? "HRV has been more than 8% under baseline for two weeks" : "Marathon-pace HR, long-run drift and easy-run efficiency are flat"}. Keep the volume; check your sleep.` });
    if (deDown) actions.push({ id: "add-vo2", label: "Add a VO2 max session every 2 weeks", why: "The threshold or speed check has slipped since the speed work was cut." });
    return { verdict: "amber", line: "Adjust: the signals say to change something small.", actions };
  }
  if (improving >= 3 && r.hrvLowDays < 14 && red.length === 0) return { verdict: "green", line: "Continue: marathon-pace efficiency, durability and easy-run efficiency are all improving.", actions };
  if (known < 2) return { verdict: null, line: "Not enough sessions under the method yet for a verdict.", actions };
  return { verdict: "green", line: `Continue: ${improving} of 3 improving, the checks stable, recovery within limits.`, actions };
}

// ---- Gathering from runs --------------------------------------------------------------------------

export interface Inputs {
  runs: Run[];
  details: Map<string, RunDetail>;
  /** The plan's text for a day (as planned then). */
  plannedOn: (date: string) => string | null;
  health: HealthRow[];
  others: OtherActivity[];
  history: PlanHistory | null;
  niggles: Niggle[];
  hr: Pick<Vo2Config, "hrMax" | "hrRest">;
  races: PlanRace[];
  today: string;
}

const segsOf = (d: RunDetail | undefined): Seg[] => (d?.splits ?? []).map((s) => ({ distance: s.distance, moving_time: s.moving_time, hr: s.hr, gap: s.gap, speed: s.speed }));
const lapsOf = (d: RunDetail | undefined): Seg[] => (d?.laps ?? []).map((l) => ({ distance: l.distance, moving_time: l.moving_time, hr: l.hr, speed: l.speed }));
const mpTarget = (text: string | null) => {
  const m = /\bMP\b[^0-9]*(\d):(\d\d)/.exec(text ?? "");
  return m ? +m[1] * 60 + +m[2] + 2 : null;
};

export function gatherMp(x: Inputs, refPace: number, k: number): MpSession[] {
  const out: MpSession[] = [];
  for (const r of x.runs) {
    if (r.workout_type === 1) continue;
    const planned = x.plannedOn(r.date);
    const says = /\bMP\b|marathon pace/i.test(`${planned ?? ""} ${r.name}`);
    if (!says) continue;
    const target = mpTarget(planned) ?? mpTarget(r.name) ?? refPace;
    const d = x.details.get(r.id);
    const block = mpBlock(lapsOf(d).length >= 3 ? lapsOf(d) : segsOf(d), target) ?? mpBlock(segsOf(d), target);
    const st = block ? blockStats(block) : null;
    if (!st) continue;
    out.push({ date: r.date, runId: r.id, km: st.km, hr: Math.round(st.hr), speed: st.speed, hrAtRef: r1(hrAtRef(st.hr, st.speed, refPace, k)), drift: st.drift });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function gatherLong(x: Inputs, minKm = 26): LongRun[] {
  return x.runs
    .filter((r) => r.workout_type !== 1)
    .map((r) => longRunOf(r, segsOf(x.details.get(r.id)), minKm))
    .filter((l): l is LongRun => !!l)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function gatherEasy(x: Inputs, k: number): Point[] {
  return x.runs
    .map((r) => ({ date: r.date, value: paceAt145(r, segsOf(x.details.get(r.id)), k) }))
    .filter((p): p is Point => p.value != null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Threshold sessions (2 × 15, 3 × 10, a check): rep pace normalised to HR 184. */
export function gatherThreshold(x: Inputs, k: number): Check[] {
  const out: Check[] = [];
  for (const r of x.runs) {
    const t = `${x.plannedOn(r.date) ?? ""} ${r.name}`;
    if (!/threshold|tempo/i.test(t)) continue;
    const reps = repsOf(x.details.get(r.id)?.laps ?? []);
    const work = reps.reduce((a, q) => a + q.s, 0);
    if (work < 20 * 60) continue;
    const m = reps.reduce((a, q) => a + q.m, 0);
    const hrs = reps.filter((q) => q.hr);
    const hr = hrs.length ? hrs.reduce((a, q) => a + q.hr! * q.s, 0) / hrs.reduce((a, q) => a + q.s, 0) : null;
    const speed = m / work;
    const s184 = hr ? speedAtHr(speed, hr, 184, k) : speed;
    out.push({ date: r.date, pace: Math.round(1000 / s184), hr: hr ? Math.round(hr) : null });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** 5 × 1 km at 5k pace (a speed check, or 1 km VO2 max reps): average rep pace. */
export function gatherSpeed(x: Inputs): Check[] {
  const out: Check[] = [];
  for (const r of x.runs) {
    const t = `${x.plannedOn(r.date) ?? ""} ${r.name}`;
    if (!/speed check|5 ?k pace|5 × 1 km|5×1 ?km/i.test(t)) continue;
    const reps = repsOf(x.details.get(r.id)?.laps ?? []).filter((q) => q.m >= 900 && q.m <= 1100);
    if (reps.length < 4) continue;
    const m = reps.reduce((a, q) => a + q.m, 0);
    const s = reps.reduce((a, q) => a + q.s, 0);
    const hrs = reps.filter((q) => q.hr);
    out.push({ date: r.date, pace: Math.round(s / (m / 1000)), hr: hrs.length ? Math.round(mean(hrs.map((q) => q.hr!))) : null });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Key sessions done (%) over the last 4 finished weeks, against the plan as it was. */
export function completion(h: PlanHistory | null, today: string): number | null {
  if (!h) return null;
  const ws = Object.values(h.weeks).filter((w) => w.start >= addDays(mondayOf(today), -28));
  const keys = ws.flatMap((w) => w.keys);
  return keys.length ? Math.round((keys.filter((k) => k.status === "done").length / keys.length) * 100) : null;
}

/**
 * The baseline (spec §1), stored once before the method starts: from your data where it can be measured, with
 * your fitness and endurance gap as the app has them. Checkpoints: the predictions on the day, with the flags a
 * little slower (10k +30 s, half +90 s, marathon +4 min).
 */
export function measureBaseline(x: Inputs, o: { speedVdot: number; gap: number; refPace: number; methodStart: string; predict: (r: PlanRace) => number | null }): Baseline {
  const kSamples = x.runs
    .filter((r) => r.date > addDays(x.today, -84) && r.avg_hr && r.avg_hr >= 135)
    .flatMap((r) => segsOf(x.details.get(r.id)).filter((s) => s.hr).map((s) => ({ speed: spd(s), hr: s.hr! })));
  const k = fitK(kSamples);
  const since = (days: number) => (d: string) => d > addDays(x.today, -days);
  const mp = gatherMp(x, o.refPace, k).filter((s) => since(120)(s.date));
  // A marathon raced recently counts for marathon-pace heart rate too (its first 38 km).
  const marathon = x.runs.filter((r) => r.workout_type === 1 && r.distance > 41000 && since(120)(r.date)).pop();
  let mpHr = mp.length ? mean(mp.slice(-3).map((s) => s.hrAtRef)) : null;
  if (mpHr == null && marathon) {
    const segs = segsOf(x.details.get(marathon.id)).slice(0, 38).filter((s) => s.hr);
    if (segs.length >= 20) {
      const st = blockStats(segs);
      if (st) mpHr = hrAtRef(st.hr, st.speed, o.refPace, k);
    }
  }
  const thr = gatherThreshold(x, k).filter((c) => since(60)(c.date));
  const easy = gatherEasy(x, k).filter((p) => since(28)(p.date));
  const long = gatherLong(x, 22).filter((l) => since(42)(l.date));
  const speed = gatherSpeed(x).filter((c) => since(90)(c.date));
  const vol4 = x.runs.filter((r) => r.date >= addDays(mondayOf(x.today), -28) && r.date < mondayOf(x.today)).reduce((a, r) => a + r.distance / 1000, 0) / 4;
  const rec = recoveryOf(x.health, { hrv7: null, rhr30: null }, x.today, null, null, []);
  const rhr30 = (() => {
    const xs = x.health.filter((h) => h.date > addDays(x.today, -30) && h.rhr != null).map((h) => h.rhr!);
    return xs.length ? r1(mean(xs)) : null;
  })();
  const MARGIN = (km: number) => (km > 40 ? 240 : km > 20 ? 90 : km > 8 ? 30 : 15);
  const checkpoints: Checkpoint[] = x.races
    .filter((r) => r.date && r.date >= o.methodStart && (raceKmFor(r) ?? 0) >= 5)
    .flatMap((r) => {
      const t = o.predict(r);
      const km = raceKmFor(r) ?? 10;
      return t ? [{ name: r.name, date: r.date!, km, expected: Math.round(t), flag: Math.round(t + MARGIN(km)) }] : [];
    });
  return {
    setOn: x.today,
    methodStart: o.methodStart,
    speedVdot: o.speedVdot,
    gap: o.gap,
    marathonVdot: r1(o.speedVdot - o.gap),
    refPace: o.refPace,
    k,
    mpHrAtRef: mpHr != null ? r1(mpHr) : null,
    thresholdPace: thr.length ? thr[thr.length - 1].pace : null,
    thresholdHr: thr.length ? thr[thr.length - 1].hr : null,
    easyPaceAt145: easy.length ? Math.round(mean(easy.map((p) => p.value))) : null,
    longDrift: long.length ? r1(mean(long.map((l) => l.drift))) : null,
    speedPace: speed.length ? speed[speed.length - 1].pace : null,
    speedHr: speed.length ? speed[speed.length - 1].hr : null,
    vol4: Math.round(vol4),
    hrv7: rec.hrv7,
    rhr30,
    sleep7: rec.sleep7,
    checkpoints,
  };
}

export interface MethodCheck {
  signals: Record<Signal["id"], Signal>;
  recovery: Recovery;
  checkpoints: CheckpointResult[];
  review: Review;
  k: number;
}

/** Everything the Method check screen shows, from the baseline and your data. */
export function methodCheck(x: Inputs, b: Baseline): MethodCheck {
  const since = (d: string) => d >= addDays(b.setOn, -56);
  const mp = gatherMp(x, b.refPace, b.k).filter((s) => since(s.date));
  const long = gatherLong(x).filter((l) => since(l.date));
  const easy = gatherEasy(x, b.k).filter((p) => since(p.date));
  const thr = gatherThreshold(x, b.k).filter((c) => c.date >= addDays(b.setOn, -60));
  const sp = gatherSpeed(x).filter((c) => c.date >= addDays(b.setOn, -90));
  const load = acuteChronic(x.runs, x.others, x.hr, x.today);
  const rec = recoveryOf(x.health, b, x.today, load.ratio, completion(x.history, x.today), x.niggles);
  const cps = checkpointResults(b.checkpoints, x.runs, b.speedVdot);
  const F = signalF(cps, x.today);
  const signals = {
    A: signalA(mp, x.today, b),
    B: signalB(long, x.today, b.longDrift),
    C: signalC(easy, x.today, b.easyPaceAt145),
    D: signalD(thr.filter((c) => c.date >= b.setOn || c.pace === b.thresholdPace), b.thresholdPace),
    E: signalE(sp.filter((c) => c.date >= b.setOn), b.speedPace),
    F,
    G: signalG(rec),
  };
  return { signals, recovery: rec, checkpoints: cps, review: decide(signals, rec, F), k: b.k };
}

// ---- Stored reviews ------------------------------------------------------------------------------

export interface WeeklyLights {
  monday: string;
  lights: Record<Signal["id"], Light>;
  lines: Record<Signal["id"], string>;
}
export interface BlockReview {
  /** The 4-week block reviewed (its first Monday) and when. */
  from: string;
  on: string;
  verdict: Verdict | null;
  line: string;
  actions: Action["id"][];
  done?: Action["id"][];
}

/** Every Monday's lights, and a block review every 4 weeks from the method's start; each stored once. */
export function dueReviews(b: Baseline, today: string, weekly: WeeklyLights[], blocks: BlockReview[]): { week: string | null; block: string | null } {
  const mon = mondayOf(today);
  const week = mon >= mondayOf(b.setOn) && !weekly.some((w) => w.monday === mon) ? mon : null;
  const start = mondayOf(b.methodStart);
  const n = Math.floor(diffDays(start, mon) / 28);
  const blockFrom = n >= 1 ? addDays(start, (n - 1) * 28) : null;
  const block = blockFrom && !blocks.some((x) => x.from === blockFrom) ? blockFrom : null;
  return { week, block };
}

/** What changed under the method, for the method review: before against since. */
export function whatChanged(x: Inputs, b: Baseline) {
  const before = x.runs.filter((r) => r.date >= addDays(b.methodStart, -84) && r.date < b.methodStart);
  const after = x.runs.filter((r) => r.date >= b.methodStart && r.date <= x.today);
  const weeks = (from: string, to: string) => Math.max(1, diffDays(from, to) / 7);
  const km = (rs: Run[]) => rs.reduce((a, r) => a + r.distance / 1000, 0);
  const mpKm = (from: string, to: string) =>
    Object.values(x.history?.weeks ?? {})
      .filter((w) => w.start >= from && w.start < to)
      .flatMap((w) => w.days)
      .reduce((a, d) => a + +(/(\d+) km at MP/.exec(d.text)?.[1] ?? 0) + +(/last (\d+) km at MP/.exec(d.text)?.[1] ?? 0), 0);
  const sleep = (from: string, to: string) => {
    const xs = x.health.filter((h) => h.date >= from && h.date < to && h.sleep_secs).map((h) => h.sleep_secs! / 3600);
    return xs.length ? r1(mean(xs)) : null;
  };
  const gaps = (rs: Run[], from: string, to: string) => {
    const days = new Set(rs.map((r) => r.date));
    let n = 0;
    let off = 0;
    for (let d = from; d < to; d = addDays(d, 1)) {
      if (days.has(d)) off = 0;
      else if (++off === 3) n++;
    }
    return n;
  };
  const bFrom = addDays(b.methodStart, -84);
  return {
    kmPerWeek: { before: Math.round(km(before) / 12), since: Math.round(km(after) / weeks(b.methodStart, x.today)) },
    mpKmPerWeek: { before: Math.round(mpKm(bFrom, b.methodStart) / 12), since: Math.round(mpKm(b.methodStart, x.today) / weeks(b.methodStart, x.today)) },
    sleepH: { before: sleep(bFrom, b.methodStart), since: sleep(b.methodStart, x.today) },
    breaks: { before: gaps(before, bFrom, b.methodStart), since: gaps(after, b.methodStart, x.today) },
  };
}
