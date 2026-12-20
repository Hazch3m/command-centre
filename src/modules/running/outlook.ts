import { addDays, diffDays } from "../../core/time";
import { gapShare } from "./currentNow";
import { mondayOf } from "./plan";
import type { RaceRow } from "./stats";
import type { Run, RunDetail } from "./strava";
import { predictTime, vdot } from "./vo2";

/*
 * Looking back and ahead from a race: how it was paced and how to pace the next one; what it's worth at other
 * distances and which distance is your best; your predictions over time; how you've responded to training; and
 * what a year of training could bring at different volumes.
 */

const r1 = (x: number) => Math.round(x * 10) / 10;
export const fmtT = (s: number): string => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.round(s % 60);
  if (ss === 60) return fmtT(Math.ceil(s));
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${m}:${String(ss).padStart(2, "0")}`;
};
export const fmtP = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

// ---- Race pacing --------------------------------------------------------------------------------

export interface Split {
  n: number;
  /** Pace (s/km) and its difference from the race's average (+ slower). */
  pace: number;
  dev: number;
  hr: number | null;
  km: number;
}

export interface Pacing {
  distanceKm: number;
  time: number;
  avgPace: number;
  splits: Split[];
  /** Second half against the first (s; + slower). */
  halves: { first: number; second: number; diff: number };
  shape: "even" | "negative" | "positive" | "fast start, faded" | "fast start, held";
  /** How uneven, as the spread of km paces (% of the average). */
  spread: number;
  fastest: Split;
  slowest: Split;
  /** What happened, in a few lines. */
  notes: string[];
  /** What to do next time. */
  advice: string[];
  /** Splits for the next race at this distance: the goal pace each km, a touch held back at the start. */
  next: { goal: number; splits: { n: number; pace: number }[] } | null;
}

/** The km splits of a race (the watch's whole kms; the last part folded in). */
function raceSplits(run: Run, d: Pick<RunDetail, "splits"> | undefined): Split[] {
  const xs = (d?.splits ?? []).filter((s) => s.distance > 0 && s.moving_time > 0);
  const whole = xs.filter((s) => s.distance >= 900);
  const avg = run.moving_time / (run.distance / 1000);
  return whole.map((s, i) => {
    const pace = s.moving_time / (s.distance / 1000);
    return { n: i + 1, pace: Math.round(pace), dev: Math.round(pace - avg), hr: s.hr != null ? Math.round(s.hr) : null, km: r1(s.distance / 1000) };
  });
}

/**
 * Pacing of a race and advice for the next one at the distance. The goal for next time is `goalSeconds` (your
 * current prediction for the distance) when given, else this race's time.
 */
export function analysePacing(run: Run, detail: Pick<RunDetail, "splits"> | undefined, distanceKm: number, goalSeconds?: number | null): Pacing | null {
  const splits = raceSplits(run, detail);
  if (splits.length < 3) return null;
  const time = run.moving_time;
  const avgPace = time / (run.distance / 1000);
  const half = Math.floor(splits.length / 2);
  const t = (xs: Split[]) => xs.reduce((a, s) => a + s.pace * s.km, 0);
  const firstKm = splits.slice(0, half).reduce((a, s) => a + s.km, 0);
  const secondKm = splits.slice(splits.length - half).reduce((a, s) => a + s.km, 0);
  const first = t(splits.slice(0, half)) / firstKm;
  const second = t(splits.slice(splits.length - half)) / secondKm;
  const diff = Math.round((second - first) * half);
  const mean = splits.reduce((a, s) => a + s.pace, 0) / splits.length;
  const spread = r1((Math.sqrt(splits.reduce((a, s) => a + (s.pace - mean) ** 2, 0) / splits.length) / mean) * 100);
  const fastest = [...splits].sort((a, b) => a.pace - b.pace)[0];
  const mid = splits.slice(1, -1);
  const slowest = [...(mid.length ? mid : splits)].sort((a, b) => b.pace - a.pace)[0];
  const k1 = splits[0];
  const last = splits[splits.length - 1];
  const fastStart = k1.dev <= -4;
  const sag = slowest.dev >= 5;
  const kick = last.dev <= -3;
  const shape: Pacing["shape"] =
    fastStart && (sag || diff > 4) ? "fast start, faded" : fastStart ? "fast start, held" : diff <= -4 ? "negative" : diff >= 6 ? "positive" : "even";

  const notes: string[] = [];
  const advice: string[] = [];
  const s = (n: number) => `${Math.abs(n)} s`;
  notes.push(
    `${fmtT(time)} at ${fmtP(avgPace)}/km on average; your kms ranged from ${fmtP(fastest.pace)} (km ${fastest.n}) to ${fmtP(slowest.pace)} (km ${slowest.n}).`,
  );
  if (fastStart) notes.push(`Km 1 was ${s(k1.dev)} quicker than your average${k1.hr ? `, with your heart rate already at ${k1.hr}` : ""}.`);
  if (sag) notes.push(`Km ${slowest.n} was ${s(slowest.dev)} slower than average: that's where the race got away${slowest.hr ? ` (heart rate ${slowest.hr})` : ""}.`);
  if (kick) notes.push(`You finished with km ${last.n} ${s(last.dev)} quicker than average: there was something left.`);
  notes.push(diff <= -2 ? `Second half ${s(diff)} faster than the first.` : diff >= 2 ? `Second half ${s(diff)} slower than the first.` : "Both halves within a couple of seconds.");

  if (fastStart && (sag || kick)) {
    advice.push(`Start at goal pace, not faster: a first km ${s(k1.dev)} quick is paid back${sag ? ` in km ${slowest.n}` : " later"}, and even pacing at the same effort is usually worth a few seconds.`);
  } else if (fastStart) advice.push(`The quick start held this time, but it's a gamble: aim to run the first km within 2 s of goal pace.`);
  if (sag && slowest.n > 1 && slowest.n < splits.length) advice.push(`Plan for km ${slowest.n}: it's the hardest of a ${distanceKm < 7 ? "5k" : "race"}. Decide beforehand to press there (a runner to follow helps) rather than wait for the finish.`);
  if (kick && !fastStart) advice.push("You had a kick left: next time start lifting the pace a km earlier.");
  if (kick && fastStart) advice.push("Your fast finish says the effort was there; spread it more evenly and the same effort gives a quicker time.");
  if (!advice.length) advice.push(shape === "negative" ? "Well paced: a negative split. Keep starting like this." : "Even pacing: well judged. The way to go faster now is fitness, not pacing.");

  // Next time: the goal pace each km, the first km 1–2 s held back, the last a little quicker.
  const goal = goalSeconds && goalSeconds > 0 ? goalSeconds : time;
  const gp = goal / distanceKm;
  const n = Math.round(distanceKm);
  const next =
    n >= 3 && n <= 21
      ? {
          goal: Math.round(goal),
          splits: Array.from({ length: n }, (_, i) => ({ n: i + 1, pace: Math.round(gp + (i === 0 ? 1 : i === n - 1 ? -2 : 0) + (i > 0 && i < n - 1 ? 1 / Math.max(1, n - 2) : 0)) })),
        }
      : null;
  return { distanceKm, time, avgPace: Math.round(avgPace), splits, halves: { first: Math.round(first), second: Math.round(second), diff }, shape, spread, fastest, slowest, notes, advice, next };
}

