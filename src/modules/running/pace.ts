import { parseTime } from "./stats";
import { hrRange } from "./targets";
import type { ForecastDay } from "./forecast";
import type { Run, RunDetail } from "./strava";

/**
 * "Pace on point": how close each run was to the pace the plan asked for.
 *
 * Easy and long runs are judged on the whole run, where slower than the range
 * still counts as on point (easy is a ceiling, not a target). Sessions with a
 * pace (reps, threshold, marathon-pace blocks) are judged on the work only:
 * the watch laps that look like reps, or else the fastest kilometres that add
 * up to the work distance.
 */

export type PaceVerdict = "on-point" | "slightly-fast" | "too-fast" | "slightly-slow" | "too-slow";

export interface PaceCheck {
  runId: string;
  date: string;
  /** What was measured: "whole run", "4 work laps", "fastest 6 km". */
  measured: string;
  target: [number, number]; // s/km, fast..slow
  actual: number; // s/km
  /** Seconds per km outside the range: negative = faster, positive = slower, 0 = inside. */
  off: number;
  verdict: PaceVerdict;
  /** 0–100. */
  score: number;
  /** Share of the work laps or km inside the range (when the work could be split up). */
  inRange: number | null;
  plannedKm: number | null;
  ranKm: number;
  /** Sessions: pace of the quickest and slowest work segment (rep or km), s/km. */
  fastest: number | null;
  slowest: number | null;
  /** Sessions only. */
  session: boolean;
  /** A run outside the plan: the training zone its work was judged against. */
  autoZone?: string;
  /**
   * Judged on heart rate. Values are then stored as negative bpm, so that
   * "smaller = harder" holds for both and the scoring and charts work unchanged.
   */
  unit?: "bpm";
  /** Sessions judged on watch laps: the work's average heart rate (distance-weighted), when the laps have it. */
  hr?: number | null;
}

const TOLERANCE = 3; // s/km either side of the range still counts as on point

/** "3:46–3:50" → [226, 230]; "4:05" → [222, 248]? no: a single pace gets ±3 s. */
export function paceRange(text: string | null): [number, number] | null {
  if (!text) return null;
  const m = /(\d{1,2}:\d{2})(?:\s*[–-]\s*(\d{1,2}:\d{2}))?/.exec(text);
  if (!m) return null;
  const a = parseTime(m[1])!;
  const b = m[2] ? parseTime(m[2])! : a;
  return [Math.min(a, b), Math.max(a, b)];
}

/** Work distance in a session's text, km: "5 × 1 km", "6 × 3 min", "last 6 at", "16 at", "25 min T". */
export function workKm(text: string, pace: number): { km: number; rep: number | null } | null {
  const reps = /(\d+)\s*×\s*([\d.,]+)\s*(km|m|min|s)\b/.exec(text);
  if (reps) {
    const n = +reps[1];
    const size = parseFloat(reps[2].replace(",", ""));
    const repKm = reps[3] === "km" ? size : reps[3] === "m" ? size / 1000 : reps[3] === "min" ? (size * 60) / pace : size / pace;
    return { km: n * repKm, rep: repKm };
  }
  const seg = /(?:last\s+)?(\d+(?:\.\d+)?)\s*(?:km\s*)?at\b/i.exec(text);
  if (seg && !/^\d+(?:\.\d+)?\s*km\s*$/i.test(seg[0])) return { km: +seg[1], rep: null };
  const tempo = /(\d+)\s*min\s*T\b/i.exec(text);
  if (tempo) return { km: (+tempo[1] * 60) / pace, rep: null };
  return null;
}

type Lap = NonNullable<RunDetail["laps"]>[number];
/**
 * The work in a session's watch laps when the laps aren't one per rep: the watch's 1 km auto-laps inside 3 km reps,
 * say. Runs of consecutive quick laps (quicker than `quick` s/km) are the reps; they count if there are 2 or more
 * about the right length, or if together they're about the work distance.
 */
