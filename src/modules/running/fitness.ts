import { backend } from "@backend";
import { kvGet } from "../../core/db";
import { useDataVersion } from "../../core/events";
import { addDays, useToday } from "../../core/time";
import { useShared } from "../../core/useShared";
import { usePlanTick } from "./useRunning";
import { mondayOf, type Plan } from "./plan";
import { computeCurrent, gapShare, type CurrentExtras, type CurrentNow } from "./currentNow";
import { loadFitnessState, loadRaceFlags } from "./fitnessStore";
import { loadGarminZones, loadZoneSettings } from "./hrZones";
import { loadHealth } from "../health/data";
import { loadOverrides } from "./strava";
import { latestPredictions } from "../health/data";
import { km, parseTime, raceHistory } from "./stats";
import { loadDetails, loadReadings, loadRuns, loadShoes, type Run, type RunDetail, type Shoe } from "./strava";
import {
  estimateRun,
  garminOffset,
  judge,
  loadRatio,
  predictTime,
  projectionAt,
  slopePerWeek,
  trimp,
  vdot,
  weeklySeries,
  type RunEstimate,
  type TrendStatus,
  type Vo2Config,
  type WeekPoint,
} from "./vo2";

export const FITNESS_FILE = "fitness.json";

export interface FitnessConfig extends Vo2Config {
  /** Put estimates on your race-result (VDOT) scale, the scale the goals and predictions use. */
  calibrate: boolean;
  /** Show VO2 max numbers on Garmin's scale (needs a Garmin reading) or the race scale. Display only. */
  displayScale?: "race" | "garmin";
  /** Max heart rate from your runs until you set your own (new accounts). */
  auto?: boolean;
  /** A race result you entered: your fitness comes from it (for six months) instead of being worked out. */
  manual?: { km: number; seconds: number; date: string; name?: string } | null;
}

/**
 * No goals of your own set (a new account): your plan's A races with a goal time are the goals,
 * so the goal path, projection and "Path to …" follow the plan.
 */
export function withPlanGoals(config: FitnessConfig, plan: Plan | undefined, today: string): FitnessConfig {
  if (config.projection.milestones.length || !plan) return config;
  const ms = plan.races
    .filter((r) => r.date && r.date > today && r.target && (r.priority === "A" || /goal|main|attempt/i.test(r.role)))
    .map((r) => {
      const meters = (r.km ?? (/half/i.test(r.name) ? 21.0975 : /marathon/i.test(r.name) ? 42.195 : /10\s?k/i.test(r.name) ? 10 : /5\s?k/i.test(r.name) ? 5 : 42.195)) * 1000;
      const secs = targetTime(r.target, meters);
      return secs ? { date: r.date!, vo2: Math.round(vdot(meters, secs) * 10) / 10, label: `${r.target.replace(/^sub-?/i, "Sub-")} · ${r.name}` } : null;
    })
    .filter((m): m is { date: string; vo2: number; label: string } => !!m)
    .sort((a, b) => a.date.localeCompare(b.date));
  return ms.length ? { ...config, projection: { ...config.projection, milestones: ms } } : config;
}

/**
 * New accounts start with generic heart-rate numbers; until you set your own, the max is taken from your
 * runs (the second-highest max of the last 18 months, so one strap glitch doesn't count).
 */
export function withAutoHeartRate(config: FitnessConfig, runs: Run[], today: string): FitnessConfig {
  const generic = config.auto || (config.hrMax === 190 && config.hrRest === 55 && !config.projection.milestones.length);
  if (!generic) return config;
  const since = addDays(today, -548);
  const maxes = runs.filter((r) => r.date >= since && r.max_hr && r.max_hr > 120 && r.max_hr < 230).map((r) => r.max_hr!).sort((a, b) => b - a);
  const seen = maxes.length >= 2 ? maxes[1] : maxes[0];
  return seen && seen >= 160 ? { ...config, hrMax: Math.round(seen) } : config;
}

/** Defaults until you set your own (or your runs and Garmin fill them in): nobody's goals or heart rate in particular. */
export const DEFAULT_FITNESS: FitnessConfig = {
  hrMax: 190,
  hrRest: 55,
  calibrate: true,
  auto: true,
  projection: { start: { date: "2026-11-09", vo2: null }, milestones: [] },
};