// ---- Equivalent times and your best distance ---------------------------------------------------

export const EQUIV_DISTANCES: { name: string; m: number }[] = [
  { name: "1500 m", m: 1500 },
  { name: "Mile", m: 1609.34 },
  { name: "3k", m: 3000 },
  { name: "5k", m: 5000 },
  { name: "10k", m: 10000 },
  { name: "15k", m: 15000 },
  { name: "Half", m: 21097.5 },
  { name: "Marathon", m: 42195 },
];

export interface Equivalent {
  name: string;
  m: number;
  /** The same race scaled by Daniels' tables alone (equal endurance at every distance). */
  pure: number;
  /** With your endurance gap: what you'd run today as you are. */
  yours: number;
}

/**
 * A result's equivalents at other distances. The race fixes your fitness at its distance; your endurance gap says
 * how much longer races cost you on top of the tables (the gap's share grows with distance).
 */
export function equivalents(meters: number, seconds: number, gap: number): Equivalent[] {
  const v = vdot(meters, seconds);
  const speed = v + gap * gapShare(meters);
  return EQUIV_DISTANCES.map((d) => ({ name: d.name, m: d.m, pure: Math.round(predictTime(d.m, v)), yours: Math.round(predictTime(d.m, speed - gap * gapShare(d.m))) }));
}

