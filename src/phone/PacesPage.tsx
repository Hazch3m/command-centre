import { useMemo, useState } from "react";
import { useToday } from "../core/time";
import { setFitness } from "../modules/running/currentFitness";
import { mondayOf } from "../modules/running/plan";
import { zoneRows, type Driver } from "../modules/running/pacesView";
import { TargetPrefs } from "../modules/running/TargetPrefs";
import { applyFitness, useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { Note, usePhoneNav } from "./common";

const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/**
 * Settings › Paces: every pace in the plan, grouped by the one number that sets it, and that number to nudge up or
 * down with a preview before anything changes. Apply re-plans from it.
 */
export function PacesPage() {
  const cf = useCurrentFitness();
  const nav = usePhoneNav();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const today = useToday();
  const [draft, setDraft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const weekKm = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of runs) if (/run/i.test(r.sport)) m.set(mondayOf(r.date), (m.get(mondayOf(r.date)) ?? 0) + r.distance / 1000);
    return m;
  }, [runs]);
  if (!cf || !plan) return <div className="p-screen" />;
  const s = cf.state;
  const gap = cf.gapNow;
  const hr = plan.built?.hr ?? (cf.hrMax ? { max: cf.hrMax, lthr: cf.lthr } : null);
  const v = draft ?? s.vdot;
  const rows = zoneRows(v, gap, hr);
  const was = draft != null ? zoneRows(s.vdot, gap, hr) : null;
  const step = (d: number) => setDraft(Math.round(Math.min(85, Math.max(30, v + d)) * 10) / 10);
  const from =
    s.kind === "start"
      ? "the fitness your plan was built on"
      : s.kind === "manual"
        ? `set by you, ${fmtDay(s.setOn)}`
        : s.kind === "layoff"
          ? `Eased after a spell of fewer runs, ${fmtDay(s.setOn)}`
          : `From ${s.sources.join(", ").replace(/\.$/, "")}, ${fmtDay(s.setOn)}`;
  const apply = async () => {
    if (draft == null) return;
    setBusy(true);
    try {
      await applyFitness({ plan, runs, today, from: s.vdot, next: setFitness(s, draft, today, "manual", "Set by hand."), gap, overrides, weekKm });
      setDraft(null);
    } finally {
      setBusy(false);
    }
  };
  const group = (by: Driver) => (
    <ul className="pz-rows">
      {rows
        .filter((r) => r.by === by)
        .map((r) => {
          const old = was?.find((x) => x.key === r.key);
          return (
            <li key={r.key} className={r.key === "threshold" ? "key" : ""}>
              <span>{r.name}</span>
              <b className="num">
                {r.pace}
                {old && old.pace !== r.pace ? <s>{old.pace}</s> : null}
              </b>
              <small className="num">{r.hr}</small>
            </li>
          );
        })}
    </ul>
  );
  return (
    <div className="p-screen pz">
      <section className={"pz-card" + (draft != null ? " editing" : "")} aria-label="Set by your fitness">
        <header className="pz-head">
          <div>
            <small>Your fitness</small>
            <span>{draft != null ? "Not saved yet" : from}</span>
          </div>
          <div className="pz-step" role="group" aria-label="Change your fitness">
            <button type="button" aria-label="Lower fitness by 0.5" onClick={() => step(-0.5)}>
              −
            </button>
            <b className="num">{v.toFixed(1)}</b>
            <button type="button" aria-label="Raise fitness by 0.5" onClick={() => step(0.5)}>
              +
            </button>
          </div>
        </header>
        {group("fitness")}
        <header className="pz-head pz-sub">
          <div>
            <small>Marathon fitness {(v - gap).toFixed(1)}</small>
            <span>
              Fitness less the endurance gap ({gap.toFixed(1)}
              {cf.gap ? `, from ${cf.gap.race}` : ", the usual one"})
            </span>
          </div>
        </header>
        {group("marathon")}
        {draft != null && (
          <div className="pz-apply">
            <button type="button" className="p-pill" disabled={busy || draft === s.vdot} onClick={() => void apply()}>
              {busy ? "Re-planning…" : `Use ${draft.toFixed(1)} and re-plan`}
            </button>
            <button type="button" className="p-pill p-pill-quiet" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        )}
      </section>
      <Note label="What changes them by themselves">
        A race moves your fitness the day it's synced (the best recent race counts most); a hard session that shows more than the plan assumed offers a rise; a break of a few weeks eases it down. Changing it here re-plans from next Monday and re-paces what's left of this week. The endurance gap comes from your last marathon against your fitness then.
      </Note>

      <section className="pz-card" aria-label="Heart rate">
        <header className="pz-head">
          <div>
            <small>Heart rate</small>
            <span>
              {hr?.max ? `Max ${hr.max}` : "No max heart rate yet"}
              {hr?.lthr ? ` · threshold ${hr.lthr}` : ""}
            </span>
          </div>
          <button type="button" className="pz-link" onClick={() => nav.push("load")}>
            Zones ›
          </button>
        </header>
        {cf.lthr && hr?.lthr && cf.lthr !== hr.lthr ? <p className="pz-warn">Your zone settings say threshold {cf.lthr}; the plan was built with {hr.lthr}. Rebuild the plan to use {cf.lthr}.</p> : null}
      </section>

      <section className="pz-card" aria-label="How targets show">
        <header className="pz-head">
          <div>
            <small>How targets show</small>
          </div>
        </header>
        <div className="pz-prefs">
          <TargetPrefs compact />
        </div>
      </section>
    </div>
  );
}