export async function loadFitnessConfig(): Promise<FitnessConfig> {
  const text = await backend.readDataFile(FITNESS_FILE);
  if (text == null) {
    await backend.writeDataFile(FITNESS_FILE, JSON.stringify(DEFAULT_FITNESS, null, 2));
    return DEFAULT_FITNESS;
  }
  try {
    const c = JSON.parse(text) as Partial<FitnessConfig>;
    return { ...DEFAULT_FITNESS, ...c, projection: { ...DEFAULT_FITNESS.projection, ...(c.projection ?? {}) } };
  } catch {
    return DEFAULT_FITNESS;
  }
}

export async function saveFitnessConfig(c: FitnessConfig) {
  await backend.writeDataFile(FITNESS_FILE, JSON.stringify(c, null, 2));
}

/**
 * The slower end of a target like "17:15–17:30" or "2:48–2:52", in seconds.
 * Two-part times are h:mm for a half or longer, m:ss otherwise.
 */
export function targetTime(text: string, distance: number): number | null {
  const last = text.split(/[–-]/).pop()!.trim();
  const m = /(\d+):(\d{2})(?::(\d{2}))?/.exec(last);
  if (!m) return null;
  if (m[3]) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  return distance >= 21000 ? +m[1] * 3600 + +m[2] * 60 : parseTime(m[0]);
}

/** Detail splits → estimator input, preferring Strava's grade-adjusted speed. */
export function splitsFor(d: RunDetail, gap = true) {
  return d.splits.map((s) => ({ distance: s.distance, moving_time: s.moving_time, speed: (gap ? s.gap : null) ?? s.speed, hr: s.hr }));
}

export interface Fitness {
  config: FitnessConfig;
  runs: Run[];
  offset: number;
  calibration: "races" | "none" | "manual";
  /** Garmin's VO2 max runs on its own scale: how far above the race scale your readings sit. */
  garmin: { offset: number; latest: { date: string; vo2: number }; equivalent: number | null } | null;
  /** Added to VO2 max numbers when they're shown (Garmin scale), 0 on the race scale. */
  shift: number;
  estimates: RunEstimate[]; // calibrated, oldest first
  weekly: WeekPoint[];
  readings: { date: string; vo2: number }[];
  races: { date: string; name: string; vdot: number }[];
  start: { date: string; vo2: number } | null;
  project: (date: string) => number | null;
  /** The one fitness number: current fitness (races and sessions) with a plan, else the smoothed run estimate. */
  current: number | null;
  /** The smoothed estimate from runs' heart rate and pace (a weak tiebreaker at most, never a prediction basis). */
  form: number | null;
  thisWeek: { status: TrendStatus; value: number | null; projected: number | null; week: string };
  slope: number | null; // per week, last 8 weeks
  neededSlope: number | null; // per week, to the next milestone
  nextMilestone: { date: string; vo2: number; label: string } | null;
  predictions: {
    name: string;
    distance: number;
    /** The prediction shown: Garmin's when synced, else your own curve. */
    seconds: number | null;
    source: "garmin" | "own";
    /** Your own speed–endurance curve. */
    ownSeconds: number | null;
    /** The shown prediction about a month ago. */
    secondsMonthAgo: number | null;
    formSeconds: number | null;
    /** Equal-endurance (Daniels VDOT) prediction from the best recent level. */
    vdotSeconds: number | null;
    /** VDOT prediction slowed down when the marathon shape is short of what this distance needs. */
    shapeSeconds: number | null;
    /** Garmin's own prediction, when synced. */
    garminSeconds: number | null;
    /** Garmin's prediction about a month earlier. */
    garminMonthAgo: number | null;
    /** This prediction as it stood 30 days ago. */
    monthAgoSeconds: number | null;
    target: string | null;
    targetSeconds: number | null;
    /** The likely range (spec v1.4 §2): fitness ±0.3. */
    range: [number, number] | null;
    /** The VDOT this distance is predicted from: fitness less its share of the endurance gap. */
    vdotUsed: number | null;
  }[];
  /** Current fitness (spec v1.3/v1.4): the one number, its evidence and the endurance gap. Null without a plan. */
  now: CurrentNow | null;
  /** Your speed–endurance curve: time ∝ distance^k, anchored on your best recent 10k-equivalent. */
  endurance: { k: number; ten: number; anchor: string; fitted: boolean; used: string[] } | null;
  garminPredictionsDate: string | null;
  /** Runalyze-style marathon shape: is the training volume there for long races? */
  shape: MarathonShape | null;
  /** VDOT the predictions use: the better of current form and the best race in the last year. */
  predictionBasis: { vdot: number; source: "current" | "form" | "race" | "manual"; race?: { name: string; date: string; vdot: number } } | null;
  load: ReturnType<typeof loadRatio>;
  loadSeries: { date: string; acute: number; chronic: number }[];
  efficiency: { week: string; value: number | null }[];
  shoes: (Shoe & { limit: number; racing: boolean })[];
  latest: (Run & { detail: RunDetail | null; estimate: RunEstimate | null; shoe: Shoe | null }) | null;
}

