import { addDays, diffDays } from "../../core/time";
import { firstChangeableMonday, mondayOf, WEEK_KEYS, type Plan } from "./plan";
import { predictTime } from "./vo2";
import { buildPlan, pacesFor, type BuildOptions, type History, type Paces } from "./planBuilder";

/*
 * Monday re-plan (plan generator v2 spec, step 7): suggest and confirm, never automatic.
 *
 * Each week the app checks the plan against what's happened. If something has moved enough to matter, it
 * suggests a re-plan, says why, and shows what would change; nothing changes until you confirm. A re-plan
 * builds from the plan's original first Monday with the same choices (so the season, volume and session
 * progressions carry on as before) and replaces only the weeks from the first changeable Monday: the weeks
 * you've done stay, and so does your week count.
 *
 * What triggers a suggestion:
 *  - A race changed since the plan was built: its date moved, an approximate date was fixed, it was removed, or
 *    a new race was added inside the plan. (Checked any day: re-plan when you fix a date.)
 *  - Fitness: your VDOT now is 1.0 or more away from the plan's projection for this week (paces would move by
 *    about 3–4 s/km).
 *  - Missed training: last week was under 70% of its planned km, or the last two weeks were both under 85%.
 *    The re-plan then eases back in: 70% of the planned km the first week (or 10% over what you ran, if more),
 *    85% the second, then the plan.
 * The other checks run once the week has started (Monday on), looking at last week.
 */

export type ReplanKind = "race" | "fitness" | "missed";
export interface ReplanReason {
  kind: ReplanKind;
  text: string;
}
export interface ReplanInput {
  today: string;
  /** Your fitness now (VDOT), if known. */
  vdotNow: number | null;
  /** Km run in each week, by Monday. */
  weekKm: Map<string, number>;
}

