/**
 * Pacelife for Claude: a read-only connector (MCP, the Model Context Protocol, over HTTP) that lets you
 * ask Claude about your running: your history, how you've improved, your plan and your predicted paces.
 *
 * You turn it on in the app (Settings → Claude), which makes a private link; you add that link to Claude
 * as a custom connector. It only reads. Runs that came through Strava's API are left out (Strava doesn't
 * allow its API data to be given to AI); runs from Garmin, Apple Health and your own Strava archive are in.
 */
import type { Database } from "sql.js";
import { getContext, setContext, type Creds } from "./appBackend";
import { firstChangeableMonday, loadPlan, mondayOf, upcomingRaces, type Plan } from "../../src/modules/running/plan";
import { computeFitness, currentExtras, loadFitnessConfig, pickShape, SHAPE_DEFAULTS, targetTime, type Fitness, type ShapeOptions } from "../../src/modules/running/fitness";
import { loadFitnessState, loadRaceFlags } from "../../src/modules/running/fitnessStore";
import { loadGarminZones, loadZoneSettings } from "../../src/modules/running/hrZones";
import { gapShare, projectRace } from "../../src/modules/running/currentNow";
import { checkPace } from "../../src/modules/running/paceGuard";
import type { CurrentNow } from "../../src/modules/running/currentNow";
import { forecastWeek, raceKm } from "../../src/modules/running/forecast";
import { pacesFor } from "../../src/modules/running/planBuilder";
import { predictTime, vdot } from "../../src/modules/running/vo2";
import { loadDetails, loadOtherActivities, loadOverrides, loadReadings, type Run, type RunDetail } from "../../src/modules/running/strava";
import { latestPredictions, type HealthDay } from "../../src/modules/health/data";
import { summarize } from "../../src/modules/health/wellness";
import { kvGet, db as appDb } from "../../src/core/db";
import { addDays } from "../../src/core/time";
import { loadHistory, updateHistory, versionLabel, type PlanHistory } from "../../src/modules/running/planHistory";
import { methodCheck, fmtPace as mcPace, fmtTime as mcTime, type Baseline, type Niggle, type WeeklyLights, type BlockReview } from "../../src/modules/running/methodCheck";
import { versionOn } from "../../src/modules/running/planHistory";
import { raceHistory } from "../../src/modules/running/stats";
import { analysePacing, bestDistance, equivalents, fitnessLine, fmtP as olP, fmtT as olT, fmtMilestone, milestones, raceSteps, personalYear, predictionLine, progression, responseWindows, staleness, yearOutlook } from "../../src/modules/running/outlook";
import { collectEfforts, PB_DISTANCES } from "../../src/modules/running/pbs";
import { adherenceByBlock, adherenceByVersion, currentBuild, finished, longestBuild, rolling, streaks, weeklyHistory } from "../../src/modules/running/historyStats";

export interface Copy {
  db: Database;
  files: Record<string, string>;
  creds: Creds;
}

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

// ---- Formatting ------------------------------------------------------------------------------

const clock = (s: number | null | undefined) => {
  if (s == null || !Number.isFinite(s)) return null;
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const x = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
};
const pace = (secPerKm: number | null | undefined) => (secPerKm && Number.isFinite(secPerKm) ? `${clock(secPerKm)}/km` : null);
const r1 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const src = (id: string) => (id.startsWith("g") ? "Garmin" : id.startsWith("hk") ? "Apple Health" : id.startsWith("sx") ? "Strava archive" : "other");
const pacesOut = (v: number) => {
  const p = pacesFor(v);
  const range = (a: [number, number]) => `${clock(a[0])}–${clock(a[1])}/km`;
  return {
    vdot: r1(v),
    easy: range(p.easy),
    long_run: range(p.long),
    recovery: range(p.recovery),
    marathon: pace(p.mp),
    half_marathon: pace(p.hmp),
    threshold: pace(p.threshold),
    ten_k: pace(p.tenk),
    five_k: pace(p.fivek),
    interval_vo2max: pace(p.interval),
  };
};

// ---- Reading your data (the app's own code, on a copy of your data) ---------------------------

/**
 * Your runs for the connector: Garmin's, then your Strava archive's and Apple Health's where Garmin doesn't
 * have the same run (within 5 minutes). Never rows from Strava's API.
 */
async function connectorRuns(from: string): Promise<Run[]> {
  const near = (cond: string) => `EXISTS (SELECT 1 FROM strava_activities s WHERE (${cond}) AND s.start_epoch BETWEEN a.start_epoch - 300 AND a.start_epoch + 300)`;
  return appDb.select<Run>(
    `SELECT id, date, start_local, COALESCE((SELECT json_extract(k.value, '$.name') FROM kv k WHERE k.key = 'run.meta.' || a.id), name) AS name,
            sport, distance, moving_time, elapsed_time, elevation, avg_hr, max_hr, workout_type, polyline, gear_id
     FROM strava_activities a
     WHERE date >= ? AND (
       a.id LIKE 'g%'
       OR (a.id LIKE 'sx%' AND NOT ${near("s.id LIKE 'g%'")})
       OR (a.id LIKE 'hk%' AND NOT ${near("s.id LIKE 'g%' OR s.id LIKE 'sx%'")})
     )
     ORDER BY start_local`,
    [from],
  );
}

interface World {
  today: string;
  plan: Plan | null;
  planError: string | null;
  runs: Run[];
  details: Map<string, RunDetail>;
  fitness: Fitness | null;
  overrides: Map<string, string>;
  /** Garmin's daily wellness numbers (resting HR, HRV, sleep, Body Battery). */
  health: HealthDay[];
  /** The fitness every pace comes from (spec v1.3), as stored in the app. */
  current: CurrentNow["state"] | null;
  /** Plan history (spec v1.6): versions, frozen weeks, block summaries, brought up to date in memory. */
  history: PlanHistory;
}

