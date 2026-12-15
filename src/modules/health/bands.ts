import { addDays } from "../../core/time";
import type { HealthDay } from "./data";

/*
 * What's good and what isn't, for each health measure: a band that's normal (green), where it starts to want
 * watching (amber) and where it's poor (red), so every number and chart reads at a glance.
 *  - HRV: higher is better, judged against your own normal range (Garmin's, else your last 60 days);
 *  - resting HR: lower is better, judged against your own last 30 days;
 *  - sleep: 7–9 hours; Body Battery on waking: 70+; readiness: 60+;
 *  - VO2 max: higher is better, judged by its change.
 */

export type Status = "good" | "watch" | "bad" | "none";

export interface Point {
  date: string;
  value: number;
  status: Status;
}

export interface Band {
  date: string;
  /** Green from lo to hi; red beyond the "bad" edge. */
  lo: number;
  hi: number;
  bad: number;
}

export interface Measure {
  id: "hrv" | "rhr" | "sleep" | "bb" | "readiness" | "vo2";
  name: string;
  unit: string;
  better: "higher" | "lower" | "in range";
  /** Plain words for the band: "your normal: 62–84 ms". */
  bandText: string;
  latest: Point | null;
  /** One line: what the latest value means. */
  verdict: string;
  points: Point[];
  avg7: { date: string; value: number }[];
  /** Per day, where there's one (HRV and resting HR move with you). */
  bands: Band[];
  /** Fixed lines for the bands that don't move. */
  fixed: { lo: number; hi: number; bad: number; badSide: "below" | "above" } | null;
  badSide: "below" | "above";
  digits: number;
  fmt: (v: number) => string;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const sd = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};
const r1 = (x: number) => Math.round(x * 10) / 10;

function avg7(points: { date: string; value: number }[]): { date: string; value: number }[] {
  return points.map((p) => {
    const w = points.filter((q) => q.date > addDays(p.date, -7) && q.date <= p.date);
    return { date: p.date, value: r1(mean(w.map((q) => q.value))) };
  });
}

const hm = (secs: number) => `${Math.floor(secs / 3600)}:${String(Math.round((secs % 3600) / 60)).padStart(2, "0")}`;

/** HRV: in or above your normal range is good; up to 10% under it, watch; further under, low. */
export function hrvMeasure(rows: HealthDay[], from: string): Measure {
  const all = rows.filter((r) => r.hrv != null);
  const bands: Band[] = [];
  const points: Point[] = [];
  for (const r of all) {
    let lo = r.hrv_low;
    let hi = r.hrv_high;
    if (lo == null || hi == null) {
      const prev = all.filter((q) => q.date < r.date && q.date >= addDays(r.date, -60)).map((q) => q.hrv!);
      if (prev.length >= 14) {
        const m = mean(prev);
        const s = sd(prev);
        lo = m - s;
        hi = m + s;
      }
    }
    if (r.date < from) continue;
    const st: Status = lo == null ? "none" : r.hrv! >= lo ? "good" : r.hrv! >= lo * 0.9 ? "watch" : "bad";
    points.push({ date: r.date, value: r.hrv!, status: st });
    if (lo != null && hi != null) bands.push({ date: r.date, lo, hi, bad: lo * 0.9 });
  }
  const latest = points[points.length - 1] ?? null;
  const band = bands[bands.length - 1];
  const status = [...rows].reverse().find((r) => r.hrv_status)?.hrv_status ?? null;
  const verdict = !latest
    ? "No HRV yet."
    : latest.status === "good"
      ? latest.value > (band?.hi ?? Infinity)
        ? "Above your normal range: well recovered."
        : "In your normal range."
      : latest.status === "watch"
        ? "Just under your normal range: go by feel today."
        : latest.status === "bad"
          ? "Well under your normal range: take it easy."
          : "Building your normal range (two weeks of nights).";
  return {
    id: "hrv",
    name: "HRV",
    unit: "ms",
    better: "higher",
    bandText: band ? `your normal ${Math.round(band.lo)}–${Math.round(band.hi)} ms${status ? ` · Garmin: ${status.toLowerCase()}` : ""}` : "your normal range: after two weeks",
    latest,
    verdict,
    points,
    avg7: avg7(points),
    bands,
    fixed: null,
    badSide: "below",
    digits: 0,
    fmt: (v) => String(Math.round(v)),
  };
}

