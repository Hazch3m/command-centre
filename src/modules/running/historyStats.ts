import { addDays } from "../../core/time";
import { mondayOf } from "./plan";
import { blockRuns, versionLabel, type FrozenWeek, type PlanHistory, type PlanVersion } from "./planHistory";
import type { Run } from "./strava";

/*
 * Continuous history across plan versions (spec v1.6 §0b): weekly km since the first run with version boundaries,
 * streaks that carry across plan changes, rolling averages, the longest unbroken build, adherence per block and
 * per version, and CSV export.
 */

export interface HistWeek {
  start: string;
  km: number;
  runs: number;
  longest: number;
  /** Days with a run (0 = Monday). */
  runDays: number[];
  /** The frozen plan week, when there was a plan. */
  plan: FrozenWeek | null;
  version: number | null;
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/** Every week from the first run's Monday to the last finished week (or `through`). */
export function weeklyHistory(runs: Run[], h: PlanHistory, through: string): HistWeek[] {
  if (!runs.length) return [];
  const first = mondayOf(runs.reduce((a, r) => (r.date < a ? r.date : a), runs[0].date));
  const byWeek = new Map<string, Run[]>();
  for (const r of runs) {
    const m = mondayOf(r.date);
    (byWeek.get(m) ?? byWeek.set(m, []).get(m)!).push(r);
  }
  const out: HistWeek[] = [];
  for (let m = first; m <= through; m = addDays(m, 7)) {
    const rs = byWeek.get(m) ?? [];
    const km = rs.reduce((a, r) => a + r.distance / 1000, 0);
    const days = [...new Set(rs.map((r) => Math.round((Date.parse(r.date + "T12:00Z") - Date.parse(m + "T12:00Z")) / 86400000)))].sort();
    const plan = h.weeks[m] ?? null;
    const v = plan?.version ?? h.versions.find((x) => x.start <= m && (x.end == null || m <= x.end))?.n ?? null;
    out.push({ start: m, km: r1(km), runs: rs.length, longest: r1(Math.max(0, ...rs.map((r) => r.distance / 1000))), runDays: days, plan, version: v });
  }
  return out;
}

/** Weeks that have finished (before this Monday). */
export const finished = (ws: HistWeek[], today: string) => ws.filter((w) => w.start < mondayOf(today));

export interface Streak {
  now: number;
  best: number;
  /** When the current streak started. */
  since: string | null;
}

function streak(ws: HistWeek[], ok: (w: HistWeek) => boolean | null): Streak {
  let now = 0;
  let best = 0;
  let since: string | null = null;
  let run = 0;
  let runStart: string | null = null;
  for (const w of ws) {
    const v = ok(w);
    if (v == null) continue; // doesn't count either way
    if (v) {
      if (run === 0) runStart = w.start;
      run++;
      best = Math.max(best, run);
    } else {
      run = 0;
      runStart = null;
    }
  }
  now = run;
  since = run ? runStart : null;
  return { now, best, since };
}

/** A break: three days or more in a row without a run, ending in this week. */
export function hasGap(w: HistWeek, prev: HistWeek | null): boolean {
  const ran = new Set<number>(w.runDays);
  // Days run at the end of last week, as negative offsets.
  for (const d of prev?.runDays ?? []) ran.add(d - 7);
  let off = 0;
  for (let d = -7; d <= 6; d++) {
    if (ran.has(d)) off = 0;
    else {
      off++;
      if (off >= 3 && d >= 0) return true;
    }
  }
  return false;
}

export interface Streaks {
  km50: Streak;
  allKeys: Streak;
  noGaps: Streak;
}

/** Streaks over finished weeks; they run straight across plan changes. */
export function streaks(ws: HistWeek[]): Streaks {
  return {
    km50: streak(ws, (w) => w.km >= 50),
    // Weeks with key sessions planned only; a week with none (or no plan) neither extends nor breaks it.
    allKeys: streak(ws, (w) => (w.plan && w.plan.keys.length ? w.plan.keys.every((k) => k.status === "done") : null)),
    noGaps: streak(ws, (w) => !hasGap(w, ws[ws.indexOf(w) - 1] ?? null)),
  };
}

/** Average km a week over the last n finished weeks. */
export function rolling(ws: HistWeek[], n: number): number | null {
  if (!ws.length) return null;
  // (With less history than that, over the weeks there are.)
  const xs = ws.slice(-n);
  return r1(xs.reduce((a, w) => a + w.km, 0) / xs.length);
}

export interface Build {
  start: string;
  end: string;
  km: number[];
}

/**
 * Unbroken builds: weeks of 20 km or more where no week drops below 70% of the week before, unless the plan made it
 * an easier week (planned at least 15% under the week before) and you ran most of it.
 */
export function builds(ws: HistWeek[]): Build[] {
  const out: Build[] = [];
  let cur: HistWeek[] = [];
  const close = () => {
    if (cur.length >= 2) out.push({ start: cur[0].start, end: cur[cur.length - 1].start, km: cur.map((w) => Math.round(w.km)) });
    cur = [];
  };
  for (const w of ws) {
    const prev = cur[cur.length - 1];
    if (w.km < 20) {
      close();
      continue;
    }
    if (prev && w.km < prev.km * 0.7) {
      const planned = w.plan && prev.plan && w.plan.plannedKm < prev.plan.plannedKm * 0.85 && w.km >= w.plan.plannedKm * 0.8;
      if (!planned) close();
    }
    cur.push(w);
  }
  close();
  return out;
}

export function currentBuild(ws: HistWeek[]): Build | null {
  const b = builds(ws);
  const last = b[b.length - 1];
  return last && ws.length && last.end === ws[ws.length - 1].start ? last : null;
}

export function longestBuild(ws: HistWeek[]): Build | null {
  return builds(ws).reduce<Build | null>((a, b) => (!a || b.km.length > a.km.length || (b.km.length === a.km.length && b.start > a.start) ? b : a), null);
}

export interface Adherence {
  label: string;
  start: string;
  end: string;
  weeks: number;
  plannedKm: number;
  doneKm: number;
  /** Planned km run (each week counts up to its plan), key sessions done, long runs done: %. */
  kmPct: number | null;
  keyPct: number | null;
  longPct: number | null;
  keysDone: number;
  keysPlanned: number;
}

export function adherence(label: string, weeks: FrozenWeek[]): Adherence {
  const planned = weeks.reduce((a, w) => a + w.plannedKm, 0);
  const capped = weeks.reduce((a, w) => a + Math.min(w.doneKm, w.plannedKm), 0);
  const keys = weeks.flatMap((w) => w.keys.filter((k) => k.type !== "long"));
  const longs = weeks.flatMap((w) => w.keys.filter((k) => k.type === "long"));
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);
  return {
    label,
    start: weeks[0]?.start ?? "",
    end: weeks.length ? addDays(weeks[weeks.length - 1].start, 6) : "",
    weeks: weeks.length,
    plannedKm: Math.round(planned),
    doneKm: Math.round(weeks.reduce((a, w) => a + w.doneKm, 0)),
    kmPct: pct(capped, planned),
    keyPct: pct(keys.filter((k) => k.status === "done").length, keys.length),
    longPct: pct(longs.filter((k) => k.status === "done").length, longs.length),
    keysDone: keys.filter((k) => k.status === "done").length,
    keysPlanned: keys.length,
  };
}