export interface DistanceBest {
  name: string;
  m: number;
  race: RaceRow | null;
  vdot: number | null;
}

/**
 * Your best distance: your best race at each standard distance in the last 12 months, compared by VDOT (the tables'
 * common currency). The highest is where you're strongest; the gap to it is what the other distances could gain.
 */
export function bestDistance(races: RaceRow[], today: string): { rows: DistanceBest[]; best: DistanceBest | null; line: string } {
  const recent = races.filter((r) => r.date > addDays(today, -365));
  const STD = [
    { name: "5k", m: 5000, km: 5 },
    { name: "10k", m: 10000, km: 10 },
    { name: "Half", m: 21097.5, km: 21.0975 },
    { name: "Marathon", m: 42195, km: 42.195 },
  ];
  const rows = STD.map((s) => {
    const rs = recent.filter((r) => Math.abs(r.km - s.km) / s.km < 0.03);
    const best = rs.map((r) => ({ r, v: vdot(s.m, r.time) })).sort((a, b) => b.v - a.v)[0];
    return { name: s.name, m: s.m, race: best?.r ?? null, vdot: best ? r1(best.v) : null };
  });
  const have = rows.filter((r) => r.vdot != null);
  const best = have.sort((a, b) => b.vdot! - a.vdot!)[0] ?? null;
  const worst = have[have.length - 1];
  const line = !best
    ? "Race a 5k, 10k, half or marathon and this compares them."
    : have.length === 1
      ? `Only your ${best.name} in the last year so far: race another distance to compare.`
      : `Your ${best.name} (VDOT ${best.vdot!.toFixed(1)}) is your strongest; your ${worst.name} is ${(best.vdot! - worst.vdot!).toFixed(1)} behind it${worst.m > best.m ? ": endurance is where your biggest gains are" : ": speed is where your biggest gains are"}.`;
  return { rows: STD.map((s) => rows.find((r) => r.name === s.name)!), best, line };
}

// ---- Predictions over time ----------------------------------------------------------------------

export interface FitnessPoint {
  date: string;
  vdot: number;
}

/**
 * Your fitness week by week: race results (they're the anchor, fading over 16 weeks), the fitness you'd accepted,
 * and between them the smoothed estimate from your runs.
 */