const RACING = /alphafly|vaporfly|metaspeed|adios pro|endorphin pro|elite|rocket x|sc elite|supercomp elite/i;

// ---- Marathon shape -------------------------------------------------------------

export interface MarathonShape {
  total: number; // 1 = 100 %
  weekly: number;
  long: number;
  kmPerWeek: number;
  targetKm: number;
  targetLong: number;
}

const interp = (pts: [number, number][], x: number) => {
  if (x <= pts[0][0]) return pts[0][1] + ((x - pts[0][0]) * (pts[1][1] - pts[0][1])) / (pts[1][0] - pts[0][0]);
  for (let i = 1; i < pts.length; i++)
    if (x <= pts[i][0]) return pts[i - 1][1] + ((x - pts[i - 1][0]) * (pts[i][1] - pts[i - 1][1])) / (pts[i][0] - pts[i - 1][0]);
  const [a, b] = [pts[pts.length - 2], pts[pts.length - 1]];
  return b[1] + ((x - b[0]) * (b[1] - a[1])) / (b[0] - a[0]);
};

/**
 * Like Runalyze's marathon shape: weekly km over the last 26 weeks (2/3) and long
 * runs over the last 10 weeks (1/3), both against what a marathon at this VO2 max
 * needs, recent weeks counting more. Targets follow Runalyze's table
 * (VO2 max 50 → ~85 km/week and ~30 km long runs; 70 → ~124 and ~34).
 */
export interface ShapeOptions {
  /** Weeks of weekly km that count (Runalyze: about 6 months). */
  weeklyWeeks: number;
  /** Weeks of long runs that count (Runalyze: 10). */
  longWeeks: number;
  /** Long runs count from this distance (Runalyze: 13 km). */
  longMin: number;
  /** Share of the shape from weekly km (Runalyze: 2/3); the rest is long runs. */
  weeklyShare: number;
  /** Your own targets (your plan's peak week and longest run), in place of the generic table. */
  targetKm?: number;
  targetLong?: number;
}
export const SHAPE_DEFAULTS: ShapeOptions = { weeklyWeeks: 26, longWeeks: 10, longMin: 13, weeklyShare: 2 / 3 };

export function marathonShape(runs: Run[], today: string, vdotNow: number, o: ShapeOptions = SHAPE_DEFAULTS): MarathonShape {
  const targetKm = o.targetKm ?? interp([[25, 39], [50, 85], [70, 124]], vdotNow);
  const targetLong = o.targetLong ?? interp([[25, 22], [50, 30], [70, 34]], vdotNow);
  const thisMonday = mondayOf(today);
  let wSum = 0;
  let kmW = 0;
  let longW = 0;
  let lSum = 0;
  for (let i = 1; i <= Math.max(o.weeklyWeeks, o.longWeeks); i++) {
    const mon = addDays(thisMonday, -7 * i);
    const wk = runs.filter((r) => r.date >= mon && r.date < addDays(mon, 7));
    if (i <= o.weeklyWeeks) {
      const kmWeek = wk.reduce((s, r) => s + r.distance / 1000, 0);
      const w = o.weeklyWeeks + 1 - i; // recent weeks count more
      kmW += kmWeek * w;
      wSum += w;
    }
    if (i <= o.longWeeks) {
      const longest = wk.reduce((m, r) => Math.max(m, r.distance / 1000), 0);
      const lw = o.longWeeks + 1 - i;
      longW += Math.max(0, Math.min(1, (longest - o.longMin) / (targetLong - o.longMin))) * lw;
      lSum += lw;
    }
  }
  const kmPerWeek = kmW / wSum;
  const weekly = Math.min(1.5, kmPerWeek / targetKm);
  const long = longW / lSum;
  return { total: o.weeklyShare * weekly + (1 - o.weeklyShare) * long, weekly, long, kmPerWeek, targetKm, targetLong };
}