function quickLapWork(laps: Lap[], repKm: number | null, totalKm: number | null, quick: number): Lap[] | null {
  const fast = (l: Lap) => l.distance >= 150 && l.moving_time / (l.distance / 1000) < quick;
  const blocks: Lap[][] = [];
  let cur: Lap[] = [];
  for (const l of laps) {
    if (fast(l)) cur.push(l);
    else if (cur.length) (blocks.push(cur), (cur = []));
  }
  if (cur.length) blocks.push(cur);
  if (!blocks.length) return null;
  const km = (b: Lap[]) => b.reduce((a, l) => a + l.distance, 0) / 1000;
  if (repKm) {
    const like = blocks.filter((b) => km(b) > repKm * 0.7 && km(b) < repKm * 1.3);
    if (like.length >= 2) return like.flat();
  }
  const all = blocks.flat();
  const sum = all.reduce((a, l) => a + l.distance, 0) / 1000;
  return totalKm && sum > totalKm * 0.7 && sum < totalKm * 1.3 && all.length >= 2 ? all : null;
}

function verdictFor(off: number, easy: boolean): PaceVerdict {
  if (off === 0 || (easy && off > 0)) return "on-point";
  if (off < 0) return off >= -6 ? "slightly-fast" : "too-fast";
  return off <= 6 ? "slightly-slow" : "too-slow";
}

const offBy = (actual: number, [lo, hi]: [number, number]) => (actual < lo - TOLERANCE ? actual - (lo - TOLERANCE) : actual > hi + TOLERANCE ? actual - (hi + TOLERANCE) : 0);

export function checkRun(day: ForecastDay, run: Run, detail: RunDetail | null): PaceCheck | null {
  if (day.kind === "rest" || day.kind === "race") return null;
  const easy = day.kind === "easy" || day.kind === "optional" || (day.kind === "long" && !/\bat\s+\d{1,2}:\d\d/.test(day.text));
  // Your setting: no verdicts on easy, long and recovery runs.
  if (easy && day.noEasyCheck) return null;
  // A heart-rate target alone (heart-rate mode); pace and heart rate together are checked by pace.
  const hr = paceRange(day.pace) ? null : hrRange(day.pace);
  if (hr) return checkHr(day, run, detail, hr, easy);
  const target = paceRange(day.pace);
  if (!target || run.distance < 1500) return null;
  const ranKm = run.distance / 1000;
  const base = { runId: run.id, date: run.date, target, plannedKm: day.km, ranKm, fastest: null as number | null, slowest: null as number | null, session: false };

  if (easy) {
    const actual = run.moving_time / ranKm;
    const off = offBy(actual, target);
    const verdict = verdictFor(off, true);
    return { ...base, measured: "whole run", actual, off, verdict, score: verdict === "on-point" ? 100 : Math.max(0, Math.round(100 + off * 5)), inRange: null };
  }

  // A session with work at a pace: find the work.
  const mid = (target[0] + target[1]) / 2;
  const work = workKm(day.text, mid);
  if (!detail) return null;
  let segs: { distance: number; time: number; hr?: number | null }[] = [];
  let measured = "";
  const laps = detail.laps ?? [];
  if (work?.rep && laps.length >= 3) {
    // Watch laps that look like reps: about the right length and clearly quicker than easy.
    const rep = work.rep * 1000;
    const like = laps.filter((l) => l.distance > rep * 0.7 && l.distance < rep * 1.3 && l.moving_time / (l.distance / 1000) < mid * 1.12);
    if (like.length >= 2) {
      segs = like.map((l) => ({ distance: l.distance, time: l.moving_time, hr: l.hr }));
      measured = `${like.length} work laps`;
    }
  }
  // Laps that split the reps up (1 km auto-laps in 3 km reps): the quick laps together are the work.
  if (!segs.length && laps.length >= 3) {
    const q = quickLapWork(laps, work?.rep ?? null, work?.km ?? null, mid * 1.12);
    if (q) {
      segs = q.map((l) => ({ distance: l.distance, time: l.moving_time, hr: l.hr }));
      measured = `${q.length} work laps`;
    }
  }
  if (!segs.length) {
    if (work?.rep != null && work.rep < 0.9) return null; // short reps can't be seen in km splits
    const kms = detail.splits.filter((s) => s.distance > 900).map((s) => ({ distance: s.distance, time: s.distance / (s.gap ?? s.speed) }));
    const n = Math.max(1, Math.min(kms.length, Math.round(work?.km ?? Math.min(5, kms.length))));
    segs = [...kms].sort((a, b) => a.time / a.distance - b.time / b.distance).slice(0, n);
    measured = n === 1 ? "fastest km" : `fastest ${n} km`;
  }
  if (!segs.length) return null;
  const dist = segs.reduce((s, x) => s + x.distance, 0);
  const actual = segs.reduce((s, x) => s + x.time, 0) / (dist / 1000);
  const inRange = segs.filter((x) => offBy(x.time / (x.distance / 1000), target) === 0).length / segs.length;
  const off = offBy(actual, target);
  const verdict = verdictFor(off, false);
  const score = Math.round(Math.max(0, Math.min(100, 0.5 * inRange * 100 + 0.5 * Math.max(0, 100 - Math.abs(off) * 6))));
  const paces = segs.map((x) => x.time / (x.distance / 1000));
  const withHr = segs.filter((x) => x.hr);
  const hrAvg = withHr.length === segs.length ? withHr.reduce((a, x) => a + x.hr! * x.distance, 0) / dist : null;
  return { ...base, measured, actual, off, verdict, score, inRange, fastest: Math.min(...paces), slowest: Math.max(...paces), session: true, hr: hrAvg };
}