export function fitnessLine(weekly: { week: string; smooth: number | null }[], races: { date: string; vdot: number; km?: number }[], stored: FitnessPoint[], from: string, to: string, shift = 0): FitnessPoint[] {
  const out: FitnessPoint[] = [];
  // A "race" far below your other races within six months (a long run named like one, a race practice) isn't one.
  const real = races.filter((r) => r.vdot >= Math.max(0, ...races.filter((q) => Math.abs(diffDays(q.date, r.date)) <= 182).map((q) => q.vdot)) - 6);
  for (let m = mondayOf(from); m <= to; m = addDays(m, 7)) {
    const end = addDays(m, 6);
    const st = [...stored].reverse().find((s) => s.date <= end);
    const rs = real.filter((r) => r.date <= end && r.date > addDays(end, -112) && (r.km == null || r.km < 40));
    const race = rs.length ? Math.max(...rs.map((r) => r.vdot - (diffDays(r.date, end) / 7) * 0.05)) : null;
    const w = weekly.find((p) => p.week === m)?.smooth;
    const est = w != null ? w + shift : null;
    // The estimate from runs counts as well, but never above a race by more than a point (it's the weaker evidence).
    const yearBest = real.filter((r) => r.date <= end && r.date > addDays(end, -365) && (r.km == null || r.km < 40)).reduce((a, r) => Math.max(a, r.vdot), -Infinity);
    const cap = race != null ? race + 1 : Number.isFinite(yearBest) ? yearBest + 1 : Infinity;
    const estCapped = est != null ? Math.min(est, cap) : null;
    const v = Math.max(race ?? -Infinity, st && st.date > addDays(end, -112) ? st.vdot : -Infinity, estCapped ?? -Infinity);
    if (Number.isFinite(v)) out.push({ date: m, vdot: r1(v) });
  }
  return out;
}

export interface PredictionPoint {
  date: string;
  seconds: number;
}

/** Predicted time at a distance from the fitness line (with your endurance gap for the longer races). */
export const predictionLine = (line: FitnessPoint[], meters: number, gap: number): PredictionPoint[] =>
  line.map((p) => ({ date: p.date, seconds: Math.round(predictTime(meters, p.vdot - gap * gapShare(meters))) }));

// ---- Response to training -----------------------------------------------------------------------

export interface ResponseWindow {
  start: string;
  end: string;
  /** Average km a week over the 8 weeks, and the fitness change across them. */
  km: number;
  from: number;
  to: number;
  change: number;
  /** Getting back to where you'd been (fast), or new ground. */
  kind: "regain" | "new";
}

/**
 * 8-week windows (every 4 weeks): fitness change against the km you ran. Below your previous best you're regaining
 * (quick); at or above it, it's new ground (slow): the two are told apart, as only new ground says how far you'll go.
 */
export function responseWindows(line: FitnessPoint[], weekKm: Map<string, number>, bests: { date: string; vdot: number }[]): ResponseWindow[] {
  const out: ResponseWindow[] = [];
  const at = (d: string) => {
    const pts = line.filter((p) => p.date >= addDays(d, -7) && p.date <= addDays(d, 7));
    return pts.length ? pts.reduce((a, p) => a + p.vdot, 0) / pts.length : null;
  };
  if (!line.length) return out;
  const first = line[0].date;
  const last = line[line.length - 1].date;
  for (let s = first; addDays(s, 56) <= last; s = addDays(s, 28)) {
    const e = addDays(s, 56);
    const a = at(s);
    const b = at(e);
    if (a == null || b == null) continue;
    let km = 0;
    for (let w = 0; w < 8; w++) km += weekKm.get(addDays(s, w * 7)) ?? 0;
    const prevBest = Math.max(0, ...bests.filter((x) => x.date < s).map((x) => x.vdot));
    out.push({ start: s, end: e, km: Math.round(km / 8), from: r1(a), to: r1(b), change: r1(b - a), kind: a < prevBest - 1 ? "regain" : "new" });
  }
  return out;
}

// ---- A year ahead ---------------------------------------------------------------------------------

/**
 * Marathon pace from weekly volume (Tanda 2011): pace (s/km) = 17.1 + 140·e^(−0.0053·km) + 0.55·training pace. The
 * volume part says what more km a week is worth at the marathon, other things equal.
 */
export const tandaVolumeTerm = (kmWeek: number) => 140 * Math.exp(-0.0053 * kmWeek);

export interface YearScenario {
  kmWeek: number;
  label: string;
  /** Speed fitness a year from now: likely, and a range. */
  likely: number;
  low: number;
  high: number;
  fiveK: number;
  marathon: number;
  /** Marathon fitness a year on (speed less the gap that's left). */
  marathonVdot: number;
}