/** How much slower than the VO2 max prediction, given the shape (needs: 5k 7 %, 10k 17 %, half 43 %, marathon 100 %). */
export function shapeFactor(distance: number, shape: number): number {
  const need = distance >= 42000 ? 1 : distance >= 21000 ? 0.43 : distance >= 10000 ? 0.17 : 0.07;
  const maxPenalty = distance >= 42000 ? 0.12 : distance >= 21000 ? 0.05 : distance >= 10000 ? 0.03 : 0.02;
  return 1 + (Math.max(0, need - shape) / need) * maxPenalty;
}

// ---- Personal speed–endurance curve ---------------------------------------------

export interface RacePoint {
  date: string;
  name: string;
  distance: number; // m
  seconds: number;
}

/**
 * Riegel's time ∝ distance^k with your own k. k is fitted to your best race in
 * each distance band (≤ 7.5 km, 10 km, half, marathon) from the last 9 months:
 * runners with relatively strong endurance have a low k, speed-types a high one.
 * The curve is anchored on your best 10 km-equivalent from races in the last
 * year, or your current form when that's better.
 */
export function enduranceModel(races: RacePoint[], today: string, formTenK: number | null) {
  const DEFAULT_K = 1.07;
  const band = (m: number) => (m < 7500 ? 0 : m < 15000 ? 1 : m < 30000 ? 2 : 3);
  const recent = races.filter((r) => r.distance >= 3000 && r.date >= addDays(today, -270) && r.date <= today);
  // Best in each band by equal-endurance (VDOT) level, so a slow race in a band doesn't count.
  const best = new Map<number, RacePoint>();
  for (const r of recent) {
    const b = band(r.distance);
    const cur = best.get(b);
    if (!cur || vdot(r.distance, r.seconds) > vdot(cur.distance, cur.seconds)) best.set(b, r);
  }
  const pts = [...best.values()];
  let k = DEFAULT_K;
  let fitted = false;
  if (pts.length >= 2) {
    const xs = pts.map((p) => Math.log(p.distance));
    const ys = pts.map((p) => Math.log(p.seconds));
    const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
    const my = ys.reduce((s, y) => s + y, 0) / ys.length;
    const num = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0);
    const den = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    if (den > 0.1) {
      k = Math.min(1.12, Math.max(1.04, num / den));
      fitted = true;
    }
  }
  const year = races.filter((r) => r.distance >= 3000 && r.date >= addDays(today, -365) && r.date <= today);
  let ten: number | null = null;
  let anchor = "";
  for (const r of year) {
    const t = r.seconds * Math.pow(10000 / r.distance, k);
    if (ten == null || t < ten) {
      ten = t;
      anchor = r.name;
    }
  }
  if (formTenK != null && (ten == null || formTenK < ten)) {
    ten = formTenK;
    anchor = "current form";
  }
  if (ten == null) return null;
  const t10 = ten;
  return { k, ten: t10, anchor, fitted, used: pts.map((p) => p.name), predict: (m: number) => t10 * Math.pow(m / 10000, k) };
}