/** Resting HR: up to 2 over your usual is fine; 3–5 over, watch; more, it's high (tired, ill, or hot). */
export function rhrMeasure(rows: HealthDay[], from: string): Measure {
  const all = rows.filter((r) => r.rhr != null);
  const bands: Band[] = [];
  const points: Point[] = [];
  for (const r of all) {
    const prev = all.filter((q) => q.date < r.date && q.date >= addDays(r.date, -30)).map((q) => q.rhr!);
    const base = prev.length >= 7 ? median(prev) : null;
    if (r.date < from) continue;
    const st: Status = base == null ? "none" : r.rhr! <= base + 2 ? "good" : r.rhr! <= base + 5 ? "watch" : "bad";
    points.push({ date: r.date, value: r.rhr!, status: st });
    if (base != null) bands.push({ date: r.date, lo: base - 3, hi: base + 2, bad: base + 5 });
  }
  const latest = points[points.length - 1] ?? null;
  const band = bands[bands.length - 1];
  const usual = band ? band.lo + 3 : null;
  const verdict = !latest
    ? "No resting heart rate yet."
    : latest.status === "good"
      ? latest.value < (usual ?? 0) - 1
        ? "Below your usual: a good sign."
        : "At your usual."
      : latest.status === "watch"
        ? `${Math.round(latest.value - (usual ?? latest.value))} over your usual: watch for tiredness.`
        : latest.status === "bad"
          ? `${Math.round(latest.value - (usual ?? latest.value))} over your usual: tired, ill or hot? Easy day.`
          : "Learning your usual (a week of mornings).";
  return {
    id: "rhr",
    name: "Resting heart rate",
    unit: "bpm",
    better: "lower",
    bandText: usual != null ? `your usual ${Math.round(usual)} bpm (last 30 days)` : "your usual: after a week",
    latest,
    verdict,
    points,
    avg7: avg7(points),
    bands,
    fixed: null,
    badSide: "above",
    digits: 0,
    fmt: (v) => String(Math.round(v)),
  };
}

function fixedMeasure(
  rows: HealthDay[],
  from: string,
  o: { id: Measure["id"]; name: string; unit: string; get: (r: HealthDay) => number | null; good: number; hi: number; bad: number; digits: number; fmt: (v: number) => string; bandText: string; words: Record<Exclude<Status, "none">, string>; better: Measure["better"] },
): Measure {
  const points: Point[] = rows
    .filter((r) => r.date >= from && o.get(r) != null)
    .map((r) => {
      const v = o.get(r)!;
      return { date: r.date, value: v, status: v >= o.good ? "good" : v >= o.bad ? "watch" : "bad" };
    });
  const latest = points[points.length - 1] ?? null;
  return {
    id: o.id,
    name: o.name,
    unit: o.unit,
    better: o.better,
    bandText: o.bandText,
    latest,
    verdict: latest ? o.words[latest.status as Exclude<Status, "none">] : `No ${o.name.toLowerCase()} yet.`,
    points,
    avg7: avg7(points),
    bands: [],
    fixed: { lo: o.good, hi: o.hi, bad: o.bad, badSide: "below" },
    badSide: "below",
    digits: o.digits,
    fmt: o.fmt,
  };
}

export const sleepMeasure = (rows: HealthDay[], from: string) =>
  fixedMeasure(rows, from, {
    id: "sleep",
    name: "Sleep",
    unit: "h",
    get: (r) => (r.sleep_secs != null ? r.sleep_secs / 3600 : null),
    good: 7,
    hi: 9,
    bad: 6.5,
    digits: 1,
    fmt: (v) => hm(v * 3600),
    bandText: "7–9 hours is the aim",
    better: "in range",
    words: { good: "Enough: 7 hours or more.", watch: "A little short of 7 hours.", bad: "Short: under 6½ hours. An early night tonight." },
  });