async function readWorld(today: string): Promise<World> {
  let plan: Plan | null = null;
  let planError: string | null = null;
  try {
    const r = await loadPlan();
    plan = r.plan;
    planError = r.error;
  } catch (e) {
    planError = `No plan could be read (${(e as Error)?.message ?? e}).`;
  }
  const runs = await connectorRuns("2015-01-01");
  const allDetails = await loadDetails("2015-01-01");
  const details = new Map([...allDetails].filter(([id]) => /^(g|hk|sx)/.test(id)));
  const overrides = await loadOverrides().catch(() => new Map<string, string>());
  const health = await appDb.select<HealthDay>("SELECT * FROM health_daily ORDER BY date").catch(() => [] as HealthDay[]);
  const current = await loadFitnessState().catch(() => null);
  let fitness: Fitness | null = null;
  try {
    const [readings, config, garminPred, shapeSet, flags, zs, gz] = await Promise.all([
      loadReadings(),
      loadFitnessConfig(),
      latestPredictions(),
      kvGet<Partial<ShapeOptions> | null>("shape.settings", null),
      loadRaceFlags().catch(() => ({})),
      loadZoneSettings().catch(() => null),
      loadGarminZones().catch(() => null),
    ]);
    const so: ShapeOptions = { ...SHAPE_DEFAULTS, ...pickShape(shapeSet) };
    const recent = runs.filter((r) => r.date >= "2024-01-01");
    // Current fitness the way the app works it out (spec v1.4 §1): races and qualifying sessions, never Garmin.
    const extras = plan ? currentExtras(plan, current, flags, zs, gz, health.filter((h) => h.date >= addDays(today, -40)), overrides) : null;
    fitness = computeFitness(recent, details, readings, [], config, plan ?? undefined, today, garminPred, so, extras);
  } catch {
    fitness = null;
  }
  let history = await loadHistory().catch(() => ({ versions: [], weeks: {}, blocks: [] }) as PlanHistory);
  if (plan?.weeks.length) {
    // What the app would save on opening, worked out here without saving (the connector is read-only).
    const hist = current?.history ?? [];
    const weekly = fitness?.weekly ?? [];
    const fitnessAt = (d: string) => {
      const s = [...hist].reverse().find((h) => h.date <= d);
      if (s && hist[0] && d >= hist[0].date) return Math.round(s.vdot * 10) / 10;
      const p = [...weekly].reverse().find((x) => x.week <= d && x.smooth != null);
      return p?.smooth != null ? Math.round((p.smooth + (fitness?.shift ?? 0)) * 10) / 10 : null;
    };
    history = updateHistory(history, plan, runs, overrides, today, {
      changeFrom: firstChangeableMonday(today),
      fitnessAt,
      recovery: health.map((x) => ({ date: x.date, hrv: x.hrv, rhr: x.rhr, sleep_secs: x.sleep_secs })),
      details,
    }).history;
  }
  return { today, plan, planError, runs, details, fitness, overrides, health, current, history };
}

/** Opens the app's code on your copy, runs `f`, and puts back whatever was open before (a sync, say). */
async function withCopy<T>(copy: Copy, f: () => Promise<T>): Promise<T> {
  const prev = getContext();
  setContext({ db: copy.db, files: copy.files, writes: [], creds: copy.creds, saveCreds: async () => {} });
  try {
    return await f();
  } finally {
    setContext(prev);
  }
}

// ---- The tools ---------------------------------------------------------------------------------

const runRow = (w: World, r: Run) => {
  const est = w.fitness?.estimates.find((e) => e.id === r.id);
  return {
    id: r.id,
    date: r.date,
    start: r.start_local,
    name: r.name,
    km: r2(r.distance / 1000),
    moving_time: clock(r.moving_time),
    pace: r.distance > 0 ? pace(r.moving_time / (r.distance / 1000)) : null,
    avg_hr: r.avg_hr ? Math.round(r.avg_hr) : null,
    max_hr: r.max_hr ? Math.round(r.max_hr) : null,
    elevation_m: r.elevation != null ? Math.round(r.elevation) : null,
    race: r.workout_type === 1 || undefined,
    fitness_estimate_vdot: est ? r1(est.vo2 + (w.fitness?.shift ?? 0)) : undefined,
    source: src(r.id),
  };
};

function weekOut(w: World, monday: string) {
  if (!w.plan) return null;
  const fw = forecastWeek(w.plan, monday, w.runs, w.overrides);
  return {
    week_starting: monday,
    plan_week: fw.week ? `${fw.week.week}` : null,
    phase: fw.week?.phase ?? null,
    planned_km: fw.plannedKm,
    done_km: r1(fw.actualKm),
    notes: fw.week?.notes || undefined,
    days: fw.days.map((d) => ({
      date: d.date,
      day: d.dow,
      planned: d.text || "Rest",
      kind: d.kind,
      planned_km: d.km,
      target_pace: d.pace ?? undefined,
      race: d.race ? { name: d.race.name, target: d.race.target || null } : undefined,
      done: d.runs.length ? d.runs.map((r) => ({ id: r.id, name: r.name, km: r2(r.distance / 1000), pace: r.distance ? pace(r.moving_time / (r.distance / 1000)) : null, avg_hr: r.avg_hr ? Math.round(r.avg_hr) : null })) : undefined,
      edited_by_you: d.edited || undefined,
      pace_check: paceCheckOut(w, d.text, fw.week?.phase ?? "", d.date, d.runs.length > 0),
    })),
  };
}

/** Spec v1.4 §4: a session more than 2% faster than its zone at current fitness is flagged (the app puts it back on the zone). */
function paceCheckOut(w: World, text: string | null, phase: string, date: string, done: boolean) {
  const now = w.fitness?.now;
  if (!now || done || date < w.today) return undefined;
  const b = w.plan?.built;
  const goal = b?.dist === "marathon" && b.target ? targetTime(b.target, 42195) : null;
  const i = checkPace(text, { speed: now.speed, marathon: now.speed - now.gapNow, inSpecific: /specific/i.test(phase), goalMarathonSec: goal });
  return i ? `Too fast: ${i.zone} ${i.was} is ${Math.round(i.faster * 100)}% faster than the zone at fitness ${now.speed}. Should be ${i.now}.` : undefined;
}

const PREDICT = [
  { name: "5K", m: 5000 },
  { name: "10K", m: 10000 },
  { name: "Half marathon", m: 21097.5 },
  { name: "Marathon", m: 42195 },
];

function predictionsOut(w: World) {
  const f = w.fitness;
  if (!f) return null;
  return f.predictions.map((p) => ({
    distance: p.name,
    predicted: clock(p.seconds),
    range: p.range ? `${clock(p.range[0])}–${clock(p.range[1])}` : undefined,
    predicted_pace: p.seconds ? pace(p.seconds / (p.distance / 1000)) : null,
    from_vdot: r1(p.vdotUsed),
    a_month_ago: clock(p.monthAgoSeconds ?? p.secondsMonthAgo),
    your_target: p.target || undefined,
    // The alternatives, labelled (spec v1.4 §2): not the prediction.
    details: {
      pure_vdot_equivalent: clock(p.vdotSeconds),
      garmin_race_predictor: clock(p.garminSeconds),
    },
  }));
}

/**
 * The goal race against fitness (spec v1.4 §5): what the goal needs on the speed scale (a marathon goal's VDOT plus
 * the endurance gap expected on race day) and what's projected for race day from current fitness and the plan.
 */