export interface Outlook {
  now: number;
  gap: number;
  recentKm: number;
  /** Your new-ground gains against the model's (1 = as expected); null until there are enough windows. */
  personal: number | null;
  scenarios: YearScenario[];
  line: string;
}

/**
 * A year ahead at different volumes. Fitness approaches a ceiling with a 30-week time constant (the plans' own
 * model). The ceiling is 2 VDOT above where you are at your recent volume, raised by what more volume is worth at
 * the marathon (Tanda), with half of that carrying to shorter races; the endurance gap closes by 0.3 for every 4 weeks
 * of durable volume (70 km+). Your own new-ground response scales the gain once there's enough of it.
 * The range: half to one and a half times the likely gain.
 */
export function yearOutlook(now: number, gap: number, recentKm: number, planKm: number | null, windows: ResponseWindow[]): Outlook {
  const k52 = 1 - Math.exp(-52 / 30);
  const volGain = (km: number) => {
    const mv = now - gap;
    const t = predictTime(42195, mv);
    const faster = tandaVolumeTerm(Math.max(20, recentKm)) - tandaVolumeTerm(km);
    return vdot(42195, Math.max(t * 0.7, t - faster * 42.195)) - mv;
  };
  const headroom = (km: number) => Math.max(0.5, 2 + 0.5 * volGain(km));
  // Your response on new ground against the model's, over the windows that were new ground.
  // (Only steady training counts: 40 km a week or more, and six such windows before it's trusted.)
  const fresh = windows.filter((w) => w.kind === "new" && w.km >= 40);
  let personal: number | null = null;
  if (fresh.length >= 6) {
    const k8 = 1 - Math.exp(-8 / 30);
    const want = fresh.reduce((a, w) => a + k8 * headroom(w.km), 0);
    const got = fresh.reduce((a, w) => a + w.change, 0);
    personal = want > 0 ? Math.max(0.6, Math.min(1.5, got / want)) : null;
  }
  const kms = [...new Set([60, 80, 100, 120, ...(planKm ? [Math.round(planKm)] : [])])].sort((a, b) => a - b);
  const scenarios = kms.map((km) => {
    const gain = headroom(km) * k52 * (personal ?? 1);
    const durable = km >= 70 ? 13 : km >= 55 ? 6 : 0; // 4-week blocks in a year that build durability
    const gapEnd = Math.max(0.5, gap - 0.3 * durable * 0.5 - 0.4 * volGain(km));
    const likely = now + gain;
    return {
      kmWeek: km,
      label: planKm && Math.round(planKm) === km ? `${km} km (your plan)` : `${km} km`,
      likely: r1(likely),
      low: r1(now + gain * 0.5),
      high: r1(now + gain * 1.5),
      fiveK: Math.round(predictTime(5000, likely)),
      marathon: Math.round(predictTime(42195, likely - gapEnd)),
      marathonVdot: r1(likely - gapEnd),
    };
  });
  const plan = scenarios.find((s) => planKm && s.kmWeek === Math.round(planKm)) ?? scenarios.find((s) => s.kmWeek === 100)!;
  const line = `At ${plan.kmWeek} km a week, a year from now: fitness about ${plan.likely.toFixed(1)} (likely ${plan.low.toFixed(1)}–${plan.high.toFixed(1)}), a 5k around ${fmtT(plan.fiveK)} and a marathon around ${fmtT(plan.marathon)}.`;
  return { now: r1(now), gap: r1(gap), recentKm: Math.round(recentKm), personal: personal != null ? r1(personal) : null, scenarios, line };
}

// ---- Out of date, milestones, your own progression ----------------------------------------------

const STD4 = [
  { name: "5k", m: 5000, km: 5 },
  { name: "10k", m: 10000, km: 10 },
  { name: "Half", m: 21097.5, km: 21.0975 },
  { name: "Marathon", m: 42195, km: 42.195 },
];