export function adherenceByVersion(h: PlanHistory): (Adherence & { version: PlanVersion })[] {
  const ws = Object.values(h.weeks).sort((a, b) => a.start.localeCompare(b.start));
  return h.versions
    .map((v) => ({ ...adherence(versionLabel(v), ws.filter((w) => w.version === v.n)), version: v }))
    .filter((a) => a.weeks > 0);
}

export function adherenceByBlock(h: PlanHistory): (Adherence & { version: number })[] {
  return blockRuns(h).map((b) => ({ ...adherence(b.name, b.weeks), version: b.weeks[0].version }));
}

// ---- CSV ------------------------------------------------------------------------------------

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(cell).join(",")).join("\n") + "\n";

/** One row a week since the first run: what was planned (as it was), what was run, and the key sessions. */
export function weeksCsv(ws: HistWeek[], h: PlanHistory): string {
  const vl = new Map(h.versions.map((v) => [v.n, versionLabel(v)]));
  return csv([
    ["week_starting", "plan_version", "phase", "planned_km", "done_km", "runs", "longest_km", "key_planned", "key_done", "key_cut_short", "long_planned", "long_done", "km_adherence_pct"],
    ...ws.map((w) => {
      const p = w.plan;
      const keys = p?.keys.filter((k) => k.type !== "long") ?? [];
      const longs = p?.keys.filter((k) => k.type === "long") ?? [];
      return [
        w.start,
        w.version != null ? vl.get(w.version) ?? `v${w.version}` : "",
        p?.phase ?? "",
        p?.plannedKm ?? "",
        w.km,
        w.runs,
        w.longest,
        p ? keys.length : "",
        p ? keys.filter((k) => k.status === "done").length : "",
        p ? keys.filter((k) => k.status === "short").length : "",
        p ? longs.length : "",
        p ? longs.filter((k) => k.status === "done").length : "",
        p && p.plannedKm ? Math.round((Math.min(w.km, p.plannedKm) / p.plannedKm) * 100) : "",
      ];
    }),
  ]);
}

/** One row a planned day of every frozen week. */
export function daysCsv(h: PlanHistory): string {
  const vl = new Map(h.versions.map((v) => [v.n, versionLabel(v)]));
  const ws = Object.values(h.weeks).sort((a, b) => a.start.localeCompare(b.start));
  return csv([
    ["date", "plan_version", "phase", "planned", "kind", "planned_km", "done_km", "key_status"],
    ...ws.flatMap((w) =>
      w.days.map((d) => {
        const k = w.keys.find((x) => x.date === d.date);
        return [d.date, vl.get(w.version) ?? `v${w.version}`, w.phase, d.text, d.kind, d.km ?? "", d.doneKm, k ? `${k.status}${k.ranOn ? ` (run ${k.ranOn})` : ""}` : ""];
      }),
    ),
  ]);
}