/**
 * Heart-rate mode: the whole run's average heart rate for easy runs; for
 * sessions, the work laps (or the quickest km) and their heart rate. Short
 * reps are left out: heart rate lags too much to judge them.
 */
function checkHr(day: ForecastDay, run: Run, detail: RunDetail | null, [lo, hi]: [number, number], easy: boolean): PaceCheck | null {
  if (run.distance < 1500) return null;
  const target: [number, number] = [-hi, -lo];
  const base = { runId: run.id, date: run.date, target, plannedKm: day.km, ranKm: run.distance / 1000, unit: "bpm" as const };
  if (easy) {
    if (!run.avg_hr) return null;
    const actual = -run.avg_hr;
    const off = offBy(actual, target);
    const verdict = verdictFor(off, true);
    return { ...base, measured: "whole run", actual, off, verdict, score: verdict === "on-point" ? 100 : Math.max(0, Math.round(100 + off * 5)), inRange: null, fastest: null, slowest: null, session: false };
  }
  if (!detail) return null;
  const work = workKm(day.text, 240);
  if (work?.rep != null && work.rep < 0.8) return null;
  let segs: { distance: number; hr: number }[] = [];
  let measured = "";
  const laps = (detail.laps ?? []).filter((l) => l.hr);
  if (work?.rep && laps.length >= 3) {
    const rep = work.rep * 1000;
    const like = laps.filter((l) => l.distance > rep * 0.7 && l.distance < rep * 1.3);
    // The quicker half of the laps that are the right length: the reps, not the jogs.
    const median = [...like].map((l) => l.moving_time / l.distance).sort((a, b) => a - b)[Math.floor(like.length / 2)] ?? 0;
    const reps = like.filter((l) => l.moving_time / l.distance <= median * 1.03);
    if (reps.length >= 2) {
      segs = reps.map((l) => ({ distance: l.distance, hr: l.hr! }));
      measured = `${reps.length} work laps`;
    }
  }
  // Laps that split the reps up: runs of quick laps (within 12% of the quickest lap) are the reps.
  if (!segs.length && laps.length >= 3) {
    const q = quickLapWork(laps, work?.rep ?? null, work?.km ?? null, Math.min(...laps.map((l) => l.moving_time / (l.distance / 1000))) * 1.12);
    if (q) {
      segs = q.map((l) => ({ distance: l.distance, hr: l.hr! }));
      measured = `${q.length} work laps`;
    }
  }
  if (!segs.length) {
    const kms = detail.splits.filter((x) => x.distance > 900 && x.hr);
    const n = Math.max(1, Math.min(kms.length, Math.round(work?.km ?? Math.min(5, kms.length))));
    segs = [...kms].sort((a, b) => a.moving_time / a.distance - b.moving_time / b.distance).slice(0, n).map((x) => ({ distance: x.distance, hr: x.hr! }));
    measured = n === 1 ? "fastest km" : `fastest ${n} km`;
  }
  if (!segs.length) return null;
  const dist = segs.reduce((a, x) => a + x.distance, 0);
  const actual = -segs.reduce((a, x) => a + x.hr * x.distance, 0) / dist;
  const vals = segs.map((x) => -x.hr);
  const inRange = vals.filter((v) => offBy(v, target) === 0).length / vals.length;
  const off = offBy(actual, target);
  const verdict = verdictFor(off, false);
  const score = Math.round(Math.max(0, Math.min(100, 0.5 * inRange * 100 + 0.5 * Math.max(0, 100 - Math.abs(off) * 6))));
  return { ...base, measured, actual, off, verdict, score, inRange, fastest: Math.min(...vals), slowest: Math.max(...vals), session: true };
}