export function computeFitness(
  runs: Run[],
  details: Map<string, RunDetail>,
  readings: { date: string; vo2: number }[],
  shoes: Shoe[],
  config: FitnessConfig,
  plan: Plan | undefined,
  today: string,
  garminPredictions: { values: Record<string, number>; date: string; monthAgo?: Record<string, number> | null } | null = null,
  shapeOpts: ShapeOptions = SHAPE_DEFAULTS,
  extras: CurrentExtras | null = null,
): Fitness {
  config = withAutoHeartRate(config, runs, today);
  config = withPlanGoals(config, plan, today);
  // Raw estimates first, then calibrate to Garmin if there are readings.
  const raw: RunEstimate[] = [];
  for (const r of runs) {
    const d = details.get(r.id);
    if (!d) continue;
    const e = estimateRun(splitsFor(d, config.calc?.gap ?? true), config);
    if (e) raw.push({ id: r.id, date: r.date, name: r.name, vo2: e.vo2, n: e.n });
  }
  // Calibrate: to Garmin readings when there are any, otherwise to race results
  // from the last year (VDOT), which also puts estimates on the same scale as the goals.
  const races = plan ? raceHistory(runs, plan, config.hrMax).map((r) => ({ date: r.date, name: r.name, vdot: vdot(r.km * 1000, r.time) })) : [];
  const recentRaces = races.filter((r) => r.date >= addDays(today, -365)).map((r) => ({ date: r.date, vo2: r.vdot }));
  // Garmin readings are deliberately not used for this: Garmin's VO2 max is on a
  // different (usually higher) scale than VDOT, so shifting onto it would make every
  // race prediction too fast. They're compared separately below.
  let calibration: Fitness["calibration"] = "none";
  let offset = 0;
  const corr = config.calc?.correction ?? "auto";
  if (typeof corr === "number") {
    offset = corr;
    calibration = "manual";
  } else if (corr === "auto" && config.calibrate && recentRaces.length) {
    const o = garminOffset(recentRaces, raw, 21);
    if (o != null) {
      offset = o;
      calibration = "races";
    }
  }
  const estimates = raw.map((e) => ({ ...e, vo2: e.vo2 + offset }));
  const latestReading = readings.length ? [...readings].sort((a, b) => a.date.localeCompare(b.date))[readings.length - 1] : null;
  // Wider window than calibration used to: readings are occasional.
  const gOff = latestReading ? garminOffset(readings, estimates, 28) : null;

  const thisMonday = mondayOf(today);
  const weekly = weeklySeries(estimates, addDays(thisMonday, -51 * 7), thisMonday, config.calc?.smoothDays ?? 28);
  const current = [...weekly].reverse().find((w) => w.smooth != null)?.smooth ?? null;

  // Projection start: the fixed value, else the smoothed estimate around the start date.
  const ps = config.projection.start;
  let startVo2 = ps.vo2;
  if (startVo2 == null) {
    const around = estimates.filter((e) => e.date > addDays(ps.date, -42) && e.date <= addDays(ps.date, 7)).map((e) => e.vo2);
    const pool = around.length >= 2 ? around : estimates.slice(-6).map((e) => e.vo2);
    if (pool.length) startVo2 = [...pool].sort((a, b) => a - b)[pool.length >> 1];
  }
  const start = startVo2 != null ? { date: ps.date, vo2: startVo2 } : null;
  const project = (date: string) => (start ? projectionAt(date, start, config.projection.milestones) : null);

  const lastWithValue = [...weekly].reverse().find((w) => w.value != null && w.week >= addDays(thisMonday, -7));
  const wk = lastWithValue ?? weekly[weekly.length - 1];
  const projected = project(addDays(wk.week, 3));
  const thisWeek = {
    week: wk.week,
    value: wk.value,
    projected,
    status: projected == null ? ("no-data" as TrendStatus) : judge(wk.value, projected),
  };

  const nextMilestone = config.projection.milestones.filter((m) => m.date > today).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
  const neededSlope =
    nextMilestone && current != null ? (nextMilestone.vo2 - current) / Math.max(1, (Date.parse(nextMilestone.date) - Date.parse(today)) / (7 * 86400000)) : null;

  const DIST = [
    { name: "5k", distance: 5000, match: /5k/i },
    { name: "10k", distance: 10000, match: /10k/i },
    { name: "Half", distance: 21097.5, match: /half/i },
    { name: "Marathon", distance: 42195, match: /marathon/i },
  ];
  // Race predictions: what you can run when rested and sharp. Training-run estimates dip
  // after a marathon or in a recovery block, so the best race in the last year sets a floor.
  // Races, and any whole run at a race distance (a race named "Morning Run" still counts; a slow one can't raise the floor).
  const STD = [5, 10, 21.0975, 42.195];
  const asRaces = runs
    .filter((r) => r.date >= addDays(today, -365) && r.elapsed_time > 0 && STD.some((d) => Math.abs(r.distance / 1000 - d) / d < 0.025))
    .map((r) => {
      const d = STD.find((x) => Math.abs(r.distance / 1000 - x) / x < 0.025)!;
      return { date: r.date, name: r.name, vdot: vdot(d * 1000, r.elapsed_time) };
    });
  const bestRace = [...races.filter((r) => r.date >= addDays(today, -365)), ...asRaces].sort((a, b) => b.vdot - a.vdot)[0];
  // Current fitness (spec v1.4 §1): races and qualifying sessions; never Garmin's VO2 max or a single run's estimate.
  const now = plan && extras ? computeCurrent(plan, runs, details, { ...extras, hrMax: extras.hrMax ?? config.hrMax }, today) : null;
  const man = config.manual && config.manual.date >= addDays(today, -183) && config.manual.km > 0 && config.manual.seconds > 0 ? config.manual : null;
  const predictionBasis: Fitness["predictionBasis"] = now
    ? { vdot: now.speed, source: "current" }
    : man
    ? { vdot: vdot(man.km * 1000, man.seconds), source: "manual", race: { name: man.name ?? `${man.km} km`, date: man.date, vdot: vdot(man.km * 1000, man.seconds) } }
    : bestRace && (current == null || bestRace.vdot > current)
      ? { vdot: bestRace.vdot, source: "race", race: bestRace }
      : current != null
        ? { vdot: current, source: "form" }
        : null;
  // Marathon shape (spec v1.4 §3), for display only (it no longer changes a prediction): with a plan, your last
  // 6 weeks against your plan's own peak week and longest run, not a generic elite target.
  const ownShape: ShapeOptions = plan?.built?.peak && plan.built.longest ? { ...shapeOpts, weeklyWeeks: 6, longWeeks: 6, targetKm: plan.built.peak, targetLong: plan.built.longest } : shapeOpts;
  const shape = predictionBasis ? marathonShape(runs, today, predictionBasis.vdot, ownShape) : null;
  // Main prediction: your own speed–endurance curve from your recent races (like
  // Garmin's, it lets your marathon be relatively slower or faster than your 10k).
  const raceRows = plan ? raceHistory(runs, plan, config.hrMax) : [];
  const endurance = enduranceModel(
    raceRows.map((r) => ({ date: r.date, name: r.name, distance: r.km * 1000, seconds: r.time })),
    today,
    current != null ? predictTime(10000, current) : null,
  );
  // The same prediction as it stood a month ago (races and form up to then), for the trend.
  const then = addDays(today, -30);
  const formThen = [...weekly].reverse().find((w) => w.week <= mondayOf(then) && w.smooth != null)?.smooth ?? null;
  const enduranceThen = enduranceModel(
    raceRows.filter((r) => r.date <= then).map((r) => ({ date: r.date, name: r.name, distance: r.km * 1000, seconds: r.time })),
    then,
    formThen != null ? predictTime(10000, formThen) : null,
  );
  const predictions = DIST.map((d) => {
    const race = plan?.races.find((r) => d.match.test(r.name) && r.date && r.date >= today);
    const targetSeconds = race?.target ? targetTime(race.target, d.distance) : null;
    const vdotSeconds = predictionBasis ? predictTime(d.distance, predictionBasis.vdot) : null;
    if (now) {
      // Spec v1.4 §3: one prediction per distance from your fitness less the share of the endurance gap that
      // distance pays (5k none, 10k 0.15, half 0.4, marathon all of it), with a range of fitness ±0.3.
      const v = now.speed - now.gapNow * gapShare(d.distance);
      const vThen = now.monthAgo != null ? now.monthAgo - now.gapNow * gapShare(d.distance) : null;
      const t = predictTime(d.distance, v);
      return {
        name: d.name,
        distance: d.distance,
        seconds: t,
        source: "own" as const,
        ownSeconds: t,
        secondsMonthAgo: vThen != null ? predictTime(d.distance, vThen) : null,
        vdotSeconds,
        shapeSeconds: null,
        formSeconds: current != null ? predictTime(d.distance, current) : null,
        garminSeconds: garminPredictions?.values[d.name] ?? null,
        garminMonthAgo: garminPredictions?.monthAgo?.[d.name] ?? null,
        monthAgoSeconds: vThen != null ? predictTime(d.distance, vThen) : null,
        target: race?.target ? `${race.name.trim()}: ${race.target}` : null,
        targetSeconds,
        range: [predictTime(d.distance, v + 0.3), predictTime(d.distance, v - 0.3)] as [number, number],
        vdotUsed: Math.round(v * 10) / 10,
      };
    }
    return {
      name: d.name,
      distance: d.distance,
      // One prediction: your own curve, from your races and hard efforts. Garmin's predictor is kept as a
      // cross-check (garminSeconds), and used only when there's nothing of your own to go on.
      seconds: endurance ? endurance.predict(d.distance) : vdotSeconds ?? garminPredictions?.values[d.name] ?? null,
      source: (endurance || vdotSeconds != null || !garminPredictions?.values[d.name] ? "own" : "garmin") as "garmin" | "own",
      ownSeconds: endurance ? endurance.predict(d.distance) : vdotSeconds,
      secondsMonthAgo: enduranceThen ? enduranceThen.predict(d.distance) : vdotSeconds == null && garminPredictions?.values[d.name] ? garminPredictions?.monthAgo?.[d.name] ?? null : null,
      vdotSeconds,
      shapeSeconds: vdotSeconds != null && shape ? vdotSeconds * shapeFactor(d.distance, shape.total) : null,
      formSeconds: current != null ? predictTime(d.distance, current) : null,
      garminSeconds: garminPredictions?.values[d.name] ?? null,
      garminMonthAgo: garminPredictions?.monthAgo?.[d.name] ?? null,
      monthAgoSeconds: enduranceThen ? enduranceThen.predict(d.distance) : null,
      target: race?.target ? `${race.name.trim()}: ${race.target}` : null,
      targetSeconds,
      range: null,
      vdotUsed: predictionBasis?.vdot ?? null,
    };
  });

  // Training load, per day.
  const daily = new Map<string, number>();
  for (const r of runs) daily.set(r.date, (daily.get(r.date) ?? 0) + trimp(r.moving_time, r.avg_hr, config));
  const dailyArr = [...daily.entries()].map(([date, load]) => ({ date, load }));
  const load = loadRatio(dailyArr, today);
  const loadSeries: Fitness["loadSeries"] = [];
  for (let d = addDays(today, -83); d <= today; d = addDays(d, 1)) {
    const l = loadRatio(dailyArr, d);
    loadSeries.push({ date: d, acute: l.acute, chronic: l.chronic });
  }

  // Aerobic efficiency on easy runs: metres per heartbeat.
  const easy = runs.filter((r) => r.avg_hr && r.avg_hr < 0.78 * config.hrMax && r.distance >= 6000 && r.moving_time > 0);
  const efficiency = weekly.map((w) => {
    const xs = easy.filter((r) => mondayOf(r.date) === w.week).map((r) => (r.distance / r.moving_time) * 60 / r.avg_hr!);
    return { week: w.week, value: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null };
  });

  const shoeList = shoes
    .filter((s) => !s.retired)
    .map((s) => ({ ...s, racing: RACING.test(s.name), limit: RACING.test(s.name) ? 500 : 800 }))
    .sort((a, b) => b.km / b.limit - a.km / a.limit);

  const lastRun = runs.length ? runs[runs.length - 1] : null;
  const latest = lastRun
    ? {
        ...lastRun,
        detail: details.get(lastRun.id) ?? null,
        estimate: estimates.find((e) => e.id === lastRun.id) ?? null,
        shoe: shoes.find((s) => s.id === lastRun.gear_id) ?? null,
      }
    : null;

  // Garmin scale: anchored so that today's estimate shows exactly Garmin's latest
  // VO2 max (one number everywhere), when that reading is recent. Otherwise the
  // typical gap between readings and nearby estimates.
  const recentReading = latestReading && latestReading.date >= addDays(today, -28) ? latestReading : null;
  const anchorOff = recentReading && current != null ? recentReading.vo2 - current : gOff;
  const garminScale = latestReading && anchorOff != null ? { offset: anchorOff, latest: latestReading, equivalent: current != null ? current + anchorOff : null } : null;

  return {
    config,
    runs,
    offset,
    calibration,
    garmin: garminScale,
    // VDOT is shown as VDOT (spec v1.4): on Garmin's scale only if you chose that.
    shift: config.displayScale === "garmin" && garminScale ? garminScale.offset : 0,
    estimates,
    weekly,
    readings,
    races,
    start,
    project,
    // The one fitness number (spec v1.4 §1): current fitness from races and sessions when there's a plan; the
    // smoothed run-by-run estimate ("form") otherwise, which is kept separately below.
    current: now ? now.speed : current,
    form: current,
    thisWeek,
    slope: slopePerWeek(weekly),
    neededSlope,
    nextMilestone,
    predictions,
    predictionBasis,
    now,
    endurance: endurance ? { k: endurance.k, ten: endurance.ten, anchor: endurance.anchor, fitted: endurance.fitted, used: endurance.used } : null,
    garminPredictionsDate: garminPredictions?.date ?? null,
    shape,
    load,
    loadSeries,
    efficiency,
    shoes: shoeList,
    latest,
  };
}