function goalFitness(w: World) {
  const b = w.plan?.built;
  const now = w.fitness?.now;
  if (!b || !b.raceDate) return null;
  const meters = b.dist === "marathon" ? 42195 : b.dist === "half" ? 21097.5 : b.dist === "10k" ? 10000 : 5000;
  const sec = b.target ? targetTime(b.target, meters) : null;
  const p = now ? projectRace(w.plan!, now.speed, now.gapNow, meters, b.raceDate, w.today) : null;
  const gapDay = p && meters >= 21000 ? p.gapDay : 0;
  const needed = sec ? vdot(meters, sec) + gapDay * gapShare(meters) : null;
  return {
    vdot_needed_for_goal: r1(needed),
    vdot_projected_by_race: p ? p.vdotDay : r1(b.vdotEnd),
    endurance_gap_expected_on_race_day: p && meters >= 21000 ? p.gapDay : undefined,
    projected_time: p ? clock(p.day) : undefined,

  };
}

/** This week's sessions as run against the paces they were planned at (spec v1.4 §6). */
/** A race's pacing, advice for next time and equivalents (null for a run that isn't a race). */
function raceAnalysis(w: World, r: Run) {
  if (!w.plan) return null;
  const race = raceHistory(w.runs.filter((x) => x.date === r.date), w.plan, w.fitness?.config.hrMax).find((x) => x.id === r.id);
  if (!race) return null;
  const now = w.fitness?.now;
  const gap = now?.gapNow ?? 2.9;
  const pred = now ? predictTime(race.km * 1000, now.speed - gap * gapShare(race.km * 1000)) : null;
  const p = analysePacing(r, w.details.get(r.id), race.km, pred ? Math.max(Math.min(pred, race.time), Math.round(race.time * 0.99)) : race.time);
  return {
    distance_km: race.km,
    time: olT(race.time),
    vdot: r1(vdot(race.km * 1000, race.time)),
    pacing: p
      ? { shape: p.shape, average_pace: olP(p.avgPace), halves: { first: olP(p.halves.first), second: olP(p.halves.second), second_half_minus_first_s: p.halves.diff }, km_paces: p.splits.map((x) => ({ km: x.n, pace: olP(x.pace), vs_average_s: x.dev, hr: x.hr })), what_happened: p.notes, next_time: p.advice, next_time_splits: p.next ? { goal: olT(p.next.goal), per_km: p.next.splits.map((x) => olP(x.pace)) } : null }
      : null,
    equivalents: equivalents(race.km * 1000, race.time, gap).map((e) => ({ distance: e.name, tables: olT(e.pure), with_your_endurance_gap: olT(e.yours) })),
  };
}

/** Predictions over time, your best distance, how you've responded to training and a year ahead. */
function outlookOut(w: World) {
  const f = w.fitness;
  if (!f || !w.plan) return {};
  const now = f.now;
  const races = raceHistory(w.runs, w.plan, f.config.hrMax);
  const line = fitnessLine(
    f.weekly.map((p) => ({ week: p.week, smooth: p.smooth })),
    races.map((r) => ({ date: r.date, vdot: vdot(r.km * 1000, r.time), km: r.km })),
    (w.current?.history ?? []).filter((h) => h.kind !== "start").map((h) => ({ date: h.date, vdot: h.vdot })),
    addDays(w.today, -476),
    w.today,
    f.shift,
  );
  const weekKm = new Map<string, number>();
  for (const r of w.runs) weekKm.set(mondayOf(r.date), (weekKm.get(mondayOf(r.date)) ?? 0) + r.distance / 1000);
  const windows = responseWindows(line, weekKm, races.filter((r) => r.km < 40).map((r) => ({ date: r.date, vdot: vdot(r.km * 1000, r.time) })));
  const m0 = mondayOf(w.today);
  let recent = 0;
  for (let k = 1; k <= 8; k++) recent += weekKm.get(addDays(m0, -7 * k)) ?? 0;
  const ahead = w.plan.weeks.filter((x) => x.start >= m0 && x.start < addDays(m0, 364)).map((x) => ((x.kmMin ?? 0) + (x.kmMax ?? x.kmMin ?? 0)) / 2 || +x.km || 0);
  const planKm = ahead.length >= 8 ? Math.round(ahead.reduce((a, b) => a + b, 0) / ahead.length) : null;
  const gap = now?.gapNow ?? 2.9;
  const o = yearOutlook(now?.speed ?? f.current ?? 50, gap, recent / 8, planKm, windows);
  const bd = bestDistance(races, w.today);
  const nowV = now?.speed ?? f.current ?? 50;
  const efforts = [
    ...collectEfforts(w.runs, w.details).map((e) => ({ date: e.date, m: PB_DISTANCES.find((x) => x.name === e.name)!.m, seconds: e.seconds })),
    ...races.map((r) => ({ date: r.date, m: r.km * 1000, seconds: r.time })),
  ];
  const prog = progression(efforts, gap, w.today);
  const personal = personalYear(nowV, gap, recent / 8, prog, o.scenarios.map((x) => x.kmWeek));
  const planRow = personal?.find((x) => x.kmWeek === (planKm ?? 100));
  const st = staleness(races, nowV, gap);
  const ms = milestones(nowV, gap, planRow ? planRow.likely - nowV : (o.scenarios.find((x) => /plan/.test(x.label)) ?? o.scenarios[0]).likely - nowV);
  const year = line.filter((p) => p.date >= addDays(w.today, -364));
  const monthly = (m: number) => predictionLine(year, m, gap).filter((p, i, xs) => i === xs.length - 1 || p.date.slice(5, 7) !== xs[i + 1]?.date.slice(5, 7)).map((p) => ({ month: p.date.slice(0, 7), time: clock(p.seconds) }));
  return {
    prediction_history_monthly: { "5k": monthly(5000), "10k": monthly(10000), half: monthly(21097.5), marathon: monthly(42195), note: "From your fitness each month (races, accepted fitness, run estimates) with today's endurance gap." },
    best_distance: { line: bd.line, by_distance: bd.rows.map((x) => ({ distance: x.name, vdot: x.vdot, race: x.race ? { name: x.race.name, date: x.race.date, time: olT(x.race.time) } : null })) },
    response_to_training: windows.map((x) => ({ from: x.start, to: x.end, km_per_week: x.km, fitness_from: x.from, fitness_to: x.to, change: x.change, kind: x.kind === "new" ? "new ground" : "regaining after a break" })),
    fitness_in_races: raceSteps(races, gap).map((x, i) => ({ date: x.date, race: x.name, km: x.km, time: olT(x.time), vdot: x.raw, on_one_scale: x.vdot, best_so_far: x.best, new_best: x.pb, step_up: i === 0 ? null : x.pb ? x.up : 0, vs_previous_race: x.change })),
    most_out_of_date: { line: st.line, by_distance: st.rows.map((x) => ({ distance: x.name, best: x.pb ? { time: olT(x.pb.time), date: x.pb.date } : null, worth_now: olT(x.now), behind: x.behind == null ? null : x.behind > 0 ? olT(x.behind) : "up to date", behind_vdot: x.behindVdot, last_raced: x.lastRaced })) },
    next_milestones: { closest: ms.closest ? `sub-${fmtMilestone(ms.closest.target)} ${ms.closest.name}` : null, by_distance: ms.rows.map((x) => ({ distance: x.name, now: olT(x.now), next: `sub-${fmtMilestone(x.target)}`, vdot_needed: x.needVdot, vdot_away: x.awayVdot, weeks_at_projected_rate: x.weeks })) },
    your_progression: prog
      ? { quarterly_best: prog.points.map((x) => ({ date: x.date, vdot: x.vdot, best_so_far: x.best })), levelling_off_towards: prog.ceiling, time_constant_years: prog.tau, last_12_months: prog.lastYear, next_year_at_your_volume: { gain: prog.gain, range: `${prog.low}–${prog.high}` }, by_volume: personal?.map((x) => ({ km_per_week: x.kmWeek, fitness: x.likely, range: `${x.low}–${x.high}`, five_k: olT(x.fiveK), marathon: olT(x.marathon) })) }
      : null,
    year_ahead: { line: o.line, personal_response_factor: o.personal, scenarios: o.scenarios.map((x) => ({ km_per_week: x.label, fitness: x.likely, range: `${x.low}–${x.high}`, five_k: olT(x.fiveK), marathon: olT(x.marathon) })), model: "Fitness approaches a volume-dependent ceiling with a 30-week time constant; more volume raises it (Tanda's marathon model), the endurance gap closes with durable weeks; the range is half to 1.5× the likely gain." },
  };
}