export interface Staleness {
  name: string;
  m: number;
  /** Your best race at the distance (ever) and what you'd run now. */
  pb: RaceRow | null;
  now: number;
  /** Seconds the PB is behind what you'd run now (+ = out of date), and in VDOT. */
  behind: number | null;
  behindVdot: number | null;
  lastRaced: string | null;
}

/** Which race bests are out of date: each distance's PB against what your fitness now says you'd run. */
export function staleness(races: RaceRow[], speed: number, gap: number): { rows: Staleness[]; most: Staleness | null; line: string } {
  const rows = STD4.map((d) => {
    const rs = races.filter((r) => Math.abs(r.km - d.km) / d.km < 0.03);
    const pb = rs.reduce<RaceRow | null>((a, r) => (!a || r.time < a.time ? r : a), null);
    const now = Math.round(predictTime(d.m, speed - gap * gapShare(d.m)));
    const v = pb ? vdot(d.m, pb.time) : null;
    return { name: d.name, m: d.m, pb, now, behind: pb ? pb.time - now : null, behindVdot: v != null ? r1(speed - gap * gapShare(d.m) - v) : null, lastRaced: rs.length ? rs[rs.length - 1].date : null };
  });
  const raced = rows.filter((r) => r.behindVdot != null);
  const most = raced.sort((a, b) => b.behindVdot! - a.behindVdot!)[0] ?? null;
  const never = rows.filter((r) => !r.pb).map((r) => r.name);
  const line = !most
    ? "No races yet: race one and this shows which best is out of date."
    : most.behind! > 0
      ? `Your ${most.name} best (${fmtT(most.pb!.time)}) is the most out of date: your fitness now is worth ${fmtT(most.now)}, ${fmtT(most.behind!)} quicker.${never.length ? ` Never raced: ${never.join(", ")}.` : ""}`
      : `Your bests are all up to date with your fitness.${never.length ? ` Never raced: ${never.join(", ")}.` : ""}`;
  return { rows, most, line };
}

const hms = (h: number, m: number, s = 0) => h * 3600 + m * 60 + s;
/** A barrier as people say it: "17:00", "1:20", "2:50". */
export const fmtMilestone = (s: number) => (s >= 3600 && s % 60 === 0 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : fmtT(s));
export const MILESTONES: Record<string, number[]> = {
  "5k": [25, 22.5, 20, 19, 18.5, 18, 17.5, 17, 16.5, 16, 15.5, 15, 14.5].map((m) => m * 60),
  "10k": [50, 45, 42, 40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30].map((m) => m * 60),
  Half: [hms(1, 50), hms(1, 40), hms(1, 35), hms(1, 30), hms(1, 27, 30), hms(1, 25), hms(1, 22, 30), hms(1, 20), hms(1, 17, 30), hms(1, 15), hms(1, 12, 30), hms(1, 10), hms(1, 7, 30)],
  Marathon: [hms(4, 0), hms(3, 30), hms(3, 15), hms(3, 0), hms(2, 55), hms(2, 50), hms(2, 45), hms(2, 40), hms(2, 35), hms(2, 30), hms(2, 25), hms(2, 20)],
};

export interface Milestone {
  name: string;
  m: number;
  now: number;
  target: number;
  /** Speed fitness it needs (with your endurance gap as it is now), how far that is, and roughly when. */
  needVdot: number;
  awayVdot: number;
  weeks: number | null;
}

/** The next round-number barrier at each distance, how far away it is in fitness, and when at your rate. */
export function milestones(speed: number, gap: number, perYear: number | null): { rows: Milestone[]; closest: Milestone | null } {
  const rows = STD4.map((d) => {
    const now = Math.round(predictTime(d.m, speed - gap * gapShare(d.m)));
    const target = MILESTONES[d.name].find((t) => t < now - 1) ?? MILESTONES[d.name][MILESTONES[d.name].length - 1];
    const needVdot = vdot(d.m, target) + gap * gapShare(d.m);
    const away = Math.max(0, needVdot - speed);
    return { name: d.name, m: d.m, now, target, needVdot: r1(needVdot), awayVdot: r1(away), weeks: perYear && perYear > 0 ? Math.max(1, Math.round((away / perYear) * 52)) : null };
  });
  const closest = [...rows].sort((a, b) => a.awayVdot - b.awayVdot)[0] ?? null;
  return { rows, closest };
}

