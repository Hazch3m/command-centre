import { addDays, diffDays } from "../../core/time";
import type { CoachLine } from "./coach";
import { effortVsUsual } from "./effort";
import type { ForecastWeek } from "./forecast";
import { matchedRuns } from "./matched";
import type { Run } from "./strava";
import type { Vo2Config } from "./vo2";

/*
 * After-run feedback: a short coach's summary of one run, in a few lines.
 *   1. The plan: did it do the session's job (the run verdict: pace or heart rate against the targets).
 *   2. Effort: how hard it was against your usual for that kind of run (relative effort, last 60 days).
 *   3. Efficiency: easy and long runs over 6 km with heart rate, metres per heartbeat against your last ten
 *      of the same kind (90 days): more metres per beat at the same effort is aerobic fitness coming.
 *   4. The route: where it ranks on a route you've run before (matched runs).
 *   5. The week: km so far against plan, and what's next, with a warning when a hard run is followed by a
 *      key session within a day.
 *   6. PBs.
 */

export type Tone = "good" | "ok" | "warn" | "info";
export interface FeedbackLine {
  tone: Tone;
  /** A short tag: Plan, Effort, Efficiency, Route, Week, PB. */
  tag: string;
  text: string;
}
export interface Feedback {
  headline: string;
  tone: Tone;
  lines: FeedbackLine[];
}

export interface AfterRunInput {
  run: Run;
  runs: Run[];
  cfg: Vo2Config;
  /** The run's kind (easy, long, speed, race). */
  kindOf: (r: Run) => string;
  verdict: CoachLine | null;
  week: ForecastWeek | null;
  /** Distances this run set a PB at. */
  pbs: string[];
}

const KIND: Record<string, string> = { easy: "easy run", long: "long run", speed: "session", race: "race" };
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const perBeat = (r: Run) => (r.avg_hr && r.moving_time > 0 ? r.distance / (r.avg_hr * (r.moving_time / 60)) : null);

export function afterRun({ run, runs, cfg, kindOf, verdict, week, pbs }: AfterRunInput): Feedback {
  const lines: FeedbackLine[] = [];
  const kind = kindOf(run);

  // 1. The plan.
  if (verdict) lines.push({ tone: verdict.tone === "bad" ? "warn" : verdict.tone === "warn" ? "ok" : verdict.tone === "good" ? "good" : "info", tag: "Plan", text: `${verdict.label}. ${verdict.detail}${verdict.fix ? ` ${verdict.fix}` : ""}` });
  else if (week?.week) lines.push({ tone: "info", tag: "Plan", text: "Not a run in the plan: an extra. Count it as easy running." });

  // 2. Effort against your usual.
  const e = effortVsUsual(run, runs, cfg, kindOf);
  let hard = false;
  if (e) {
    hard = e.ratio >= 1.25;
    lines.push(
      e.ratio >= 1.25
        ? { tone: "warn", tag: "Effort", text: `${e.effort}: harder than your usual ${KIND[kind] ?? "run"} (${e.usual}). Make the next easy run properly easy.` }
        : e.ratio <= 0.8
          ? { tone: "info", tag: "Effort", text: `${e.effort}: lighter than your usual ${KIND[kind] ?? "run"} (${e.usual}).` }
          : { tone: "good", tag: "Effort", text: `${e.effort}: about your usual for a ${KIND[kind] ?? "run"} (${e.usual}).` },
    );
  }

  // 3. Efficiency (easy and long runs).
  const pb = perBeat(run);
  if (pb && run.distance >= 6000 && (kind === "easy" || kind === "long")) {
    const from = addDays(run.date, -90);
    const same = runs
      .filter((r) => r.id !== run.id && r.date >= from && r.date < run.date && r.distance >= 6000 && kindOf(r) === kind)
      .slice(-10)
      .map(perBeat)
      .filter((x): x is number => x != null);
    const m = same.length >= 4 ? median(same) : null;
    if (m) {
      const pct = Math.round((pb / m - 1) * 100);
      if (pct >= 3) lines.push({ tone: "good", tag: "Efficiency", text: `${pct}% more distance per heartbeat than your recent ${KIND[kind]}s: aerobic fitness coming through.` });
      else if (pct <= -4) lines.push({ tone: "ok", tag: "Efficiency", text: `${-pct}% less distance per heartbeat than usual: heat, hills, tiredness or a cold can all do it. Worth noticing if it repeats.` });
    }
  }

  // 4. The route.
  const m = matchedRuns(run, runs);
  if (m) {
    const n = m.runs.length;
    const prev = m.previous;
    const p = (r: Run) => r.moving_time / (r.distance / 1000);
    const vsPrev = prev ? Math.round(p(prev) - p(run)) : null;
    const place = m.rank === 1 ? "Your fastest" : `${m.rank}${m.rank === 2 ? "nd" : m.rank === 3 ? "rd" : "th"} fastest`;
    lines.push({
      tone: m.rank === 1 ? "good" : "info",
      tag: "Route",
      text: `${place} of ${n} on this route${vsPrev != null && prev ? `, ${Math.abs(vsPrev)} s/km ${vsPrev >= 0 ? "quicker" : "slower"} than last time (${diffDays(prev.date, run.date)} days ago)` : ""}. Best: ${mmss(p(m.best))}/km.`,
    });
  }

  // 5. The week, and what's next.
  if (week?.week) {
    const done = week.actualKm;
    const next = week.days.find((d) => d.date > run.date && (d.km ?? 0) > 0 && !d.runs.length);
    const nextKey = next && /key/.test(String(next.kind)) ? next : null;
    const gap = next ? diffDays(run.date, next.date) : null;
    let text = `${done.toFixed(0)} of ${week.plannedKm ?? "–"} km this week.`;
    if (next) text += ` Next: ${next.text.split(",")[0].replace(/^\d+ km with \d+ km warm-up, /, "")}${gap === 1 ? " tomorrow" : ` in ${gap} days`}.`;
    const warn = hard && nextKey && gap != null && gap <= 1;
    if (warn) text += " It comes a day after a hard run: start it controlled, or swap it with an easy day (Plan › tap the day › Move).";
    lines.push({ tone: warn ? "warn" : "info", tag: "Week", text });
  }

  // 6. PBs.
  if (pbs.length) lines.push({ tone: "good", tag: "PB", text: `New best${pbs.length > 1 ? "s" : ""}: ${pbs.join(", ")}.` });

  const worst = lines.some((l) => l.tone === "warn") ? "warn" : lines.some((l) => l.tone === "ok") ? "ok" : lines.some((l) => l.tone === "good") ? "good" : "info";
  const headline = pbs.length
    ? `A PB day: ${pbs[0]}`
    : verdict
      ? verdict.label
      : e
        ? e.ratio >= 1.25
          ? "A hard one"
          : "A solid run"
        : "Run logged";
  return { headline, tone: worst, lines };
}
