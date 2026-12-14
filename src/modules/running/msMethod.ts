import { addDays, diffDays } from "../../core/time";
import { targetTime } from "./fitness";
import { raceKmFor } from "./forecast";
import { firstChangeableMonday, mondayOf, priorityOf, WEEK_KEYS, type DayKey, type Plan, type PlanRace, type PlanWeek } from "./plan";
import { expectedGain, pacesFor, type BuildOptions, type BuiltWeek, type History } from "./planBuilder";
import { vdot as vdotOf } from "./vo2";

/*
 * The "volume + marathon-specific" method (spec v1.6 §0, §4): high, steadily rising volume of daily runs at steady
 * easy (HR 140–150), two marathon-specific key sessions a week (a continuous run at marathon pace, and a long run
 * with marathon-pace blocks), true recovery runs only after the long run or a session, threshold every 7–10 days
 * and VO2 max every 2 weeks through the winter, then sharpening only; a cutback every 5th week and a 2-week taper.
 * Six running days: Saturday off (ski days in season), long run on Sunday.
 */

export interface MsSettings {
  /** Regular VO2 max: every week, every 2 weeks, or only sharpening before races. */
  vo2: "weekly" | "2w" | "sharpen";
  /** Regular VO2 max (and the threshold every 7–10 days) until these dates; then sharpening and checks only. */
  vo2Until: string | null;
  thresholdUntil: string | null;
  /** Weekly km, low to high, through each kind of block. */
  volume: { base: [number, number]; spec1: [number, number]; summer: [number, number]; spec2: [number, number] };
  /** A cutback week (70%) every nth week. */
  cutEvery: number;
  /** Marathon-pace volume cut by 25% for some weeks (the method check's amber action). */
  mpCut?: { from: string; weeks: number } | null;
}

/** The spec's settings for this runner, adapted from the method (about 70% of the model's volume). */
export function msDefaults(start: string): MsSettings {
  const baseEnd = addDays(start, 12 * 7 - 1);
  return {
    vo2: "2w",
    vo2Until: baseEnd,
    thresholdUntil: addDays(baseEnd, 3),
    volume: { base: [85, 95], spec1: [95, 110], summer: [90, 105], spec2: [110, 120] },
    cutEvery: 5,
    mpCut: null,
  };
}

type Kind = "base" | "specific" | "taper" | "recovery";
interface Segment {
  kind: Kind;
  name: string;
  start: string;
  end: string;
  vol: [number, number];
  long: [number, number];
  /** Most marathon-pace km in a long run in this block. */
  longMpCap: number;
  race?: PlanRace;
}

const shortName = (r: PlanRace) => r.name.split(/\s+/)[0];
const W = (d: string, n: number) => addDays(d, n * 7);

/** The year's blocks: volume base, each A race's specific block and 2-week taper, and 3 weeks' recovery between. */
export function msSegments(start: string, races: PlanRace[], end: string, s: MsSettings): Segment[] {
  const as = races.filter((r) => r.date && r.date >= start && priorityOf(r) === "A" && (raceKmFor(r) ?? 0) >= 30).sort((a, b) => a.date!.localeCompare(b.date!));
  const out: Segment[] = [];
  let cursor = start;
  let first = true;
  for (const r of as) {
    const raceMon = mondayOf(r.date!);
    const taper = W(raceMon, -1);
    const minBase = first ? 12 : 8;
    let spec = W(taper, -14);
    if (spec < W(cursor, minBase)) spec = W(cursor, minBase);
    if (spec >= taper) spec = cursor;
    if (spec > cursor)
      out.push({ kind: "base", name: first ? "Volume base" : "Summer volume", start: cursor, end: addDays(spec, -1), vol: first ? s.volume.base : s.volume.summer, long: first ? [24, 28] : [24, 30], longMpCap: 10 });
    out.push({ kind: "specific", name: `${shortName(r)}-specific`, start: spec, end: addDays(taper, -1), vol: first ? s.volume.spec1 : s.volume.spec2, long: first ? [28, 33] : [30, 35], longMpCap: first ? 16 : 20, race: r });
    out.push({ kind: "taper", name: `${shortName(r)} taper`, start: taper, end: addDays(raceMon, 6), vol: first ? s.volume.spec1 : s.volume.spec2, long: [22, 24], longMpCap: 8, race: r });
    cursor = W(raceMon, 1);
    first = false;
    if (as.indexOf(r) < as.length - 1) {
      out.push({ kind: "recovery", name: "Recovery", start: cursor, end: addDays(W(cursor, 3), -1), vol: s.volume.summer, long: [14, 22], longMpCap: 0 });
      cursor = W(cursor, 3);
    }
  }
  if (cursor <= end) out.push({ kind: "base", name: first ? "Volume base" : "Base", start: cursor, end: addDays(mondayOf(end), 6), vol: s.volume.base, long: [24, 28], longMpCap: 10 });
  return out.filter((x) => x.start <= x.end);
}