export const bbMeasure = (rows: HealthDay[], from: string) =>
  fixedMeasure(rows, from, {
    id: "bb",
    name: "Body Battery on waking",
    unit: "",
    get: (r) => r.bb_high,
    good: 70,
    hi: 100,
    bad: 50,
    digits: 0,
    fmt: (v) => String(Math.round(v)),
    bandText: "70 or more is charged",
    better: "higher",
    words: { good: "Charged.", watch: "Partly charged: go by feel.", bad: "Low: an easy day." },
  });

export const readinessMeasure = (rows: HealthDay[], from: string) =>
  fixedMeasure(rows, from, {
    id: "readiness",
    name: "Training readiness",
    unit: "",
    get: (r) => r.readiness,
    good: 60,
    hi: 100,
    bad: 35,
    digits: 0,
    fmt: (v) => String(Math.round(v)),
    bandText: "60 or more: ready for a session",
    better: "higher",
    words: { good: "Ready for a session.", watch: "Moderate: keep it steady.", bad: "Low: easy running or rest." },
  });

/** VO2 max: higher is better; the colour is its change over 30 days. */
export function vo2Measure(rows: HealthDay[], from: string): Measure {
  const pts = rows.filter((r) => r.date >= from && r.vo2 != null).map((r) => ({ date: r.date, value: r.vo2! }));
  const points: Point[] = pts.map((p) => {
    const before = [...pts].reverse().find((q) => q.date <= addDays(p.date, -30));
    const ch = before ? p.value - before.value : 0;
    return { ...p, status: ch > 0.2 ? "good" : ch < -0.5 ? "bad" : ch < 0 ? "watch" : "good" };
  });
  const latest = points[points.length - 1] ?? null;
  const before = latest ? [...pts].reverse().find((q) => q.date <= addDays(latest.date, -30)) : null;
  const ch = latest && before ? r1(latest.value - before.value) : null;
  return {
    id: "vo2",
    name: "VO2 max (Garmin)",
    unit: "",
    better: "higher",
    bandText: "Garmin's own scale, not your VDOT",
    latest,
    verdict: ch == null ? "Not enough to compare yet." : ch > 0 ? `Up ${ch} in 30 days.` : ch < 0 ? `Down ${Math.abs(ch)} in 30 days.` : "Unchanged over 30 days.",
    points,
    avg7: [],
    bands: [],
    fixed: null,
    badSide: "below",
    digits: 1,
    fmt: (v) => v.toFixed(1),
  };
}

export function measures(rows: HealthDay[], from: string): Measure[] {
  const out = [hrvMeasure(rows, from), rhrMeasure(rows, from), sleepMeasure(rows, from), bbMeasure(rows, from)];
  if (rows.some((r) => r.date >= from && r.readiness != null)) out.unshift(readinessMeasure(rows, from));
  out.push(vo2Measure(rows, from));
  return out;
}

/** The morning in one line: how many measures are good, and the one to mind. */
export function summary(ms: Measure[], today: string): { status: Status; line: string } {
  const fresh = ms.filter((m) => m.id !== "vo2" && m.latest && m.latest.date >= addDays(today, -1));
  if (!fresh.length) return { status: "none", line: "Nothing from last night yet: sync your watch in Garmin Connect." };
  const bad = fresh.filter((m) => m.latest!.status === "bad");
  const watch = fresh.filter((m) => m.latest!.status === "watch");
  if (bad.length >= 2) return { status: "bad", line: `${bad.map((m) => m.name.toLowerCase()).join(" and ")} are off: an easy day or rest.` };
  if (bad.length) return { status: "watch", line: `${bad[0].name}: ${bad[0].verdict.charAt(0).toLowerCase()}${bad[0].verdict.slice(1)}` };
  if (watch.length >= 2) return { status: "watch", line: `${watch.map((m) => m.name.toLowerCase()).join(" and ")} are a little off: go by feel.` };
  return { status: "good", line: watch.length ? `All in range but ${watch[0].name.toLowerCase()}.` : "Everything in range: good to train." };
}