/** A check's value as text: "4:05/km" or "152 bpm". */
export const fmtVal = (c: Pick<PaceCheck, "unit">, v: number, unit = true) => (c.unit === "bpm" ? `${Math.round(-v)}${unit ? " bpm" : ""}` : `${fmtPace(v)}${unit ? "/km" : ""}`);
/** A check's target as text: "3:46–3:50/km" or "150–160 bpm". */
export const fmtTarget = (c: Pick<PaceCheck, "unit" | "target">) =>
  c.unit === "bpm"
    ? `${Math.round(-c.target[1])}–${Math.round(-c.target[0])} bpm`
    : `${fmtPace(c.target[0])}${c.target[1] !== c.target[0] ? `–${fmtPace(c.target[1])}` : ""}/km`;
const HR_LABEL: Record<PaceVerdict, string> = { "on-point": "On point", "slightly-fast": "A bit hard", "too-fast": "Too hard", "slightly-slow": "A bit easy", "too-slow": "Too easy" };
export const verdictLabel = (c: Pick<PaceCheck, "unit" | "verdict">) => (c.unit === "bpm" ? HR_LABEL : VERDICT_LABEL)[c.verdict];

/**
 * The day's session when it was run in several parts (a warm-up, the session, a cool-down, a run with a friend):
 * on a session day the run whose name or watch laps show the work, else the longest.
 */
export function mainRun(day: Pick<ForecastDay, "kind" | "runs">, details?: Map<string, Pick<RunDetail, "laps">> | null): Run | null {
  if (!day.runs.length) return null;
  if (day.runs.length === 1) return day.runs[0];
  const score = (r: Run) => {
    let s = r.distance / 1000;
    if (day.kind === "key") {
      if (/interval|vo2|threshold|tempo|cruise|fartlek|reps?\b|×|\d\s*x\s*\d|\bMP\b|\bHMP\b|pace\b|progression|session|workout/i.test(r.name)) s += 1000;
      const laps = (details?.get(r.id)?.laps ?? []).filter((l) => l.distance >= 150 && l.moving_time > 0);
      if (laps.length >= 4) {
        const paces = laps.map((l) => l.moving_time / (l.distance / 1000)).sort((a, b) => a - b);
        const med = paces[Math.floor(paces.length / 2)];
        if (paces.filter((p) => p < med * 0.9).length >= 2 || paces.filter((p) => p < paces[paces.length - 1] * 0.8).length >= 2) s += 500;
      }
    }
    return s;
  };
  return [...day.runs].sort((a, b) => score(b) - score(a))[0];
}

