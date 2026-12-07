import { useState } from "react";
import { addDays } from "../core/time";
import { mondayOf } from "../modules/running/plan";
import type { ForecastDay } from "../modules/running/forecast";
import { repaceToFitness } from "../modules/running/replan";
import { setOverride } from "../modules/running/strava";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useRunningData } from "../modules/running/useRunning";

/**
 * A day you edited (or moved) keeps the paces it had then; the rest of the plan follows your fitness. When the
 * two have drifted apart, this says so and puts the day back on your fitness's paces with one tap.
 */
export function RepaceDay({ d, today }: { d: ForecastDay; today: string }) {
  const cf = useCurrentFitness();
  const { plan } = useRunningData();
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (done) return <div className="rp-day rp-done">Paces updated to {done}/km.</div>;
  if (!cf || !d.edited || d.runs.length || d.date < today || !plan) return null;
  // This week runs on your fitness now; later weeks on the plan's curve from it.
  const sunday = addDays(mondayOf(today), 6);
  const wk = plan.weeks.find((w) => w.start <= d.date && d.date <= addDays(w.start, 6));
  const to = d.date <= sunday ? cf.state.vdot : (wk?.vdot ?? cf.state.vdot);
  const r = repaceToFitness(d.text, to);
  if (!r) return null;
  const faster = r.after < r.before;
  return (
    <div className="rp-day">
      <p>
        You edited this day, so it kept the paces it had then: <b className="num">{r.before}</b>. Your fitness ({to.toFixed(1)}) puts its {r.zone} reps at{" "}
        <b className="num">{r.after}</b>, {faster ? "faster" : "slower"}.
      </p>
      <button
        type="button"
        className="btn small btn-primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await setOverride(d.date, r.text);
            setDone(r.after);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Updating…" : `Use ${r.after}`}
      </button>
    </div>
  );
}
