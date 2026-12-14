import { useMemo, useState } from "react";
import { useToday } from "../core/time";
import { notifyChanged } from "../core/events";
import type { Plan } from "../modules/running/plan";
import { msDefaults, type MsSettings } from "../modules/running/msMethod";
import { msStartChoices, previewMs, switchToMs, updateMs, type FitnessNow } from "../modules/running/msSwitch";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useRunningData } from "../modules/running/useRunning";
import { useHistory } from "./PlanHistory";
import { versionLabel } from "../modules/running/planHistory";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;

const VO2: { id: MsSettings["vo2"]; label: string }[] = [
  { id: "weekly", label: "Every week" },
  { id: "2w", label: "Every 2 weeks" },
  { id: "sharpen", label: "Sharpening only" },
];

/** Plan › Plan: which method the plan follows, switching to the MS method, and its VO2 max setting. */
export function MethodCard({ plan }: { plan: Plan }) {
  const today = useToday();
  const cf = useCurrentFitness();
  const { runs = [] } = useRunningData();
  const h = useHistory();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const choices = useMemo(() => msStartChoices(today), [today]);
  const [start, setStart] = useState(choices.pick);
  const fit: FitnessNow | null = cf ? { speed: cf.speed, gap: cf.gapNow, lthr: cf.lthr, hrMax: cf.hrMax } : null;
  const isMs = plan.built?.method === "ms";
  const cur = h?.versions[h.versions.length - 1];
  const preview = useMemo(() => {
    if (!open || !fit || isMs || !plan.built) return null;
    try {
      return previewMs(plan, start, fit, runs, today).weeks.filter((w) => w.start >= start).slice(0, 4);
    } catch {
      return null;
    }
  }, [open, fit?.speed, fit?.gap, start, plan, runs, today, isMs]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!plan.built || plan.built.goal === "start" || plan.built.goal === "beyond5k") return null;
  const run = (f: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    f()
      .then(() => Promise.all([notifyChanged("running"), notifyChanged("history")]))
      .catch((e) => setErr(String((e as Error)?.message ?? e)))
      .finally(() => setBusy(false));
  };

  if (isMs) {
    const ms = plan.built.ms ?? msDefaults(plan.built.start);
    const vo2Now = ms.vo2Until && ms.vo2Until < today ? "sharpen" : ms.vo2;
    return (
      <section className="vz mc">
        <div className="vz-row">
          <h2 className="vz-h">Method</h2>
          {cur && <span className="vz-chip">{versionLabel(cur)}</span>}
        </div>
        <p className="mc-lede">Volume and marathon-specific: daily runs at steady easy, a marathon-pace run and a long run with marathon-pace blocks every week.</p>
        <div className="mc-set">
          <span>VO2 max</span>
          <div className="mc-seg" role="radiogroup" aria-label="VO2 max sessions">
            {VO2.map((o) => (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={vo2Now === o.id}
                className={vo2Now === o.id ? "on" : ""}
                disabled={busy || !fit}
                onClick={() => fit && run(() => updateMs({ vo2: o.id, vo2Until: null }, fit, runs, today))}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <p className="mc-note">{ms.vo2Until && ms.vo2Until >= today ? `Every 2 weeks until ${dm(ms.vo2Until)}, then sharpening only. ` : ""}A change re-plans from next Monday; past weeks stay as they were.</p>
        {err && <p className="mc-err">{err}</p>}
      </section>
    );
  }

  return (
    <section className="vz mc">
      <div className="vz-row">
        <h2 className="vz-h">Method</h2>
        {cur && <span className="vz-chip">{versionLabel(cur)}</span>}
      </div>
      {!open ? (
        <>
          <p className="mc-lede">Standard: periodised blocks with VO2 max and threshold sessions most weeks. The MS method is volume + marathon-specific: more daily running and two marathon-pace sessions a week.</p>
          <button type="button" className="mc-go" onClick={() => setOpen(true)}>
            Switch to the MS method
          </button>
        </>
      ) : (
        <>
          <p className="mc-lede">
            More volume in daily runs at steady easy (HR 140–150), a marathon-pace run and a long run with marathon-pace blocks every week, threshold every 7–10 days and VO2 max every 2 weeks through the winter, then sharpening only. Saturday off, long run on Sunday.
          </p>
          <label className="mc-set">
            <span>Start on</span>
            <select value={start} onChange={(e) => setStart(e.target.value)} disabled={busy}>
              {choices.options.map((m) => (
                <option key={m} value={m}>
                  Monday {dm(m)}
                </option>
              ))}
            </select>
          </label>
          {preview && (
            <ol className="mc-prev">
              {preview.map((w) => (
                <li key={w.start}>
                  <b>{dm(w.start)}</b>
                  <span>{w.kmMin} km</span>
                  <small>{[w.sessions.thu, w.sessions.sun].filter(Boolean).map((t) => t!.replace(/ \(HR guide [^)]*\)/, "")).join(" · ")}</small>
                </li>
              ))}
            </ol>
          )}
          <p className="mc-note">
            Weeks before {dm(start)} stay as they are, and your history keeps every past week as it was planned. The current plan becomes {cur ? `v${cur.n}` : "v1"} and is kept; the new one starts as v{(cur?.n ?? 1) + 1}. Day edits from {dm(start)} on are cleared.
          </p>
          {err && <p className="mc-err">{err}</p>}
          <div className="mc-acts">
            <button type="button" className="mc-go" disabled={busy || !fit} onClick={() => fit && run(() => switchToMs(start, fit, runs, today).then(() => setOpen(false)))}>
              {busy ? "Switching…" : `Switch from ${dm(start)}`}
            </button>
            <button type="button" className="mc-cancel" disabled={busy} onClick={() => setOpen(false)}>
              Not now
            </button>
          </div>
        </>
      )}
    </section>
  );
}