/** Everything the fitness views need, recomputed when runs or settings change. */
// Fitness is worked out once per set of inputs and plan, however many cards show it.
let cfgTick = 0;
if (typeof window !== "undefined") window.addEventListener("cc:fitness-config", () => cfgTick++);
const fitMemo = new WeakMap<object, Map<Plan | undefined, Fitness>>();

export function useFitness(plan: Plan | undefined): Fitness | undefined {
  const today = useToday();
  const version = useDataVersion("running");
  const healthVersion = useDataVersion("health");
  const tick = usePlanTick();
  const fitVersion = useDataVersion("fitness");
  const from = addDays(today, -430);
  const { data } = useShared(`fitness:${version}:${healthVersion}:${fitVersion}:${today}:${cfgTick}:${tick}`, () =>
    Promise.all([
      loadRuns("2024-01-01"),
      loadDetails(from),
      loadReadings(),
      loadShoes(),
      loadFitnessConfig(),
      latestPredictions(),
      kvGet<Partial<ShapeOptions> | null>("shape.settings", null),
      Promise.all([loadFitnessState(), loadRaceFlags(), loadZoneSettings(), loadGarminZones(), loadHealth(40), loadOverrides()]),
    ]),
  );
  if (!data) return undefined;
  let byPlan = fitMemo.get(data);
  if (!byPlan) fitMemo.set(data, (byPlan = new Map()));
  const hit = byPlan.get(plan);
  if (hit) return hit;
  const [runs, details, readings, shoes, config, garminPred, shapeSet, [stored, flags, zs, gz, health, overrides]] = data;
  const so: ShapeOptions = { ...SHAPE_DEFAULTS, ...pickShape(shapeSet) };
  const extras = currentExtras(plan, stored, flags, zs, gz, health, overrides);
  const f = computeFitness(runs, details, readings, shoes, config, plan, today, garminPred, so, extras);
  if (byPlan.size > 4) byPlan.clear();
  byPlan.set(plan, f);
  return f;
}