const fmt = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** Why the plan might want a re-plan now (empty: it doesn't). */
export function replanReasons(plan: Plan, x: ReplanInput): ReplanReason[] {
  const b = plan.built;
  if (!b || !b.raceDate || b.raceDate <= x.today) return [];
  const out: ReplanReason[] = [];
  const from = firstChangeableMonday(x.today);

  // Races changed since the build (the build keeps a snapshot of the races it planned around).
  if (plan.vdotTargets) {
    const snap = plan.vdotTargets.filter((t) => t.date >= from && t.date !== b.raceDate);
    const now = plan.races.filter((r) => r.date && r.date >= from && r.date < b.raceDate);
    for (const t of snap) {
      const r = plan.races.find((q) => q.name === t.name);
      if (!r || !r.date) out.push({ kind: "race", text: `${t.name} is no longer in your races.` });
      else if (r.date !== t.date) out.push({ kind: "race", text: `${t.name} moved from ${fmt(t.date)} to ${fmt(r.date)}${r.approx ? " (approximate)" : ""}.` });
      else if (t.approx && !r.approx) out.push({ kind: "race", text: `${t.name}'s date is now fixed: ${fmt(r.date)}.` });
    }
    for (const r of now) if (!plan.vdotTargets.some((t) => t.name === r.name)) out.push({ kind: "race", text: `${r.name} (${fmt(r.date!)}) was added after the plan was built.` });
  }

  const monday = mondayOf(x.today);
  const week = plan.weeks.find((w) => w.start === monday);
  if (week && week.start > b.start) {
    if (x.vdotNow != null && week.vdot != null && Math.abs(x.vdotNow - week.vdot) >= 1) {
      const up = x.vdotNow > week.vdot;
      out.push({ kind: "fitness", text: `Your fitness is VDOT ${x.vdotNow.toFixed(1)}; the plan expected ${week.vdot.toFixed(1)} by now, so its paces are ${up ? "too easy" : "too hard"}.` });
    }
    const ratio = (m: string) => {
      const w = plan.weeks.find((q) => q.start === m);
      const p = w?.kmMin ?? null;
      return w && p && p > 0 && m >= b.start ? (x.weekKm.get(m) ?? 0) / p : null;
    };
    const r1 = ratio(addDays(monday, -7));
    const r2 = ratio(addDays(monday, -14));
    if (r1 != null && (r1 < 0.7 || (r1 < 0.85 && r2 != null && r2 < 0.85))) {
      const last = plan.weeks.find((q) => q.start === addDays(monday, -7))!;
      out.push({ kind: "missed", text: `Last week was ${Math.round(x.weekKm.get(last.start) ?? 0)} of ${last.kmMin} km${r1 >= 0.7 ? ", the second short week in a row" : ""}: the next two weeks would ease back in.` });
    }
  }
  return out;
}

/** A key for the reasons, so a dismissed suggestion comes back only when something new happens. */
export const reasonsKey = (rs: ReplanReason[], today: string) => `${mondayOf(today)}|${rs.map((r) => r.text).join("|")}`;

/** The re-planned plan (not saved): the same choices, from the first changeable Monday. */
export function replan(plan: Plan, rs: ReplanReason[], x: ReplanInput & { history: History }, patch: Partial<BuildOptions> = {}): Plan {
  const b = plan.built!;
  const missed = rs.some((r) => r.kind === "missed");
  const lastKm = x.weekKm.get(addDays(mondayOf(x.today), -7)) ?? 0;
  const { start: _s, peak: _p, longest: _l, vdot, vdotEnd: _e, history, weeks: _w, ...opts } = b;
  // The original history and fitness, so the season and volume come out as before; then today's fitness moves the
  // paces from here on.
  const h = { ...(history ?? x.history), vdot };
  const weeks = diffDays(b.start, mondayOf(b.raceDate)) / 7 + 1;
  return buildPlan(
    plan,
    {
      ...opts,
      weeks,
      // Races are as they are now (the plan's own list, edits already in it).
      raceEdits: undefined,
      keepRaces: true,
      extraRaces: [],
      anchorStart: b.start,
      vdotNow: x.vdotNow ?? undefined,
      resumeKm: missed ? Math.max(20, lastKm) : undefined,
      ...patch,
    },
    h,
    x.today,
  ).plan;
}

/** What a re-plan changes in the next few weeks, for the confirmation: km before and after, week by week. */
export function replanDiff(before: Plan, after: Plan, today: string, n = 4): { start: string; from: number | null; to: number | null; changed: number }[] {
  const from = firstChangeableMonday(today);
  return after.weeks
    .filter((w) => w.start >= from)
    .slice(0, n)
    .map((w) => {
      const old = before.weeks.find((q) => q.start === w.start);
      const changed = old ? Object.keys({ ...old.sessions, ...w.sessions }).filter((k) => (old.sessions as Record<string, string>)[k] !== (w.sessions as Record<string, string>)[k]).length : 7;
      return { start: w.start, from: old?.kmMin ?? null, to: w.kmMin ?? null, changed };
    });
}

/**
 * This week's days still to come, re-paced for a new fitness (spec v1.3 §3: the current week's paces come from
 * your fitness now too). A re-plan only changes from next Monday, so the paces in the rest of this week's
 * sessions move by the ratio of the two fitnesses' race paces, today's included (once run, its text no longer matters).
 */
export function repaceThisWeek(plan: Plan, today: string, from: number, to: number): Plan {
  const mon = mondayOf(today);
  if (Math.abs(predictTime(5000, to) / predictTime(5000, from) - 1) < 0.002) return plan;
  const di = diffDays(mon, today);
  const fix = (text: string) => repaceText(text, from, to);
  const weeks = plan.weeks.map((w) => {
    if (w.start !== mon) return w;
    const sessions = { ...w.sessions };
    for (const [k, v] of Object.entries(sessions)) if (v && WEEK_KEYS.indexOf(k as (typeof WEEK_KEYS)[number]) >= di) sessions[k as keyof typeof sessions] = fix(v);
    return { ...w, sessions, vdot: Math.round(to * 10) / 10 };
  });
  return { ...plan, weeks };
}

// Paces in a session's text: m:ss, or a range m:ss–m:ss; not a recovery's length ("2:30 jog", "1:30 rest").
const fmtPace = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec) % 60).padStart(2, "0")}`;
export const scalePaces = (text: string, f: number) =>
  text.replace(/\b([2-7]):([0-5]\d)(?:([–-])([2-7]):([0-5]\d))?\b(?!\s*(?:min|jog|rest|recovery|walk|float|standing))/g, (_all: string, m1: string, s1: string, dash: string | undefined, m2: string, s2: string) => {
    const one = (m: string, s: string) => fmtPace(Math.round((+m * 60 + +s) * f));
    return dash ? `${one(m1, s1)}${dash}${one(m2, s2)}` : one(m1, s1);
  });

/** A session's paces (every m:ss between 2:00 and 7:59, not a recovery's length) moved from one fitness to another. */
export function repaceText(text: string, from: number, to: number): string {
  return scalePaces(text, predictTime(5000, to) / predictTime(5000, from));
}

/** Which of the plan's paces a session is built on, from its words. Marathon pace is left alone (it comes from marathon fitness). */
export function sessionZone(text: string): { key: keyof Paces; name: string } | null {
  if (/vo2|5k pace|5 ?k-pace|interval/i.test(text)) return { key: "fivek", name: "VO2 max" };
  if (/threshold|tempo|cruise/i.test(text)) return { key: "threshold", name: "threshold" };
  if (/10 ?k pace|10 ?k-pace/i.test(text)) return { key: "tenk", name: "10k" };
  if (/half[- ]marathon pace|\bHMP\b/i.test(text)) return { key: "hmp", name: "half marathon" };
  return null;
}

/**
 * A session you edited keeps the paces it had when you edited it. This re-paces it to a fitness: the session's
 * own pace (the first after its name, a range's middle) says which fitness it was written for, and every pace in
 * it moves by the ratio of that zone's pace at the two fitnesses. Null when it has no such pace or is already
 * within 3 s.
 */
export function repaceToFitness(text: string, to: number): { text: string; from: number; before: string; after: string; zone: string } | null {
  const z = sessionZone(text);
  if (!z) return null;
  const after = text.slice(Math.max(0, text.search(/vo2|threshold|tempo|cruise|interval|5k|10 ?k|half|HMP/i)));
  const m = /\b([2-7]):([0-5]\d)(?:[–-]([2-7]):([0-5]\d))?\b(?!\s*(?:min|jog|rest|recovery|walk|float|standing))/.exec(after);
  if (!m) return null;
  const lo = +m[1] * 60 + +m[2];
  const hi = m[3] ? +m[3] * 60 + +m[4] : lo;
  const mid = (lo + hi) / 2;
  // The plan writes long VO2 max reps a little slower than 5k pace (4–5 min reps +2 s, 1.6 km reps +4 s).
  const off = z.key !== "fivek" ? 0 : /\b(4|5) min at/.test(after) ? 2 : /\b1\.6 km|1600/.test(after) ? 4 : 0;
  const zp = (v: number) => (pacesFor(v)[z.key] as number) + off;
  let a = 25, b = 90;
  for (let i = 0; i < 50; i++) {
    const c = (a + b) / 2;
    if (zp(c) > mid) a = c;
    else b = c;
  }
  const from = Math.round(((a + b) / 2) * 10) / 10;
  const f = zp(to) / mid;
  // Within 3 s: near enough (the plan's own reps vary that much around the zone).
  if (Math.abs(mid * f - mid) < 3) return null;
  return { text: scalePaces(text, f), from, before: m[0], after: scalePaces(m[0], f), zone: z.name };
}