function weekVsPlan(w: World): string[] | "no-data" {
  const now = w.fitness?.now;
  if (!w.plan || !now) return "no-data";
  const fw = forecastWeek(w.plan, mondayOf(w.today), w.runs, w.overrides);
  const out: string[] = [];
  for (const d of fw.days) {
    const ev = now.evidence.find((e) => e.date === d.date && e.kind !== "race");
    const m = /(\d+\s*×\s*[\d.]+\s*(?:min|km|m)\b)[^]*?at (\d):(\d\d)(?:[–-](\d):(\d\d))?/.exec(d.text ?? "");
    if (!ev || !m || ev.pace == null) continue;
    const lo = +m[2] * 60 + +m[3];
    const hi = m[4] ? +m[4] * 60 + +m[5] : lo;
    const verdict = ev.pace < lo - 1 ? "ahead" : ev.pace > hi + 1 ? "behind" : "on plan";
    out.push(`${m[1].replace(/\s+/g, "")}: ${(pace(ev.pace) ?? "").replace("/km", "")} vs ${m[2]}:${m[3]}${m[4] ? `–${m[4]}:${m[5]}` : ""} planned → ${verdict}`);
  }
  return out.length ? out : "no-data";
}

function weeklyTotals(runs: Run[], fromMonday: string, toMonday: string) {
  const out: { week_starting: string; km: number; runs: number; longest_km: number; time: string | null }[] = [];
  for (let m = fromMonday; m <= toMonday; m = addDays(m, 7)) {
    const e = addDays(m, 6);
    const rs = runs.filter((r) => r.date >= m && r.date <= e);
    out.push({
      week_starting: m,
      km: r1(rs.reduce((a, r) => a + r.distance, 0) / 1000) ?? 0,
      runs: rs.length,
      longest_km: r1(Math.max(0, ...rs.map((r) => r.distance / 1000))) ?? 0,
      time: clock(rs.reduce((a, r) => a + r.moving_time, 0)),
    });
  }
  return out;
}

/** Best times for the standard distances: ever, this year, the last 90 days, and quarter by quarter. */
function bestsOut(w: World) {
  const names = ["400m", "1/2 mile", "1K", "1 mile", "2 mile", "5K", "10K", "15K", "10 mile", "20K", "Half-Marathon", "30K", "Marathon"];
  const byName = new Map<string, { time: number; date: string; id: string }[]>();
  const runById = new Map(w.runs.map((r) => [r.id, r]));
  for (const [id, d] of w.details) {
    const r = runById.get(id);
    if (!r) continue;
    for (const b of d.bestEfforts ?? []) {
      if (!names.includes(b.name) || !(b.time > 0)) continue;
      const a = byName.get(b.name) ?? [];
      a.push({ time: b.time, date: r.date, id });
      byName.set(b.name, a);
    }
  }
  const best = (xs: { time: number; date: string; id: string }[]) => (xs.length ? xs.reduce((a, b) => (b.time < a.time ? b : a)) : null);
  const show = (b: { time: number; date: string; id: string } | null) => (b ? { time: clock(b.time), date: b.date, run_id: b.id } : null);
  const quarter = (d: string) => `${d.slice(0, 4)} Q${Math.floor((+d.slice(5, 7) - 1) / 3) + 1}`;
  return names
    .filter((n) => byName.has(n))
    .map((n) => {
      const xs = byName.get(n)!;
      const qs = new Map<string, { time: number; date: string; id: string }[]>();
      for (const x of xs) qs.set(quarter(x.date), [...(qs.get(quarter(x.date)) ?? []), x]);
      return {
        distance: n,
        all_time: show(best(xs)),
        last_365_days: show(best(xs.filter((x) => x.date >= addDays(w.today, -365)))),
        last_90_days: show(best(xs.filter((x) => x.date >= addDays(w.today, -90)))),
        by_quarter: [...qs].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([q, v]) => ({ quarter: q, best: clock(best(v)!.time) })),
      };
    });
}

type Args = Record<string, unknown>;
const str = (a: Args, k: string) => (typeof a[k] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a[k] as string) ? (a[k] as string) : null);
const int = (a: Args, k: string, d: number, max: number) => Math.max(1, Math.min(max, Math.floor(Number(a[k] ?? d)) || d));