export interface ProgressionPoint {
  date: string;
  vdot: number;
  /** Your best so far (fitness lost to a break doesn't lower it). */
  best: number;
}

export interface Progression {
  points: ProgressionPoint[];
  /** The fitted curve: best fitness = ceiling − (ceiling − start)·e^(−years/τ). */
  ceiling: number;
  tau: number;
  at: (date: string) => number;
  /** Next year's gain at the volume you've trained at, and its range across curves that fit about as well. */
  gain: number;
  low: number;
  high: number;
  lastYear: number | null;
}

/**
 * Your own progression: your best performance each quarter (races and best efforts over 5k to the half, put on one
 * scale with your endurance gap), the best-so-far line through them, and a curve that levels off fitted to it. The
 * first quarter is left out once there are more (the first weeks of running improve too fast to extrapolate).
 */
export function progression(efforts: { date: string; m: number; seconds: number }[], gap: number, today: string): Progression | null {
  const q = (d: string) => `${d.slice(0, 4)}-${Math.floor((+d.slice(5, 7) - 1) / 3)}`;
  const byQ = new Map<string, { date: string; vdot: number }>();
  for (const e of efforts) {
    if (e.m < 4900 || e.m > 21200 || e.date > today) continue;
    const v = vdot(e.m, e.seconds) + gap * gapShare(e.m);
    const k = q(e.date);
    if (!byQ.has(k) || byQ.get(k)!.vdot < v) byQ.set(k, { date: e.date, vdot: v });
  }
  let qs = [...byQ.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (qs.length > 4) qs = qs.slice(1);
  if (qs.length < 4) return null;
  let best = 0;
  const points = qs.map((p) => ((best = Math.max(best, p.vdot)), { date: p.date, vdot: r1(p.vdot), best: r1(best) }));
  const t0 = Date.parse(points[0].date);
  const yrs = (d: string) => (Date.parse(d) - t0) / (365.25 * 86400000);
  const xsT = points.map((p) => yrs(p.date));
  const ys = points.map((p) => p.best);
  const fits: { sse: number; tau: number; A: number; B: number }[] = [];
  for (let tau = 0.3; tau <= 4.001; tau += 0.1) {
    const xs = xsT.map((t) => Math.exp(-t / tau));
    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    if (sxx < 1e-9) continue;
    const b = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx;
    if (b > 0) continue;
    const A = my - b * mx;
    if (A < Math.max(...ys)) continue;
    fits.push({ sse: xs.reduce((a, x, i) => a + (A + b * x - ys[i]) ** 2, 0), tau, A, B: -b });
  }
  if (!fits.length) return null;
  fits.sort((a, b) => a.sse - b.sse);
  const f = fits[0];
  const curve = (x: { A: number; B: number; tau: number }, t: number) => x.A - x.B * Math.exp(-t / x.tau);
  const tNow = yrs(today);
  const g = (x: { A: number; B: number; tau: number }) => curve(x, tNow + 1) - curve(x, tNow);
  // Every curve weighted by how well it fits (a likelihood with the best fit's residual spread): the gain is their
  // weighted middle, the range their 10th to 90th percentile.
  const s2 = Math.max(0.25, f.sse / Math.max(1, points.length - 3));
  const ws = fits.map((x) => ({ gain: g(x), w: Math.exp(-(x.sse - f.sse) / (2 * s2)) })).sort((a, b) => a.gain - b.gain);
  const total = ws.reduce((a, x) => a + x.w, 0);
  const pct = (q: number) => {
    let acc = 0;
    for (const x of ws) if ((acc += x.w) >= q * total) return x.gain;
    return ws[ws.length - 1].gain;
  };
  const gains = [pct(0.1), pct(0.9)];
  const bestAt = (d: string) => Math.max(0, ...points.filter((p) => p.date <= d).map((p) => p.best));
  const yearAgo = addDays(today, -365);
  return {
    points,
    ceiling: r1(f.A),
    tau: r1(f.tau),
    at: (d: string) => curve(f, yrs(d)),
    gain: r1(pct(0.5)),
    low: r1(Math.min(...gains)),
    high: r1(Math.max(...gains)),
    lastYear: points.some((p) => p.date <= yearAgo) ? r1(bestAt(today) - bestAt(yearAgo)) : null,
  };
}

/**
 * The year ahead from your own progression: its gain (at the volume you've trained at) plus what the plan's extra
 * volume adds (half of its marathon worth, as in yearOutlook). Falls back to yearOutlook's model without a curve.
 */
export function personalYear(now: number, gap: number, recentKm: number, prog: Progression | null, kms: number[]): { kmWeek: number; likely: number; low: number; high: number; fiveK: number; marathon: number }[] | null {
  if (!prog) return null;
  const k52 = 1 - Math.exp(-52 / 30);
  return kms.map((km) => {
    const mv = now - gap;
    const t = predictTime(42195, mv);
    const faster = tandaVolumeTerm(Math.max(20, recentKm)) - tandaVolumeTerm(km);
    const vol = (vdot(42195, Math.max(t * 0.7, t - faster * 42.195)) - mv) * 0.5 * k52;
    const likely = now + Math.max(0, prog.gain + vol);
    const durable = km >= 70 ? 13 : km >= 55 ? 6 : 0;
    const gapEnd = Math.max(0.5, gap - 0.15 * durable - 0.4 * vol);
    return { kmWeek: km, likely: r1(likely), low: r1(now + Math.max(0, prog.low + vol)), high: r1(now + Math.max(0, prog.high + vol)), fiveK: Math.round(predictTime(5000, likely)), marathon: Math.round(predictTime(42195, likely - gapEnd)) };
  });
}

// ---- The staircase: fitness in races --------------------------------------------------------------

export interface RaceStep {
  date: string;
  name: string;
  km: number;
  time: number;
  /** The race's own VDOT, and on one scale with your endurance gap (a marathon counts as the speed it shows). */
  raw: number;
  vdot: number;
  /** Best so far after this race, and the change it made: to your best (staircase) and to the last race (race by race). */
  best: number;
  up: number;
  change: number | null;
  pb: boolean;
}

/**
 * Your fitness measured only in races, since your first. Each race is put on one scale (its VDOT plus the share of
 * your endurance gap its distance carries), so a marathon and a 5k compare. A "race" more than 6 below your other
 * races within six months (a race practice, a long run named like one) is left out.
 */
export function raceSteps(races: RaceRow[], gap: number): RaceStep[] {
  const all = races
    .map((r) => {
      const raw = vdot(r.km * 1000, r.time);
      return { r, raw, v: raw + gap * gapShare(r.km * 1000) };
    })
    .sort((a, b) => a.r.date.localeCompare(b.r.date));
  const real = all.filter((x) => x.v >= Math.max(0, ...all.filter((q) => Math.abs(diffDays(q.r.date, x.r.date)) <= 182).map((q) => q.v)) - 6);
  let best = 0;
  let last: number | null = null;
  return real.map((x) => {
    const v = r1(x.v);
    const up = best ? Math.max(0, r1(v - best)) : v;
    const pb = v > best;
    best = Math.max(best, v);
    const change = last == null ? null : r1(v - last);
    last = v;
    return { date: x.r.date, name: x.r.name, km: x.r.km, time: x.r.time, raw: r1(x.raw), vdot: v, best: r1(best), up, change, pb };
  });
}