const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec) % 60).padStart(2, "0")}`;
const rng = (a: number, w = 4) => `${fmt(a)}–${fmt(a + w)}`;
const lerp = (a: number, b: number, t: number) => a + (b - a) * Math.max(0, Math.min(1, t));

const LONG_MP = [6, 8, 9, 10, 12, 12, 14, 14, 16, 16, 18, 20];
const blocks = (km: number) =>
  ({ 6: "2 × 3 km", 8: "2 × 4 km", 9: "3 × 3 km", 10: "2 × 5 km", 12: "3 × 4 km", 14: "2 × 7 km", 16: "2 × 8 km", 18: "3 × 6 km", 20: "2 × 10 km" })[km] ?? `${km} km`;
const VO2 = [
  { reps: "5 × 4 min", jog: "2:30 jog", km: 12 },
  { reps: "6 × 3 min", jog: "2 min jog", km: 12 },
  { reps: "5 × 1 km", jog: "2 min jog", km: 11 },
  { reps: "4 × 5 min", jog: "3 min jog", km: 12 },
];
const THRESHOLD = [
  { reps: "2 × 15 min", jog: "3 min jog", km: 14 },
  { reps: "3 × 10 min", jog: "2 min jog", km: 14 },
  { reps: "4 × 8 min", jog: "2 min jog", km: 15 },
  { reps: "25 min continuous", jog: "", km: 13 },
];

export interface MsWeek extends BuiltWeek {
  sessions: Partial<Record<DayKey, string>>;
  sized: Partial<Record<DayKey, number>>;
  mpKm: number;
  notes: string;
  segment: string;
}

interface Ctx {
  /** Speed fitness and endurance gap for a week, for the paces. */
  vdotAt: (monday: string) => number;
  gapAt: (monday: string) => number;
  goalSec: number | null;
  lthr: number;
}

/** Every week of the method from `start` to the last A race, deterministic: the same dates give the same weeks. */
export function msWeeks(start: string, races: PlanRace[], end: string, s: MsSettings, c: Ctx): MsWeek[] {
  const segs = msSegments(start, races, end, s);
  const out: MsWeek[] = [];
  let sinceCut = 0;
  let mpRunN = 0;
  let longMpN = 0;
  let vo2N = 0;
  let thrN = 0;
  let lastFull = s.volume.base[0];
  let lastThresholdCheck = "";
  let lastSpeedCheck = "";
  for (const seg of segs) {
    const n = diffDays(seg.start, seg.end) / 7 + 1 | 0;
    if (seg.kind === "recovery") {
      mpRunN = 0;
      longMpN = Math.max(0, longMpN - 4);
      sinceCut = 0;
    }
    for (let j = 0; j < n; j++) {
      const m = W(seg.start, j);
      const v = c.vdotAt(m);
      const p = pacesFor(v);
      const mv = v - c.gapAt(m);
      let mp = pacesFor(mv).mp;
      // Goal pace only inside the specific block, once marathon fitness is within 1.5 of it (spec v1.4).
      if (c.goalSec && seg.kind !== "base" && vdotOf(42195, c.goalSec) - mv <= 1.5) mp = Math.min(mp, c.goalSec / 42.195);
      const ses: Partial<Record<DayKey, string>> = {};
      const sized: Partial<Record<DayKey, number>> = {};
      const race = races.find((r) => r.date && r.date >= m && r.date <= addDays(m, 6));
      const raceKm = race ? raceKmFor(race) ?? 10 : 0;
      const aRace = race && seg.race && race.date === seg.race.date;
      const ski = +m.slice(5, 7) <= 3 || +m.slice(5, 7) === 12;
      const restSat = ski ? "Rest from running (ski day)" : "Rest";
      const cutMp = s.mpCut && m >= s.mpCut.from && m < W(s.mpCut.from, s.mpCut.weeks) ? 0.75 : 1;
      const mpText = (km: number) => `${km + 5} km with 3 km warm-up, MP run: ${km} km at MP ${rng(mp)} (HR guide 168–176), 2 km cool-down`;
      const thrText = (i: number, check = false) => {
        const t = THRESHOLD[i % THRESHOLD.length];
        const x = check ? THRESHOLD[0] : t;
        return `${x.km} km with 3 km warm-up, ${check ? "Threshold check" : "Threshold"}: ${x.reps} at ${rng(p.threshold)}${x.jog ? `, ${x.jog}` : ""}, heart rate cap ${c.lthr}, 2 km cool-down`;
      };
      const vo2Text = (i: number) => {
        const t = VO2[i % VO2.length];
        return `${t.km} km with 3 km warm-up, VO2 max: ${t.reps} at ${rng(p.interval)}, ${t.jog}, 2 km cool-down`;
      };
      let cut = false;
      let km: number;
      let long = 0;
      let notes = "";
      let mpWeek = 0;

      if (seg.kind === "taper") {
        const raceWeek = j === n - 1;
        km = Math.round(lastFull * (raceWeek ? 0.55 : 0.75));
        if (!raceWeek) {
          const mpk = Math.round(10 * cutMp);
          ses.mon = "10 km recovery (HR under 135)";
          ses.tue = "14 km steady easy (HR 140–150) + 6 × 20 s strides";
          ses.wed = "12 km steady easy (HR 140–150)";
          ses.thu = mpText(mpk);
          ses.fri = "10 km recovery (HR under 135)";
          ses.sat = restSat;
          long = 22;
          ses.sun = `${long} km long run: last 6 km at MP ${rng(mp)}, the rest easy`;
          mpWeek = mpk + 6;
          notes = `Taper for ${seg.race!.name}: volume down, marathon pace kept.`;
        } else {
          ses.mon = "8 km recovery (HR under 135)";
          ses.tue = `12 km with 3 km warm-up, 2 × 3 km at MP ${rng(mp)}, 1 km easy between, 2 km cool-down`;
          ses.wed = "10 km steady easy (HR 140–150)";
          ses.thu = "8 km easy + 4 × 20 s strides";
          ses.fri = "Rest";
          ses.sat = "5 km easy + 4 × 20 s strides";
          ses.sun = "Rest";
          mpWeek = 6;
          notes = `Race week: ${seg.race!.name}. Short and sharp, then race.`;
        }
      } else if (seg.kind === "recovery") {
        const f = [0.45, 0.65, 0.85][j] ?? 0.85;
        km = Math.round(seg.vol[0] * f);
        if (j === 0) {
          Object.assign(ses, { mon: "Rest", tue: "8 km recovery (HR under 135)", wed: "8 km recovery (HR under 135)", thu: "Rest", fri: "8 km easy", sat: "Rest", sun: "12 km easy" });
          notes = "After the marathon: easy running only, no sessions. Take a day off whenever your legs ask.";
        } else if (j === 1) {
          Object.assign(ses, { mon: "8 km recovery (HR under 135)", tue: "12 km steady easy (HR 140–150)", wed: "10 km steady easy (HR 140–150) + 6 × 20 s strides", thu: "12 km steady easy (HR 140–150)", fri: "8 km recovery (HR under 135)", sat: "Rest", sun: "16 km easy long run" });
          long = 16;
          notes = "Second week after the marathon: steady running and strides, a little more each day.";
        } else {
          mpRunN = 1;
          Object.assign(ses, { mon: "10 km recovery (HR under 135)", tue: "14 km steady easy (HR 140–150)", wed: "14 km steady easy (HR 140–150) + 6 × 20 s strides", thu: mpText(8), fri: "10 km recovery (HR under 135)", sat: "Rest", sun: "22 km easy long run" });
          long = 22;
          mpWeek = 8;
          notes = "Third week after: one short marathon-pace run; the next block starts next week.";
        }
      } else {
        // Base and specific weeks.
        const fullIdx = j;
        const target = Math.round(lerp(seg.vol[0], seg.vol[1], fullIdx / Math.max(1, n - 1)));
        const bRace = race && !aRace;
        cut = !bRace && sinceCut >= s.cutEvery - 1;
        if (bRace && sinceCut >= s.cutEvery - 2) sinceCut = -1;
        km = cut ? Math.round(lastFull * 0.7) : bRace ? Math.round(target * 0.85) : target;
        if (!cut && !bRace) lastFull = km;
        sinceCut = cut ? 0 : sinceCut + 1;

        const winter = s.thresholdUntil != null && m <= s.thresholdUntil;
        const vo2On = s.vo2Until != null ? m <= s.vo2Until : s.vo2 !== "sharpen";
        const parity = diffDays(start, m) / 7 % 2;
        // Tuesday: VO2 max every 2 weeks (or every week) through the winter; threshold the other weeks; after it,
        // a threshold check and a speed check every 5 weeks, steady running otherwise.
        let tue: "vo2" | "threshold" | "thrCheck" | "speedCheck" | "steady" = "steady";
        let thu: "mp" | "threshold" = "mp";
        if (vo2On && s.vo2 === "weekly") {
          tue = "vo2";
          if (winter && parity === 0) thu = "threshold";
        } else if (vo2On && s.vo2 === "2w") {
          if (parity === 0) {
            tue = "vo2";
            if (winter) thu = "threshold";
          } else tue = winter ? "threshold" : "steady";
        } else if (winter) tue = "threshold";
        if (!winter && tue === "steady" && !bRace && !cut) {
          if (!lastThresholdCheck || diffDays(lastThresholdCheck, m) >= 35) tue = "thrCheck";
          else if (!lastSpeedCheck || diffDays(lastSpeedCheck, m) >= 35) tue = diffDays(lastThresholdCheck, m) >= 14 ? "speedCheck" : "steady";
        }
        if (cut) tue = "steady";
        if (tue === "thrCheck") lastThresholdCheck = m;
        if (tue === "speedCheck") lastSpeedCheck = m;
        if (tue === "threshold" && winter) lastThresholdCheck = m;
        if (tue === "vo2" && winter && parity === 0) lastSpeedCheck = m;

        const rec = cut ? 8 : 11;
        ses.mon = `${rec} km recovery (HR under 135)`;
        sized.mon = rec;
        ses.fri = `${rec} km recovery (HR under 135)`;
        sized.fri = rec;
        ses.sat = restSat;
        sized.sat = 0;

        // Thursday: the marathon-pace run (or threshold, which may take its place through the winter).
        let mpRun = 0;
        if (bRace) {
          ses.thu = "12 km steady easy (HR 140–150) + 4 × 20 s strides";
          sized.thu = 12;
        } else if (thu === "threshold") {
          ses.thu = thrText(thrN++);
          sized.thu = THRESHOLD[(thrN - 1) % THRESHOLD.length].km;
        } else {
          mpRun = Math.min(20, 8 + 4 * mpRunN);
          // A cutback week keeps a short one.
          if (cut) mpRun = 8;
          else mpRunN++;
          mpRun = Math.max(6, Math.round(mpRun * cutMp));
        }

        // Tuesday.
        if (bRace) {
          const half = raceKm > 15;
          ses.tue = half
            ? `12 km with 3 km warm-up, Half marathon pace: 3 × 2 km at HMP ${rng(p.hmp)}, 2 min jog, 2 km cool-down`
            : `10 km with 3 km warm-up, 10k pace: 4 × 1 km at ${rng(p.tenk)}, 2 min jog, 2 km cool-down`;
          sized.tue = half ? 12 : 10;
        } else if (tue === "vo2") {
          ses.tue = vo2Text(vo2N++);
          sized.tue = VO2[(vo2N - 1) % VO2.length].km;
        } else if (tue === "threshold" || tue === "thrCheck") {
          ses.tue = thrText(thrN++, tue === "thrCheck");
          sized.tue = tue === "thrCheck" ? THRESHOLD[0].km : THRESHOLD[(thrN - 1) % THRESHOLD.length].km;
        } else if (tue === "speedCheck") {
          ses.tue = `11 km with 3 km warm-up, Speed check: 5 × 1 km at 5K pace ${rng(p.fivek)}, 2 min jog, 2 km cool-down`;
          sized.tue = 11;
        }

        // Sunday: the long run (with marathon-pace blocks), or the race.
        let longMp = 0;
        if (bRace && race) {
          const dk = WEEK_KEYS[(diffDays(m, race.date!) + 7) % 7];
          ses[dk] = `${race.name}: race`;
          sized[dk] = Math.round(raceKm + 5);
          const before = WEEK_KEYS[(WEEK_KEYS.indexOf(dk) + 6) % 7];
          const after = WEEK_KEYS[(WEEK_KEYS.indexOf(dk) + 1) % 7];
          ses[before] = "6 km easy + 4 × 20 s strides";
          sized[before] = 6;
          if (dk !== "sun") {
            ses.sun = after === "sun" ? "14 km recovery (HR under 135)" : "16 km easy long run";
            sized.sun = after === "sun" ? 14 : 16;
            if (dk === "sat") ses.fri = "6 km easy + 4 × 20 s strides";
          }
          notes = `Checkpoint race: ${race.name}. Run it hard: it tests the method (Progress › Method).`;
        } else {
          long = Math.round(lerp(seg.long[0], seg.long[1], j / Math.max(1, n - 1)));
          if (cut) {
            long = Math.max(18, long - 8);
            ses.sun = `${long} km easy long run`;
          } else {
            longMp = Math.min(seg.longMpCap, LONG_MP[Math.min(longMpN, LONG_MP.length - 1)]);
            longMp = Math.round(longMp * cutMp);
            longMpN++;
          }
          sized.sun = long;
        }

        // Marathon-pace km stay within a quarter of the week (long-run blocks give way first, then the MP run).
        const cap = Math.floor(km * 0.24); // a little under, as the day sizes round
        while (mpRun + longMp > cap && longMp > 6) longMp = [...LONG_MP].reverse().find((x) => x < longMp) ?? 6;
        while (mpRun + longMp > cap && mpRun > 8) mpRun -= 2;
        if (mpRun) {
          ses.thu = mpText(mpRun);
          sized.thu = mpRun + 5;
        }
        if (!bRace && !cut && longMp) {
          const progressive = longMpN % 3 === 0;
          ses.sun = progressive
            ? `${long} km progressive long run: easy, then steady, last ${longMp} km at MP ${rng(mp)}`
            : `${long} km long run: ${blocks(longMp)} at MP ${rng(mp)} (1 km steady between), the rest easy`;
        }
        mpWeek = mpRun + longMp;

        // The daily runs fill the rest: steady easy, 12–20 km; strides or hill sprints once a week.
        const fixed = Object.entries(sized).reduce((a, [, x]) => a + (x ?? 0), 0);
        const free: DayKey[] = (["tue", "wed", "thu"] as DayKey[]).filter((k) => ses[k] == null);
        let left = km - fixed;
        if (free.length) {
          const each = Math.max(10, Math.min(20, Math.round(left / free.length)));
          for (const k of free) {
            sized[k] = each;
            left -= each;
          }
          // Rounding goes on Wednesday.
          if (sized.wed != null && ses.wed == null) sized.wed = Math.max(10, Math.min(20, sized.wed + left));
          for (const k of free) ses[k] = `${sized[k]} km steady easy (HR 140–150)`;
        }
        if (ses.wed && /steady easy/.test(ses.wed)) ses.wed += parity === 0 ? " + 6 × 20 s strides" : " + 6 × 10 s hill sprints";
        else if (ses.tue && /steady easy/.test(ses.tue)) ses.tue += " + 6 × 20 s strides";
        if (!notes)
          notes = cut
            ? "Cutback week: about 70% of the volume, the sessions kept short, to absorb the last few weeks."
            : tue === "thrCheck"
              ? "Threshold check this week: 2 × 15 min under the heart-rate cap; the method check compares the pace."
              : tue === "speedCheck"
                ? "Speed check this week: 5 × 1 km at 5k pace; the method check compares it with your baseline."
                : "";
      }
      for (const k of WEEK_KEYS) if (!ses[k]) ses[k] = "Rest";
      const total = Math.round(WEEK_KEYS.reduce((a, k) => a + (sized[k] ?? kmOf(ses[k]!)), 0));
      out.push({ monday: m, phase: seg.kind === "taper" ? (j === n - 1 ? "race" : "taper") : seg.kind === "recovery" ? "recover" : seg.kind === "specific" ? "specific" : "base", km: total, long, cut, sessions: ses, sized, mpKm: mpWeek, notes, segment: seg.name, label: seg.name });
    }
  }
  return out;
}

const kmOf = (t: string) => +(/^(\d+(?:\.\d+)?)\s*km/.exec(t)?.[1] ?? 0);

/**
 * Builds (or re-plans) the plan with the MS method: the weeks before `start` stay as they are; from the first
 * changeable Monday every week is the method's. Called by buildPlan when the method is "ms", so the app's re-plans
 * (a fitness change, missed training) keep the method.
 */
export function buildMsPlan(old: Plan, o: BuildOptions, h: History, today: string): { plan: Plan; weeks: BuiltWeek[] } {
  const firstAllowed = firstChangeableMonday(today);
  const start = o.anchorStart ?? (o.ms ? firstAllowed : firstAllowed);
  const from = start < firstAllowed ? firstAllowed : start;
  const settings = o.ms ?? msDefaults(start);
  const end = o.raceDate;
  const goalSec = o.target ? targetTime(o.target, 42195) : null;
  const v0 = o.vdotNow ?? h.vdot ?? 50;
  const N = diffDays(from, mondayOf(end)) / 7 + 1;
  const vGoal = goalSec ? vdotOf(42195, goalSec) + 0.5 : null;
  const vEnd = Math.max(v0, Math.min(vGoal ?? v0 + 9, v0 + expectedGain(N, o.level)));
  const vdotAt = (m: string) => (m < from ? v0 : lerp(v0, vEnd, diffDays(from, m) / 7 / Math.max(1, N - 1)));
  const gap0 = o.enduranceGap ?? 2.9;
  const lthr = o.hr?.lthr ?? 185;

  // The endurance gap closes by 0.3 for every 4 weeks of durable volume (a long run of 28 km+, 70 km+ a week); 0.5 at least.
  const shell = msWeeks(start, old.races, end, settings, { vdotAt, gapAt: () => gap0, goalSec, lthr });
  const gapAt = (m: string) => {
    const before = shell.filter((w) => w.monday >= from && w.monday < m);
    let blocks = 0;
    for (let i = 0; i + 4 <= before.length; i += 4) if (before.slice(i, i + 4).some((w) => w.long >= 28) && before.slice(i, i + 4).every((w) => w.km >= 70 || w.cut)) blocks++;
    return Math.max(0.5, gap0 - 0.3 * blocks);
  };
  const all = msWeeks(start, old.races, end, settings, { vdotAt, gapAt, goalSec, lthr });
  // Back after missed training: the first new week at 70% (or 10% over last week), the second 85%.
  if (o.resumeKm != null) {
    const [a, b] = all.filter((w) => w.monday >= from);
    for (const [w, f] of [[a, 0.7], [b, 0.85]] as const) if (w) w.km = Math.min(w.km, Math.round(Math.max(w.km * f, o.resumeKm * 1.1)));
  }
  const weeksNew: PlanWeek[] = all
    .filter((w) => w.monday >= from)
    .map((w, i) => ({
      week: String(diffDays(start, w.monday) / 7 + 1),
      start: w.monday,
      end: addDays(w.monday, 6),
      phase: w.label ?? "",
      km: String(w.km),
      kmMin: w.km,
      kmMax: w.km,
      sessions: w.sessions,
      notes: [w.notes, w.mpKm ? `Marathon pace this week: ${w.mpKm} km.` : ""].filter(Boolean).join(" "),
      vdot: Math.round(vdotAt(w.monday) * 10) / 10,
      ...(i > 12 ? { provisional: true } : {}),
    }));

  // Phases, from the blocks.
  const segs = msSegments(start, old.races, end, settings);
  const SUMMARY: Record<Kind, (s: Segment) => string> = {
    base: (s) => `${s.vol[0]}–${s.vol[1]} km. Daily runs at steady easy (HR 140–150), a marathon-pace run and a long run with marathon-pace blocks; ${s.start <= (settings.thresholdUntil ?? "") ? "threshold every 7–10 days and VO2 max every 2 weeks" : "a threshold check and a speed check every 5 weeks"}.`,
    specific: (s) => `${s.vol[0]}–${s.vol[1]} km. Marathon-specific: the marathon-pace run grows to 20 km, long runs to ${s.long[1]} km with up to ${s.longMpCap} km at marathon pace; sharpening only.`,
    taper: (s) => `2-week taper for ${s.race?.name}: volume down to about 75% then 55%, marathon pace kept.`,
    recovery: () => "Three weeks of recovery: easy running only, then steady running and strides, then one short marathon-pace run.",
  };
  const phases: Plan["phases"] = segs.filter((s) => s.end >= from).map((s) => ({ name: s.name, start: s.start < from ? from : s.start, end: s.end, summary: SUMMARY[s.kind](s) }));

  const pNow = pacesFor(v0);
  const pEnd = pacesFor(vEnd);
  const mNow = pacesFor(v0 - gap0).mp;
  const mEnd = pacesFor(vEnd - gapAt(mondayOf(end))).mp;
  const zone = (z: string, now: string, later: string, hr: string, use: string) => ({ zone: z, now, autumn: later, hr, use });
  const r2 = (a: number, b: number) => `${fmt(a)}–${fmt(b)}`;
  const paces: Plan["paces"] = [
    zone("Recovery", r2(...(pNow.recovery as [number, number])), r2(...(pEnd.recovery as [number, number])), "under 135", "The day after the long run or a session"),
    zone("Easy (steady)", r2(...(pNow.easy as [number, number])), r2(...(pEnd.easy as [number, number])), "140–150", "Daily runs, 12–20 km: steady easy, below the aerobic threshold"),
    zone("Long run (easy part)", r2(...(pNow.long as [number, number])), r2(...(pEnd.long as [number, number])), "140–154", "Long runs around the marathon-pace blocks"),
    zone("Marathon pace (MP)", rng(mNow), rng(mEnd), "168–176", "The MP run and the long run's blocks: from your marathon fitness, never goal pace until you're within 1.5 of it"),
    zone("Half marathon pace (HMP)", rng(pNow.hmp), rng(pEnd.hmp), "176–181", "Sharpening before a half"),
    zone("Threshold (T)", rng(pNow.threshold), rng(pEnd.threshold), `under ${lthr}`, `Threshold sessions and checks: heart rate capped at ${lthr}`),
    zone("10k pace", rng(pNow.tenk), rng(pEnd.tenk), "", "Sharpening before a 10k"),
    zone("5k / VO2 intervals", rng(pNow.interval), rng(pEnd.interval), "185–192", "VO2 max reps and the speed check"),
    zone("Strides and hill sprints", "By feel", "By feel", "", "Fast but relaxed, full recovery"),
  ];
  const rules = [
    "Volume first: six days a week, Saturday off (a ski day in season), long run on Sunday. Volume rises steadily, with a cutback week (about 70%) every fifth week.",
    "Daily runs are 12–20 km at steady easy, heart rate 140–150 (below the aerobic threshold). True recovery runs, under 135, only the day after the long run or a session.",
    "Two key sessions a week, both for the marathon: a continuous run at marathon pace (8 km building by no more than 4 km at a time to 20 km), and a long run with marathon-pace blocks (2 × 3 km building to 10–20 km), sometimes progressive.",
    "Marathon pace comes from your marathon fitness (your fitness less the endurance gap), never your goal pace until you're within 1.5 of it; marathon-pace km stay under a quarter of the week.",
    `Through the winter: threshold every 7–10 days with the heart rate capped at ${lthr} (it can take the marathon-pace run's place) and VO2 max every 2 weeks${settings.vo2Until ? ` until ${new Date(settings.vo2Until + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}; then sharpening only, with a threshold check and a speed check every 5 weeks.`,
    "Races between are checkpoints, run hard with little taper; each A marathon gets a 2-week taper.",
    "Progress › Method checks whether it's working: marathon-pace heart rate, long-run durability, easy-run efficiency, the threshold and speed checks, races, and recovery.",
  ];

  const keep = old.weeks.filter((w) => w.start < from);
  const keepAfter = old.weeks.filter((w) => w.start > mondayOf(end));
  const { previous: _p, baseWeeks: _b, prefs: _q, hrZones: _hz, ...prev } = old;
  const changes = old.changes ? { ...old.changes, weeks: Object.fromEntries(Object.entries(old.changes.weeks ?? {}).filter(([w]) => w < from)) } : old.changes;
  const plan: Plan = {
    ...old,
    title: old.title,
    source: `MS method (volume + marathon-specific), from ${new Date(start + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`,
    exported: today,
    phases: [...old.phases.filter((p) => p.end && p.end < from).map((p) => p), ...old.phases.filter((p) => p.start && p.start < from && p.end && p.end >= from).map((p) => ({ ...p, end: addDays(from, -1) })), ...phases],
    weeks: [...keep, ...weeksNew, ...keepAfter],
    paces,
    rules,
    adjust: null,
    baseWeeks: undefined,
    changes,
    built: {
      ...o,
      method: "ms",
      ms: settings,
      anchorStart: undefined,
      vdotNow: undefined,
      resumeKm: undefined,
      start,
      weeks: diffDays(start, mondayOf(end)) / 7 + 1,
      peak: Math.max(...all.map((w) => w.km)),
      longest: Math.max(...all.map((w) => w.long)),
      vdot: Math.round(v0 * 10) / 10,
      vdotEnd: Math.round(vEnd * 10) / 10,
      vdotGoal: vGoal != null ? Math.round(vGoal * 10) / 10 : undefined,
      gapRace: Math.round(gapAt(mondayOf(end)) * 10) / 10,
      history: h,
    },
    previous: prev,
  };
  return { plan, weeks: all };
}