const TOOLS: { name: string; description: string; inputSchema: object; run: (w: World, a: Args) => unknown }[] = [
  {
    name: "get_overview",
    description:
      "Start here. A summary of the runner right now: current fitness (VDOT) and its trend, predicted race times, training paces, the plan and where they are in it (this week planned vs done), upcoming races and goals, recent volume and training load.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (w) => {
      const f = w.fitness;
      const m0 = mondayOf(w.today);
      const weeks = weeklyTotals(w.runs, addDays(m0, -11 * 7), m0);
      const done = weeks.slice(0, -1);
      const avg = (xs: typeof done) => r1(xs.reduce((a, x) => a + x.km, 0) / Math.max(1, xs.length));
      const now = f?.now ?? null;
      const v = f?.predictionBasis?.vdot ?? f?.current ?? null;
      const paceV = now ? now.state.vdot : v;
      return {
        today: w.today,
        current_fitness: now
          ? {
              vdot: now.speed,
              from: now.sources,
              confirmed: now.speed <= now.state.vdot,
              paces_from_vdot: now.state.vdot,
              pending_update_waiting_for_the_runner:
                now.assessment.mode !== "auto" && now.assessment.proposed != null && now.assessment.proposed > now.speed
                  ? { to: now.assessment.proposed, from: now.assessment.sources.slice(0, 3).map((e) => e.label), note: "Not used for predictions or paces until the runner accepts it in the app." }
                  : null,
              set_on: now.state.setOn,
              endurance_gap: now.gapNow,
              marathon_vdot: now.marathon,
              gap_measured_at: now.gap ? { race: now.gap.race.trim(), date: now.gap.date, measured: now.gap.measured, hill_correction_s: now.gap.hillSec, durability_blocks: now.gap.blocks, idle_blocks: now.gap.idle } : null,
              note:
                now.speed > now.state.vdot
                  ? `Races and sessions say ${now.speed}; paces stay on ${now.state.vdot} until the runner accepts the update in the app.`
                  : "Every training pace comes from this number; marathon pace and long runs from it less the endurance gap.",
            }
          : null,
        fitness: f
          ? {
              vdot_now: r1(f.current),
              vdot_used_for_predictions: r1(v),
              basis: now ? `races and qualifying sessions: ${now.sources.join(", ")}` : f.predictionBasis?.source === "race" ? `a recent race (${f.predictionBasis.race?.name}, ${f.predictionBasis.race?.date})` : f.predictionBasis?.source === "manual" ? "set by you" : "current form from runs",
              change_per_week_last_8_weeks: now ? now.perWeek : r2(f.slope),
              needed_per_week_for_next_goal: r2(f.neededSlope),
              next_goal: f.nextMilestone ? { date: f.nextMilestone.date, vdot: r1(f.nextMilestone.vo2), label: f.nextMilestone.label } : null,
              this_week_vs_projection: weekVsPlan(w),
              garmin_vo2max: f.garmin ? { latest: f.garmin.latest.vo2, date: f.garmin.latest.date, note: "Garmin's VO2 max, on its own scale: not VDOT, and not used for anything here." } : null,
              training_load: f.load,
              marathon_shape: f.shape ?? undefined,
            }
          : null,
        predicted_race_times: predictionsOut(w),
        training_paces: paceV ? pacesOut(paceV) : null,
        plan: w.plan
          ? {
              title: w.plan.title,
              built_in_app: w.plan.built ? { goal: w.plan.built.goal ?? "race", race: w.plan.built.raceName, race_date: w.plan.built.raceDate, target: w.plan.built.target || null, level: w.plan.built.level, days_per_week: w.plan.built.days, vdot_at_start: r1(w.plan.built.vdot), ...goalFitness(w) } : null,
              this_week: weekOut(w, m0),
              note: w.planError ?? undefined,
            }
          : { note: w.planError ?? "No plan." },
        upcoming_races: w.plan ? upcomingRaces(w.plan, w.today).slice(0, 6).map((r) => ({ name: r.name.trim(), date: r.date, days_to_go: r.days, target: r.target || null, role: r.role || null, priority: r.priority ?? null })) : [],
        volume: { last_4_weeks_avg_km: avg(done.slice(-4)), last_12_weeks_avg_km: avg(done), this_week_km_so_far: weeks[weeks.length - 1].km, total_runs_on_record: w.runs.length, first_run_on_record: w.runs[0]?.date ?? null },
      };
    },
  },
  {
    name: "get_plan",
    description:
      "The training plan week by week: each day's planned session (with its target pace and km), what was actually run that day, the phase and the week's planned vs done km. Also the plan's phases, races, pace zones and rules. Defaults to 2 weeks back and 8 ahead; up to 40 weeks.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "First day (YYYY-MM-DD); its week is included. Default: two weeks ago." },
        to: { type: "string", description: "Last day (YYYY-MM-DD). Default: eight weeks ahead." },
      },
      additionalProperties: false,
    },
    run: (w, a) => {
      if (!w.plan) return { error: w.planError ?? "No plan." };
      let from = mondayOf(str(a, "from") ?? addDays(w.today, -14));
      const to = mondayOf(str(a, "to") ?? addDays(w.today, 56));
      if ((Date.parse(to) - Date.parse(from)) / (7 * 864e5) > 40) from = addDays(to, -40 * 7);
      const weeks = [];
      for (let m = from; m <= to; m = addDays(m, 7)) weeks.push(weekOut(w, m));
      return {
        title: w.plan.title,
        phases: w.plan.phases,
        races: w.plan.races.map((r) => ({ name: r.name.trim(), date: r.date, target: r.target || null, role: r.role || null, priority: r.priority ?? null })),
        pace_zones: w.plan.paces.map((p) => ({ zone: p.zone, pace: p.now, later: p.autumn !== p.now ? p.autumn : undefined, heart_rate: p.hr || undefined, use: p.use })),
        rules: w.plan.rules,
        weeks,
      };
    },
  },
  {
    name: "get_runs",
    description:
      "Runs in a date range, newest first: distance, time, pace, heart rate, elevation, and a fitness estimate (VDOT) for runs with enough data. Default the last 60 days, up to 400 runs.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "YYYY-MM-DD. Default: 60 days ago." },
        to: { type: "string", description: "YYYY-MM-DD. Default: today." },
        limit: { type: "integer", description: "At most this many (default 100, max 400)." },
        min_km: { type: "number", description: "Only runs at least this long." },
      },
      additionalProperties: false,
    },
    run: (w, a) => {
      const from = str(a, "from") ?? addDays(w.today, -60);
      const to = str(a, "to") ?? w.today;
      const min = Number(a.min_km ?? 0) * 1000 || 0;
      const rs = w.runs.filter((r) => r.date >= from && r.date <= to && r.distance >= min).reverse();
      const lim = int(a, "limit", 100, 400);
      return { from, to, count: rs.length, shown: Math.min(lim, rs.length), runs: rs.slice(0, lim).map((r) => runRow(w, r)) };
    },
  },
  {
    name: "get_run",
    description: "One run in detail: kilometre splits (pace, grade-adjusted pace, heart rate, elevation), watch laps (workout reps), best efforts, and what the plan had for that day.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The run's id from get_runs or get_plan." } }, required: ["id"], additionalProperties: false },
    run: (w, a) => {
      const r = w.runs.find((x) => x.id === a.id);
      if (!r) return { error: "No run with that id (runs from Strava's connection aren't available here)." };
      const d = w.details.get(r.id);
      const day = w.plan ? forecastWeek(w.plan, mondayOf(r.date), w.runs, w.overrides).days.find((x) => x.date === r.date) : null;
      return {
        ...runRow(w, r),
        planned_that_day: day ? { session: day.text || "Rest", kind: day.kind, km: day.km, target_pace: day.pace ?? undefined } : null,
        splits: d?.splits.map((s, i) => ({ km: i + 1, distance_m: Math.round(s.distance), pace: s.speed ? pace(1000 / s.speed) : null, grade_adjusted_pace: s.gap ? pace(1000 / s.gap) : null, hr: s.hr ? Math.round(s.hr) : null, elevation_change_m: s.elev != null ? r1(s.elev) : null })),
        laps: d?.laps?.map((l, i) => ({ lap: i + 1, km: r2(l.distance / 1000), time: clock(l.moving_time), pace: l.speed ? pace(1000 / l.speed) : null, hr: l.hr ? Math.round(l.hr) : null })),
        best_efforts: d?.bestEfforts.map((b) => ({ distance: b.name, time: clock(b.time) })),
        race_analysis: raceAnalysis(w, r),
      };
    },
  },
  {
    name: "get_progress",
    description:
      "How the runner has improved: weekly volume (km, runs, longest run), the fitness (VDOT) trend week by week, aerobic efficiency, training load (acute vs chronic), and best times for standard distances (ever, last year, last 90 days, quarter by quarter). Default 26 weeks, up to 156.",
    inputSchema: { type: "object", properties: { weeks: { type: "integer", description: "How many weeks back (default 26, max 156)." } }, additionalProperties: false },
    run: (w, a) => {
      const n = int(a, "weeks", 26, 156);
      const m0 = mondayOf(w.today);
      const from = addDays(m0, -(n - 1) * 7);
      const f = w.fitness;
      const fit = f ? new Map(f.weekly.map((p) => [p.week, p])) : new Map();
      return {
        weeks: weeklyTotals(w.runs, from, m0).map((x) => {
          const p = fit.get(x.week_starting);
          return { ...x, fitness_vdot: p?.smooth != null ? r1(p.smooth + (f?.shift ?? 0)) : null };
        }),
        aerobic_efficiency: f?.efficiency.filter((e) => e.week >= from && e.value != null).map((e) => ({ week_starting: e.week, value: r2(e.value) })),
        training_load_weekly: f?.loadSeries.filter((p, i, xs) => p.date >= from && (i === xs.length - 1 || new Date(p.date + "T12:00").getDay() === 0)).map((p) => ({ date: p.date, acute: r1(p.acute), chronic: r1(p.chronic) })),
        best_times: bestsOut(w),
        races: f?.races.map((r) => ({ date: r.date, name: r.name, vdot: r1(r.vdot) })),
      };
    },
  },
  {
    name: "get_history",
    description:
      "The runner's whole training history across every plan version: weekly km since the first run (with the plan as it was planned that week, and key sessions done), plan versions with their dates, streaks (50 km+ weeks, weeks with every key session, weeks without a break), 4/12/52-week averages, the longest unbroken build, adherence per plan version and per block, and stored block summaries. Past weeks are fixed as they were planned.",
    inputSchema: { type: "object", properties: { weeks: { type: "integer", description: "How many weeks of the weekly list (default 26, max 400)." } }, additionalProperties: false },
    run: (w, a) => {
      const h = w.history;
      const ws = finished(weeklyHistory(w.runs, h, mondayOf(w.today)), w.today);
      const n = int(a, "weeks", 26, 400);
      const st = streaks(ws);
      const b = currentBuild(ws);
      const lb = longestBuild(ws);
      const vl = new Map(h.versions.map((v) => [v.n, versionLabel(v)]));
      const streakOut = (x: { now: number; best: number; since: string | null }) => ({ now: x.now, best: x.best, since: x.since });
      return {
        plan_versions: h.versions.map((v) => ({ version: v.n, label: versionLabel(v), method: v.method, title: v.title, start: v.start, end: v.end })),
        rolling_km_per_week: { last_4: rolling(ws, 4), last_12: rolling(ws, 12), last_52: rolling(ws, 52) },
        streaks: { weeks_50km_plus: streakOut(st.km50), weeks_all_key_sessions: streakOut(st.allKeys), weeks_without_a_break: streakOut(st.noGaps), break_means: "3 days or more in a row without a run" },
        current_build: b ? { from: b.start, weekly_km: b.km } : null,
        longest_build: lb ? { from: lb.start, to: lb.end, weekly_km: lb.km } : null,
        adherence_by_version: adherenceByVersion(h).map((x) => ({ version: x.label, weeks: x.weeks, planned_km: x.plannedKm, done_km: x.doneKm, km_pct: x.kmPct, key_sessions_pct: x.keyPct, long_runs_pct: x.longPct })),
        adherence_by_block: adherenceByBlock(h).map((x) => ({ block: x.label, from: x.start, to: x.end, version: vl.get(x.version), km_pct: x.kmPct, key_sessions_pct: x.keyPct, long_runs_pct: x.longPct })),
        block_summaries: h.blocks.map((x) => x.text),
        weeks: ws.slice(-n).map((x) => ({
          week_starting: x.start,
          km: x.km,
          runs: x.runs,
          longest_km: x.longest,
          plan: x.plan
            ? {
                version: vl.get(x.plan.version),
                phase: x.plan.phase,
                planned_km: x.plan.plannedKm,
                key_sessions: x.plan.keys.map((k) => ({ date: k.date, type: k.type, status: k.status, ran_on: k.ranOn })),
              }
            : null,
        })),
      };
    },
  },
  {
    name: "get_method_check",
    description:
      "Is the training method working? (Spec v1.6 review module.) The plan's method and settings, the baseline stored before it started, signals A–G with a traffic light and one line each (A marathon-pace heart rate normalised to a reference pace, B long-run durability, C pace at HR 145 on daily runs, D threshold checks, E speed checks, F checkpoint races against their flags, G load and recovery), the block review's verdict and suggested actions, and the stored Monday lights and block reviews.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (w) => {
      if (!w.plan) return { error: "No plan." };
      const b = await kvGet<Baseline | null>("method.baseline.v1", null);
      const method = w.plan.built?.method ?? "standard";
      const ms = w.plan.built?.ms ?? null;
      const v = versionOn(w.history, w.today);
      const head = { method, plan_version: v ? versionLabel(v) : null, method_start: w.plan.built?.start ?? null, settings: ms };
      if (!b) return { ...head, baseline: null, note: method === "ms" ? "The baseline is stored when the app next opens." : "The method check starts once the plan is switched to the MS method (Plan › Plan › Method)." };
      const [cfg, others, niggles, weekly, blocks] = await Promise.all([
        loadFitnessConfig().catch(() => null),
        loadOtherActivities(addDays(w.today, -60)),
        kvGet<Niggle[]>("method.niggles.v1", []),
        kvGet<WeeklyLights[]>("method.weekly.v1", []),
        kvGet<BlockReview[]>("method.reviews.v1", []),
      ]);
      const plan = w.plan;
      const plannedOn = (d: string) => w.history.weeks[mondayOf(d)]?.days.find((x) => x.date === d)?.text ?? forecastWeek(plan, mondayOf(d), [], w.overrides).days.find((x) => x.date === d)?.text ?? null;
      const mc = methodCheck(
        { runs: w.runs.filter((r) => r.date >= addDays(w.today, -200)), details: w.details, plannedOn, health: w.health, others, history: w.history, niggles, hr: { hrMax: cfg?.hrMax ?? 190, hrRest: cfg?.hrRest ?? 50 }, races: plan.races, today: w.today },
        b,
      );
      return {
        ...head,
        baseline: {
          stored_on: b.setOn,
          speed_vdot: b.speedVdot,
          endurance_gap: b.gap,
          marathon_vdot: b.marathonVdot,
          reference_pace: mcPace(b.refPace),
          bpm_per_m_s: b.k,
          mp_hr_at_reference: b.mpHrAtRef,
          threshold_pace_at_hr_184: b.thresholdPace ? mcPace(b.thresholdPace) : null,
          pace_at_hr_145: b.easyPaceAt145 ? mcPace(b.easyPaceAt145) : null,
          long_run_drift_pct: b.longDrift,
          speed_check: b.speedPace ? { pace: mcPace(b.speedPace), hr: b.speedHr } : null,
          volume_4wk_km: b.vol4,
          hrv_7d: b.hrv7,
          resting_hr_30d: b.rhr30,
        },
        verdict: mc.review.verdict,
        verdict_line: mc.review.line,
        actions: mc.review.actions.map((a) => ({ action: a.label, why: a.why })),
        signals: (["A", "B", "C", "D", "E", "F", "G"] as const).map((i) => {
          const sg = mc.signals[i];
          return { signal: i, name: sg.name, light: sg.light, trend: sg.trend, line: sg.line, baseline: sg.baseline, latest: sg.latest, unit: sg.unit || undefined, points: sg.points.slice(-12) };
        }),
        recovery: mc.recovery,
        checkpoints: mc.checkpoints.map((c) => ({ race: c.name, date: c.date, expected: mcTime(c.expected), flag_if_slower_than: mcTime(c.flag), result: c.time ? mcTime(c.time) : null, flagged: c.flagged, marathon_gap_measured: c.gap })),
        monday_lights: weekly.slice(-8).map((x) => ({ monday: x.monday, lights: x.lights })),
        block_reviews: blocks.slice(-6),
      };
    },
  },
  {
    name: "get_wellness",
    description:
      "Daily wellness from Garmin for a date range: resting heart rate, HRV (last night's average, the 7-day average, status and the balanced range), sleep (hours and score) and Body Battery (high and low). Plus, for resting HR, HRV, sleep and Body Battery: the last 7 and 30 days' averages and the lowest and highest 30-day average on record. Defaults to the last 30 days; up to 800 days.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "First day (YYYY-MM-DD). Default: 30 days ago." },
        to: { type: "string", description: "Last day (YYYY-MM-DD). Default: today." },
      },
      additionalProperties: false,
    },
    run: (w, a) => {
      const to = str(a, "to") ?? w.today;
      let from = str(a, "from") ?? addDays(to, -29);
      if (from < addDays(to, -799)) from = addDays(to, -799);
      if (!w.health.length) return { error: "No daily wellness data from Garmin yet: connect Garmin in Pacelife (Settings → Garmin) and let it sync." };
      const sum = (k: Parameters<typeof summarize>[1], round: (x: number | null) => number | null) => {
        const s = summarize(w.health, k, w.today);
        const p = (x: { value: number; period_end: string } | null) => (x ? { value: round(x.value), period_end: x.period_end } : null);
        return { last_7_days: round(s.last_7_days), last_30_days: round(s.last_30_days), lowest_30_day_average: p(s.lowest_30_day_average), highest_30_day_average: p(s.highest_30_day_average) };
      };
      return {
        from,
        to,
        history_from: w.health.find((h) => h.rhr != null || h.hrv != null)?.date ?? w.health[0].date,
        days: w.health
          .filter((h) => h.date >= from && h.date <= to)
          .map((h) => ({
            date: h.date,
            resting_hr: h.rhr != null ? Math.round(h.rhr) : null,
            hrv_last_night_ms: h.hrv != null ? Math.round(h.hrv) : null,
            hrv_7_day_avg_ms: h.hrv_week != null ? Math.round(h.hrv_week) : null,
            hrv_status: h.hrv_status ? h.hrv_status.toLowerCase().replace(/_/g, " ") : null,
            hrv_balanced_range_ms: h.hrv_low != null && h.hrv_high != null ? `${Math.round(h.hrv_low)}–${Math.round(h.hrv_high)}` : null,
            sleep_hours: h.sleep_secs != null ? r1(h.sleep_secs / 3600) : null,
            sleep_score: h.sleep_score != null ? Math.round(h.sleep_score) : null,
            body_battery_high: h.bb_high != null ? Math.round(h.bb_high) : null,
            body_battery_low: h.bb_low != null ? Math.round(h.bb_low) : null,
          })),
        averages: {
          resting_hr: sum("rhr", r1),
          hrv_last_night_ms: sum("hrv", r1),
          sleep_hours: sum("sleep_secs", (x) => (x == null ? null : r1(x / 3600))),
          sleep_score: sum("sleep_score", r1),
          body_battery_high: sum("bb_high", r1),
        },
      };
    },
  },
  {
    name: "get_projections",
    description:
      "Predicted race times and paces now, how they've moved over the last month, the speed–endurance model behind them, and for each upcoming race: the projected fitness on race day (if the plan's trend holds), the time that projects to, and the goal.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (w) => {
      const f = w.fitness;
      if (!f) return { error: "Not enough runs with heart rate to work out fitness yet." };
      const now = f.now;
      const v = f.predictionBasis?.vdot ?? f.current;
      const paceV = now ? now.state.vdot : v;
      const races = w.plan
        ? upcomingRaces(w.plan, w.today)
            .filter((r) => r.date)
            .slice(0, 6)
            .map((r) => {
              const km = r.km ?? raceKm(r.name);
              if (!km || v == null) return { name: r.name.trim(), date: r.date, distance_km: km, goal: r.target || null };
              // Spec v1.4 §2: today and race day from the same model; race day from the fitness projected for it.
              const p = now ? projectRace(w.plan!, now.speed, now.gapNow, km * 1000, r.date!, w.today) : null;
              const tNow = p ? p.today : predictTime(km * 1000, v);
              return {
                name: r.name.trim(),
                date: r.date,
                distance_km: km,
                goal: r.target || null,
                predicted_if_raced_today: clock(tNow),
                projected_vdot_on_race_day: p ? p.vdotDay : r1(f.project(r.date!)),
                endurance_gap_on_race_day: p && km >= 21 ? p.gapDay : undefined,
                projected_time_on_race_day: p ? clock(p.day) : null,
                range_on_race_day: p ? `${clock(p.range[0])}–${clock(p.range[1])}` : undefined,
                race_pace_now: pace(tNow / km),
              };
            })
        : [];
      const b = w.plan?.built;
      const goal = goalFitness(w);
      return {
        vdot_used: r1(v),
        basis: now ? { vdot: now.speed, source: now.speed > now.state.vdot ? "races and qualifying sessions" : "your accepted fitness", from: now.sources } : f.predictionBasis,
        predictions: predictionsOut(w),
        endurance_model: now
          ? {
              speed_vdot: now.speed,
              endurance_gap: now.gapNow,
              marathon_vdot: now.marathon,
              measured_at: now.gap ? `${now.gap.race.trim()} (${now.gap.date}), ${now.gap.hillSec ? `corrected ${now.gap.hillSec} s for its climbing` : "flat"}` : "not measured yet: the usual gap",
              share_of_gap_by_distance: { "5k": 0, "10k": 0.15, half: 0.4, marathon: 1 },
            }
          : f.endurance
            ? { exponent_k: r2(f.endurance.k), ten_k_anchor: clock(f.endurance.ten), anchor: f.endurance.anchor, fitted_from_your_races: f.endurance.fitted }
            : null,
        paces_now: paceV ? pacesOut(paceV) : null,
        pending_fitness_update:
          now && now.assessment.mode !== "auto" && now.assessment.proposed != null && now.assessment.proposed > now.speed
            ? { to: now.assessment.proposed, from: now.speed, evidence: now.assessment.sources.slice(0, 3).map((e) => e.label), note: "Waiting for the runner to accept it in the app: predictions and paces stay on the current value until then.", paces_at_it: pacesOut(now.assessment.proposed) }
            : undefined,
        plan_goal: goal,
        paces_at_plan_goal: goal?.vdot_needed_for_goal ? pacesOut(goal.vdot_needed_for_goal) : b?.vdotEnd ? pacesOut(b.vdotEnd) : null,
        races,
        standard_times_at_current_vdot: v ? PREDICT.map((p) => ({ distance: p.name, time: clock(predictTime(p.m, v)) })) : null,
        ...outlookOut(w),
      };
    },
  },
];

