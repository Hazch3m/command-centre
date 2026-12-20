import { Note } from "./common";
import { useEffect, useMemo, useRef, useState } from "react";
import { kvGet, kvSet } from "../core/db";
import { notifyChanged, useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { targetTime } from "../modules/running/fitness";
import { forecastWeek } from "../modules/running/forecast";
import { checkPace } from "../modules/running/paceGuard";
import { findSwaps } from "../modules/running/autoMatch";
import { loadDetails, setOverride } from "../modules/running/strava";
import { addDays, useToday } from "../core/time";
import { setFitness } from "../modules/running/currentFitness";
import { mondayOf } from "../modules/running/plan";
import { applyFitness, saveFitnessState, setRaceFlag, useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { pacesFor } from "../modules/running/planBuilder";

const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const fmtP = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

function useWeekKm() {
  const { runs = [] } = useRunningData();
  return useMemo(() => {
    const m = new Map<string, number>();
    for (const r of runs) if (/run/i.test(r.sport)) m.set(mondayOf(r.date), (m.get(mondayOf(r.date)) ?? 0) + r.distance / 1000);
    return m;
  }, [runs]);
}

/**
 * Applies the changes that happen by themselves (spec v1.3 §2): a race result, and easing off after a layoff.
 * Re-plans when fitness moves 0.3 or more, and leaves a notice. Mounted once, at the app's root.
 */
export function FitnessAuto() {
  const cf = useCurrentFitness();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const today = useToday();
  const weekKm = useWeekKm();
  const busy = useRef<string | null>(null);
  const a = cf?.assessment;
  useEffect(() => {
    if (!cf || !plan || !a || a.mode !== "auto" || a.proposed == null) return;
    const key = `${a.kind}|${a.proposed}|${a.sources.map((s) => s.runId).join(",")}|${today}`;
    if (busy.current === key) return;
    busy.current = key;
    const was = cf.state.vdot;
    const why = a.why ?? "";
    let next = setFitness(cf.state, a.proposed, today, a.kind ?? "race", why, a.sources);
    next = {
      ...next,
      notice: {
        on: today,
        text:
          a.kind === "race"
            ? `Fitness updated from ${a.sources[0]?.label ?? "your race"}: ${a.proposed.toFixed(1)} (was ${was.toFixed(1)}).${Math.abs(a.proposed - was) >= 0.3 ? " Your paces from here are re-planned." : ""}`
            : `${why} Fitness ${a.proposed.toFixed(1)} (was ${was.toFixed(1)}).`,
      },
    };
    void applyFitness({ plan, runs, today, from: was, next, gap: cf.gapNow, overrides, weekKm }).catch(() => (busy.current = null));
  }, [cf, plan, a, runs, today, overrides, weekKm]);
  return null;
}

// ---- Pace safety (spec v1.4 §4) -------------------------------------------------------------------------------

const GUARD = "pace.guard.v1";
interface GuardEntry {
  date: string;
  zone: string;
  was: string;
  now: string;
  /** The session as it was (for Undo) and as it is now. */
  before: string;
  after: string;
  at: string;
  seen?: boolean;
}
interface GuardStore {
  log: GuardEntry[];
  /** Sessions you kept as written (Undo): date|text. */
  keep: string[];
}
const loadGuard = () => kvGet<GuardStore>(GUARD, { log: [], keep: [] });

/**
 * Every session this week and next is checked against its zone at your current fitness: more than 2% faster and
 * it's put back on the zone's pace, logged, and you're told (with Undo, which keeps it as you wrote it). Mounted
 * once, at the app's root.
 */
export function PaceGuard() {
  const cf = useCurrentFitness();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const today = useToday();
  const busy = useRef<string | null>(null);
  useEffect(() => {
    if (!cf || !plan || !overrides) return;
    const key = `${today}|${cf.speed}|${cf.gapNow}|${[...overrides.entries()].join(";")}`;
    if (busy.current === key) return;
    busy.current = key;
    void (async () => {
      const g = await loadGuard();
      const goal = plan.built?.dist === "marathon" && plan.built.target ? targetTime(plan.built.target, 42195) : null;
      const found: GuardEntry[] = [];
      for (let w = 0; w < 2; w++) {
        const fw = forecastWeek(plan, addDays(mondayOf(today), 7 * w), runs, overrides);
        for (const d of fw.days) {
          if (d.date < today || d.runs.length || !d.text) continue;
          if (g.keep.includes(`${d.date}|${d.text}`)) continue;
          const issue = checkPace(d.text, { speed: cf.speed, marathon: cf.speed - cf.gapNow, inSpecific: /specific/i.test(fw.week?.phase ?? ""), goalMarathonSec: goal });
          if (!issue) continue;
          await setOverride(d.date, issue.fixed);
          found.push({ date: d.date, zone: issue.zone, was: issue.was, now: issue.now, before: d.text, after: issue.fixed, at: new Date().toISOString() });
          console.warn(`[pace guard] ${d.date}: ${issue.zone} ${issue.was} is ${Math.round(issue.faster * 100)}% faster than the zone at fitness ${cf.speed}; set to ${issue.now}.`);
        }
      }
      if (found.length) {
        await kvSet(GUARD, { ...g, log: [...g.log, ...found].slice(-50) });
        await notifyChanged("fitness");
      }
    })().catch(() => (busy.current = null));
  }, [cf, plan, overrides, runs, today]);
  return null;
}

/** What the pace check changed, until you've seen it: OK, or Undo to keep the session as you wrote it. */
function PaceNotice() {
  const today = useToday();
  const fv = useDataVersion("fitness");
  const g = useShared(`paceguard:${fv}`, loadGuard).data;
  const open = (g?.log ?? []).filter((e) => !e.seen && e.date >= today);
  if (!g || !open.length) return null;
  const e = open[open.length - 1];
  const day = new Date(e.date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long" });
  const mark = async (undo: boolean) => {
    const cur = await loadGuard();
    if (undo) await setOverride(e.date, e.before);
    await kvSet(GUARD, {
      log: cur.log.map((x) => (x.date === e.date && x.at === e.at ? { ...x, seen: true } : x)),
      keep: undo ? [...cur.keep, `${e.date}|${e.before}`] : cur.keep,
    });
    await notifyChanged("fitness");
  };
  return (
    <section className="fx-notice" role="status">
      <span>
        {day}'s {e.zone} was {e.was}/km, more than 2% faster than your {e.zone} pace at your current fitness. Set to <b>{e.now}/km</b>
        {e.zone === "threshold" ? ": keep your heart rate under your threshold, pace is secondary." : "."}
      </span>
      <span className="fx-notice-acts">
        <button type="button" className="p-link" onClick={() => void mark(false)}>
          OK
        </button>
        <button type="button" className="p-link" onClick={() => void mark(true)}>
          Undo
        </button>
      </span>
    </section>
  );
}

// ---- Runs matched to their days -------------------------------------------------------------------------------

const MATCH = "auto.match.v1";
interface MatchEntry {
  ran: string;
  planned: string;
  type: string;
  /** The two days' texts before the swap (for Undo). */
  ranBefore: string;
  plannedBefore: string;
  at: string;
  seen?: boolean;
}
interface MatchStore {
  log: MatchEntry[];
  /** Swaps you undid: ran|planned|type. */
  keep: string[];
}
const loadMatch = () => kvGet<MatchStore>(MATCH, { log: [], keep: [] });
const SESSION_WORD: Record<string, string> = { threshold: "threshold", vo2: "VO2 max session", mp: "marathon-pace session", long: "long run" };
const weekday = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long" });

/**
 * When you run another day's session (from its name on the watch, its laps or its length), the two days swap so
 * the week matches what you did; you're told, with Undo. This week only. Mounted once, at the app's root.
 */
export function AutoMatch() {
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const today = useToday();
  const rv = useDataVersion("running");
  const monday = mondayOf(today);
  const details = useShared(`details-week:${rv}:${monday}`, () => loadDetails(addDays(monday, -1))).data;
  const busy = useRef<string | null>(null);
  useEffect(() => {
    if (!plan || !overrides || !details) return;
    const fw = forecastWeek(plan, monday, runs, overrides);
    const key = fw.days.map((d) => `${d.date}:${d.text}:${d.runs.map((r) => r.id).join(",")}`).join("|");
    if (busy.current === key) return;
    busy.current = key;
    void (async () => {
      const g = await loadMatch();
      const swaps = findSwaps(fw.days.map((d) => ({ date: d.date, text: d.text, kind: d.kind, runs: d.runs })), details, today).filter((x) => !g.keep.includes(`${x.ran}|${x.planned}|${x.type}`));
      if (!swaps.length) return;
      const log: MatchEntry[] = [];
      for (const x of swaps) {
        await Promise.all([setOverride(x.ran, x.ranText), setOverride(x.planned, x.plannedText)]);
        log.push({ ran: x.ran, planned: x.planned, type: x.type, ranBefore: x.plannedText, plannedBefore: x.ranText, at: new Date().toISOString() });
      }
      await kvSet(MATCH, { ...g, log: [...g.log, ...log].slice(-30) });
      await notifyChanged("fitness");
    })().catch(() => (busy.current = null));
  }, [plan, overrides, details, runs, today, monday]);
  return null;
}

/** What the matching swapped, until you've seen it: OK, or Undo to put the days back (and not swap them again). */
function MatchNotice() {
  const fv = useDataVersion("fitness");
  const g = useShared(`automatch:${fv}`, loadMatch).data;
  const open = (g?.log ?? []).filter((e) => !e.seen);
  if (!g || !open.length) return null;
  const e = open[open.length - 1];
  const mark = async (undo: boolean) => {
    const cur = await loadMatch();
    if (undo) await Promise.all([setOverride(e.ran, e.ranBefore), setOverride(e.planned, e.plannedBefore)]);
    await kvSet(MATCH, {
      log: cur.log.map((x) => (x.at === e.at && x.ran === e.ran ? { ...x, seen: true } : x)),
      keep: undo ? [...cur.keep, `${e.ran}|${e.planned}|${e.type}`] : cur.keep,
    });
    await notifyChanged("fitness");
  };
  return (
    <section className="fx-notice" role="status">
      <span>
        You ran {weekday(e.planned)}'s {SESSION_WORD[e.type] ?? "session"} on {weekday(e.ran)}, so the two days are swapped to match.
      </span>
      <span className="fx-notice-acts">
        <button type="button" className="p-link" onClick={() => void mark(false)}>
          OK
        </button>
        <button type="button" className="p-link" onClick={() => void mark(true)}>
          Undo
        </button>
      </span>
    </section>
  );
}

/** The notices after a change made by itself (fitness, a pace put back on its zone, days swapped), until you've seen them. */
export function FitnessNotice() {
  return (
    <>
      <MatchNotice />
      <PaceNotice />
      <FitnessChangeNotice />
    </>
  );
}

function FitnessChangeNotice() {
  const cf = useCurrentFitness();
  const n = cf?.state.notice;
  if (!cf || !n || n.seen) return null;
  return (
    <section className="fx-notice" role="status">
      <span>{n.text}</span>
      <button type="button" className="p-link" onClick={() => void saveFitnessState({ ...cf.state, notice: { ...n, seen: true } })}>
        OK
      </button>
    </section>
  );
}

/**
 * Plan › your fitness: the number every pace comes from, where it came from, the next check, and marathon fitness
 * (less the endurance gap). Set it by hand, say you're ill, or mark a race as not a fair test.
 */
export function FitnessSource() {
  const cf = useCurrentFitness();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const today = useToday();
  const weekKm = useWeekKm();
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState("");
  const [busy, setBusy] = useState(false);
  if (!cf || !plan) return null;
  const s = cf.state;
  const p = pacesFor(s.vdot);
  // Paces come from the stored fitness (what you confirmed); marathon pace from it less the endurance gap.
  const mFit = Math.round((s.vdot - cf.gapNow) * 10) / 10;
  const mp = pacesFor(mFit).mp;
  const races = cf.evidence.filter((e) => e.kind === "race");
  const ill = s.illUntil && s.illUntil >= today;
  const set = async (v: number) => {
    setBusy(true);
    try {
      await applyFitness({ plan, runs, today, from: s.vdot, next: setFitness(s, v, today, "manual", "Set by hand."), gap: cf.gapNow, overrides, weekKm });
      setEdit(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="fx" aria-label="Your fitness">
      <div className="fx-top">
        <div>
          <small>Fitness</small>
          <b className="num">{s.vdot.toFixed(1)}</b>
        </div>
        <div>
          <small>Marathon</small>
          <b className="num">{mFit.toFixed(1)}</b>
        </div>
        <button type="button" className="fx-th" onClick={() => window.dispatchEvent(new CustomEvent("cc:plan-view", { detail: "threshold" }))}>
          <small>Threshold ›</small>
          <b className="num">{fmtP(p.threshold)}</b>
        </button>
        <div>
          <small>MP</small>
          <b className="num">{fmtP(mp)}</b>
        </div>
      </div>
      <p className="fx-src">
        From {s.kind === "start" ? "the fitness your plan was built on" : s.kind === "manual" ? `your own setting on ${fmtDay(s.setOn)}` : s.sources.join(", ").replace(/^/, "your ")}
        {s.kind !== "start" && s.kind !== "manual" ? ` (${fmtDay(s.setOn)})` : ""}.
        {cf.nextRace ? ` Next check: ${cf.nextRace.name} on ${fmtDay(cf.nextRace.date!)}.` : ""}
      </p>
      <Note label="Marathon fitness and heart rate">
        Marathon fitness is {cf.gapNow.toFixed(1)} below
        {cf.gap ? `: the endurance gap measured at ${cf.gap.race} (${fmtDay(cf.gap.date)}), ${cf.gap.measured.toFixed(1)}${cf.gap.blocks ? `, less ${(cf.gap.blocks * 0.3).toFixed(1)} for ${cf.gap.blocks} block${cf.gap.blocks === 1 ? "" : "s"} with a 28 km+ long run` : ""}` : " (the usual endurance gap, until a marathon measures yours)"}. Marathon pace and long runs come from it; marathon-pace sessions move to your goal pace once it's within 1.5.
        {cf.lthr ? ` Threshold sessions: if your heart rate passes ${cf.lthr}, slow down; pace is secondary.` : ""}
      </Note>
      {ill && <p className="fx-src fx-warn">Marked ill until {fmtDay(s.illUntil!)}: fitness won't rise until then.</p>}
      {edit ? (
        <div className="fx-edit">
          <input type="number" inputMode="decimal" step={0.1} min={30} max={85} value={val} placeholder={s.vdot.toFixed(1)} onChange={(e) => setVal(e.target.value)} />
          <button type="button" className="p-pill" disabled={busy || !(+val >= 30 && +val <= 85)} onClick={() => void set(+val)}>
            {busy ? "Re-planning…" : "Set and re-plan"}
          </button>
          <button type="button" className="p-pill p-pill-quiet" onClick={() => setEdit(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="fx-actions">
          <button type="button" className="p-pill p-pill-quiet" onClick={() => (setVal(s.vdot.toFixed(1)), setEdit(true))}>
            Set by hand
          </button>
          <button type="button" className="p-pill p-pill-quiet" onClick={() => void saveFitnessState({ ...s, illUntil: ill ? undefined : addDays(today, 6) })}>
            {ill ? "I'm better" : "I'm ill"}
          </button>
        </div>
      )}
      {races.length > 0 && (
        <details className="fx-races">
          <summary>Races counted ({races.length})</summary>
          {races.map((r) => (
            <label key={r.runId} className="fx-race">
              <span>
                {r.label} · VDOT {r.vdot.toFixed(1)}
                {r.weight < 1 ? ` · weight ${Math.round(r.weight * 100)}%` : ""}
              </span>
              <span className="fx-flag">
                <input type="checkbox" checked={r.bound} onChange={(e) => void setRaceFlag(r.runId, e.target.checked ? "not a fair test" : null)} /> Hilly, hot, windy or not all-out
              </span>
            </label>
          ))}
        </details>
      )}
    </section>
  );
}

