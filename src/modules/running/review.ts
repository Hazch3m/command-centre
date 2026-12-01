import { addDays, diffDays } from "../../core/time";
import type { PaceCheck } from "./pace";
import { mondayOf, type Plan } from "./plan";
import { consistency, type WeekDone } from "./progression";
import type { Run } from "./strava";

/*
 * The plan's weekly review: how the last three weeks went against the plan, and what that says about the
 * weeks ahead. It reads three things:
 *   volume    km run against planned, week by week (all three weeks at 95% or more and 100% overall, or
 *             running well over the plan, says you're absorbing it: the build can go up faster);
 *   sessions  how the key sessions' work paces compared with their targets (most of them 4 s/km or more
 *             quick says the paces are too easy; 5 s/km or more slow, too hard);
 *   fatigue   the fatigue signs (resting HR, HRV, reps' heart rate, easy-run efficiency).
 * The suggestions it leads to are made, previewed and confirmed in the re-plan card; nothing changes by itself.
 */

export type Tone = "good" | "ok" | "warn";
export interface Review {
  /** The last four full weeks and this one (last). */
  weeks: (WeekDone & { current: boolean })[];
  /** Km run over km planned, last three full weeks with a plan. */
  share: number | null;
  keysDone: number;
  keysPlanned: number;
  sessions: { n: number; medianOff: number | null; quick: number; slow: number };
  verdict: { tone: Tone; title: string; text: string };
  /** The build can go up faster. */
  rampUp: "absorbing" | "over" | null;
  /** Session paces: too easy (up) or too hard (down). */
  paces: "up" | "down" | null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function reviewPlan(plan: Plan, runs: Run[], today: string, overrides: Map<string, string> | undefined, checks: PaceCheck[], flags: number): Review {
  const all = consistency(plan, runs, today, 5, overrides);
  const thisMonday = mondayOf(today);
  const weeks = all.map((w) => ({ ...w, current: w.monday === thisMonday }));
  const full = weeks.filter((w) => !w.current && w.planned).slice(-3);
  const done = full.reduce((a, w) => a + w.done, 0);
  const planned = full.reduce((a, w) => a + (w.planned ?? 0), 0);
  const share = planned > 0 ? done / planned : null;
  const keysDone = full.reduce((a, w) => a + w.keysDone, 0);
  const keysPlanned = full.reduce((a, w) => a + w.keysPlanned, 0);

  // Key sessions in the last three weeks, judged on pace (not heart rate), in the plan.
  const from = addDays(thisMonday, -21);
  const ss = checks.filter((c) => c.session && !c.autoZone && c.unit !== "bpm" && c.date >= from && c.date <= today);
  const offs = ss.map((c) => c.off);
  const sessions = { n: ss.length, medianOff: median(offs), quick: offs.filter((o) => o <= -3).length, slow: offs.filter((o) => o >= 3).length };

  const each95 = full.length === 3 && full.every((w) => w.done >= 0.95 * (w.planned ?? 0));
  const keysOk = keysPlanned === 0 || keysDone / keysPlanned >= 0.8;
  const last2 = full.slice(-2);
  const over = last2.length === 2 && last2.every((w) => w.done >= 1.15 * (w.planned ?? 0));
  const rampUp = flags > 0 ? null : over && keysOk ? "over" : each95 && share != null && share >= 1 && keysOk ? "absorbing" : null;
  const paces =
    sessions.n >= 3 && sessions.medianOff != null
      ? sessions.medianOff <= -4 && sessions.quick >= (2 * sessions.n) / 3 && flags === 0
        ? "up"
        : sessions.medianOff >= 5 && sessions.slow >= (2 * sessions.n) / 3
          ? "down"
          : null
      : null;

  const pct = share != null ? Math.round(share * 100) : null;
  const bits = [
    pct != null ? `${pct}% of planned km over ${full.length} week${full.length === 1 ? "" : "s"}` : null,
    keysPlanned ? `${keysDone} of ${keysPlanned} key sessions` : null,
    sessions.n && sessions.medianOff != null ? (Math.abs(sessions.medianOff) < 2 ? "sessions on pace" : `sessions ${Math.round(Math.abs(sessions.medianOff))} s/km ${sessions.medianOff < 0 ? "quick" : "slow"}`) : null,
  ].filter(Boolean);
  const text = bits.join(" · ") || "Not enough of the plan done yet to judge.";
  const verdict: Review["verdict"] =
    flags >= 2
      ? { tone: "warn", title: "Tired: time to absorb", text }
      : share == null
        ? { tone: "ok", title: "Just started", text }
        : share < 0.7
          ? { tone: "warn", title: "Behind the plan", text }
          : share < 0.9 || !keysOk
            ? { tone: "ok", title: "A little under the plan", text }
            : rampUp || paces === "up"
              ? { tone: "good", title: "Ahead of the plan", text }
              : paces === "down"
                ? { tone: "ok", title: "Sessions are hard work", text }
                : { tone: "good", title: "On track", text };
  return { weeks, share, keysDone, keysPlanned, sessions, verdict, rampUp, paces };
}

/** The plan's weekly growth from here: the median rise between building weeks ahead (0.05 if none). */
export function currentGrowth(plan: Plan, today: string): number {
  const ahead = plan.weeks.filter((w) => w.start > today && w.kmMin).slice(0, 12);
  const rises: number[] = [];
  for (let i = 1; i < ahead.length; i++) {
    const a = ahead[i - 1].kmMin!;
    const b = ahead[i].kmMin!;
    if (b > a && diffDays(ahead[i - 1].start, ahead[i].start) === 7) rises.push(b / a - 1);
  }
  return median(rises) ?? 0.05;
}