const INSTRUCTIONS =
  "Pacelife holds this runner's training plan and runs. Call get_overview first, then get_progress for improvement over time, get_plan for the plan (planned vs done), get_runs and get_run for specific runs, get_projections for predicted times and paces, and get_wellness for Garmin's daily resting heart rate, HRV, sleep and Body Battery. VDOT is Jack Daniels' running-fitness number; paces are min:sec per km. Read-only. Runs from Strava's API connection are not included.";

// ---- The protocol ----------------------------------------------------------------------------

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

/** One MCP request over HTTP (JSON responses, no streaming). `open` gives a fresh copy of your data. */
export async function mcpResponse(req: Request, open: () => Promise<Copy>, today: string): Promise<Response> {
  const headers = { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" };
  if (req.method === "GET") return new Response("This is a Pacelife connector for Claude: add this address in Claude (Settings → Connectors → Add custom connector).", { status: 405, headers: { allow: "POST", "content-type": "text/plain" } });
  if (req.method === "DELETE") return new Response(null, { status: 204 });
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  let body: Rpc | Rpc[];
  try {
    body = (await req.json()) as Rpc | Rpc[];
  } catch {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }), { status: 400, headers });
  }
  const list = Array.isArray(body) ? body : [body];
  let copy: Copy | null = null;
  let world: World | null = null;
  const out: unknown[] = [];
  try {
    for (const m of list) {
      if (m.id === undefined || m.id === null) continue; // notifications: nothing to answer
      const reply = (result: unknown) => out.push({ jsonrpc: "2.0", id: m.id, result });
      const fail = (code: number, message: string) => out.push({ jsonrpc: "2.0", id: m.id, error: { code, message } });
      switch (m.method) {
        case "initialize": {
          const asked = String(m.params?.protocolVersion ?? "");
          reply({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "Pacelife", title: "Pacelife", version: "1.0.0" }, instructions: INSTRUCTIONS });
          break;
        }
        case "ping":
        case "logging/setLevel":
          reply({});
          break;
        // Not offered, but some clients ask anyway: empty lists rather than errors.
        case "resources/list":
          reply({ resources: [] });
          break;
        case "resources/templates/list":
          reply({ resourceTemplates: [] });
          break;
        case "prompts/list":
          reply({ prompts: [] });
          break;
        case "completion/complete":
          reply({ completion: { values: [] } });
          break;
        case "tools/list":
          reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) });
          break;
        case "tools/call": {
          const t = TOOLS.find((x) => x.name === m.params?.name);
          if (!t) {
            fail(-32602, `Unknown tool: ${String(m.params?.name)}`);
            break;
          }
          try {
            copy ??= await open();
            const c = copy;
            const result = await withCopy(c, async () => {
              world ??= await readWorld(today);
              return t.run(world, (m.params?.arguments as Args) ?? {});
            });
            reply({ content: [{ type: "text", text: JSON.stringify(result) }], isError: !!(result && typeof result === "object" && "error" in result) });
          } catch (e) {
            reply({ content: [{ type: "text", text: `Couldn't read your Pacelife data: ${(e as Error)?.message ?? e}` }], isError: true });
          }
          break;
        }
        default:
          fail(-32601, `Method not found: ${String(m.method)}`);
      }
    }
  } finally {
    copy?.db.close();
  }
  if (!out.length) return new Response(null, { status: 202 });
  // A session id on the first answer (the link is the key; the id only keeps clients that expect one happy).
  const session: Record<string, string> = list.some((m) => m.method === "initialize") ? { "mcp-session-id": crypto.randomUUID() } : {};
  return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), { headers: { ...headers, ...session } });
}