/** Checks for every run on a planned day (several runs on one day: the session, see mainRun). */
export function checkDays(days: ForecastDay[], details: Map<string, RunDetail>): Map<string, PaceCheck> {
  const out = new Map<string, PaceCheck>();
  for (const d of days) {
    if (!d.runs.length) continue;
    const run = mainRun(d, details)!;
    const c = checkRun(d, run, details.get(run.id) ?? null);
    if (c) out.set(run.id, c);
  }
  return out;
}

export const VERDICT_LABEL: Record<PaceVerdict, string> = {
  "on-point": "On point",
  "slightly-fast": "A bit fast",
  "too-fast": "Too fast",
  "slightly-slow": "A bit slow",
  "too-slow": "Too slow",
};

export const fmtPace = (secs: number) => {
  const s = Math.round(secs); // round first, so 239.6 reads 4:00, not 3:60
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * A quick run that wasn't a planned session (before the plan started, or an
 * unplanned workout): its work is the laps (or km) clearly quicker than easy,
 * judged against the nearest of the plan's training paces.
 */
export function checkUnplanned(run: Run, detail: RunDetail | null, zones: { zone: string; now: string }[]): PaceCheck | null {
  if (!detail || run.workout_type === 1 || run.distance < 4000) return null;
  const easy = paceRange(zones.find((z) => /^easy/i.test(z.zone))?.now ?? null);
  const quick = (easy ? easy[0] : 300) - 25;
  const laps = (detail.laps ?? []).filter((l) => l.distance >= 300);
  let segs = laps.length >= 3 ? laps.map((l) => ({ distance: l.distance, time: l.moving_time })) : [];
  let measured = "quick laps";
  if (!segs.length) {
    segs = detail.splits.filter((x) => x.distance > 900).map((x) => ({ distance: x.distance, time: x.distance / (x.gap ?? x.speed) }));
    measured = "quick km";
  }
  const work = segs.filter((x) => x.time / (x.distance / 1000) < quick);
  if (work.length < 2 || work.length > segs.length * 0.85) return null; // a steady run, not a session
  const paces = work.map((x) => x.time / (x.distance / 1000));
  const median = [...paces].sort((a, b) => a - b)[Math.floor(paces.length / 2)];
  const zone = zones
    .map((z) => ({ z, r: paceRange(z.now) }))
    .filter((x): x is { z: { zone: string; now: string }; r: [number, number] } => !!x.r && x.r[0] < quick)
    .sort((a, b) => Math.abs((a.r[0] + a.r[1]) / 2 - median) - Math.abs((b.r[0] + b.r[1]) / 2 - median))[0];
  if (!zone) return null;
  const target = zone.r;
  const dist = work.reduce((a, x) => a + x.distance, 0);
  const actual = work.reduce((a, x) => a + x.time, 0) / (dist / 1000);
  const inRange = work.filter((x) => offBy(x.time / (x.distance / 1000), target) === 0).length / work.length;
  const off = offBy(actual, target);
  const verdict = verdictFor(off, false);
  const score = Math.round(Math.max(0, Math.min(100, 0.5 * inRange * 100 + 0.5 * Math.max(0, 100 - Math.abs(off) * 6))));
  return {
    runId: run.id,
    date: run.date,
    target,
    plannedKm: null,
    ranKm: run.distance / 1000,
    measured: `${work.length} ${measured}`,
    actual,
    off,
    verdict,
    score,
    inRange,
    fastest: Math.min(...paces),
    slowest: Math.max(...paces),
    session: true,
    autoZone: zone.z.zone,
  };
}
