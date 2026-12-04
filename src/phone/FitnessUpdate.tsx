import { useEffect, useMemo, useRef, useState } from "react";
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

/** The notice after a change made by itself, until you've seen it. */
export function FitnessNotice() {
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
  const mp = pacesFor(cf.marathon).mp;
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
          <small>Marathon fitness</small>
          <b className="num">{cf.marathon.toFixed(1)}</b>
        </div>
        <div>
          <small>Threshold</small>
          <b className="num">{fmtP(p.threshold)}</b>
        </div>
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
      <p className="fx-src muted">
        Marathon fitness is {cf.gapNow.toFixed(1)} below
        {cf.gap ? `: the endurance gap measured at ${cf.gap.race} (${fmtDay(cf.gap.date)}), ${cf.gap.measured.toFixed(1)}${cf.gap.blocks ? `, less ${(cf.gap.blocks * 0.3).toFixed(1)} for ${cf.gap.blocks} block${cf.gap.blocks === 1 ? "" : "s"} with a 28 km+ long run` : ""}` : " (the usual endurance gap, until a marathon measures yours)"}. Marathon pace and long runs come from it; marathon-pace sessions move to your goal pace once it's within 1.5.
        {cf.lthr ? ` Threshold sessions: if your heart rate passes ${cf.lthr}, slow down; pace is secondary.` : ""}
      </p>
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