/** What current fitness needs beyond runs: what's stored, your race flags, your own heart rates (before Garmin's), wellness. */
export function currentExtras(
  plan: Plan | undefined,
  stored: CurrentExtras["stored"],
  flags: Record<string, string>,
  zs: { lthr?: number | null; hrMax?: number | null } | null,
  gz: { lthr?: number | null; hrMax?: number | null } | null,
  health: CurrentExtras["health"],
  overrides?: Map<string, string>,
): CurrentExtras {
  return {
    stored,
    flags,
    lthr: zs?.lthr ?? plan?.built?.hr?.lthr ?? gz?.lthr ?? null,
    hrMax: zs?.hrMax ?? plan?.built?.hr?.max ?? gz?.hrMax ?? null,
    health,
    overrides,
  };
}

/** The marathon-shape settings you chose (Fitness → shape, or Analysis). */
export function pickShape(v: Partial<ShapeOptions> | null | undefined): Partial<ShapeOptions> {
  if (!v) return {};
  const out: Partial<ShapeOptions> = {};
  for (const k of ["weeklyWeeks", "longWeeks", "longMin", "weeklyShare"] as const) if (typeof v[k] === "number") out[k] = v[k];
  return out;
}

export function fitnessConfigChanged() {
  window.dispatchEvent(new Event("cc:fitness-config"));
}

export const fmtVo2 = (v: number | null | undefined) => (v == null ? "–" : v.toFixed(1));
/** A VO2 max number as shown: shifted onto Garmin's scale when that's chosen. */
export const showVo2 = (f: Fitness, v: number | null | undefined) => (v == null ? "–" : (v + f.shift).toFixed(1));
export { km };
