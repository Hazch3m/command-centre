import { useMemo, useState, type ReactNode } from "react";
import { useDataVersion } from "../core/events";
import { parseKey, useToday } from "../core/time";
import { useShared } from "../core/useShared";
import { loadHealth } from "../modules/health/data";
import { usePaceChecks } from "../modules/running/PaceOnPoint";
import type { Plan } from "../modules/running/plan";
import { fatigueFlags } from "../modules/running/replanChecks";
import { reviewPlan } from "../modules/running/review";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { ReplanCard } from "./ReplanCard";
import { Section } from "./common";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Plan › Week, first: how the last three weeks went (km against plan, week by week; key sessions; session
 * paces against their targets), a verdict, and what to change: build faster, quicker or easier paces, ease
 * off, re-plan. Each suggestion previews its change and waits for you.
 */
export function PlanReview({ plan, children }: { plan: Plan; children?: ReactNode }) {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const overrides = useOverrides();
  const pace = usePaceChecks(plan, runs, 4);
  const hv = useDataVersion("health");
  const health = useShared(`health40:${hv}:${today}`, () => loadHealth(40)).data;
  const [more, setMore] = useState(false);
  const review = useMemo(() => {
    if (!plan.weeks.length) return null;
    const flags = fatigueFlags({ plan, today, runs, health: health ?? [] });
    return reviewPlan(plan, runs, today, overrides, pace?.rows.map((r) => r.check) ?? [], flags.length);
  }, [plan, runs, today, overrides, pace, health]);
  if (!review || !review.weeks.some((w) => w.planned))
    return children ? (
      <Section title="Plan check">
        <div className="p-coach">{children}</div>
      </Section>
    ) : null;
  const max = Math.max(1, ...review.weeks.map((w) => Math.max(w.planned ?? 0, w.done)));
  return (
    <section className={`pr pr-${review.verdict.tone}`} aria-label="How the last weeks went">
      <div className="pr-head">
        <small>Last 3 weeks</small>
        <h2>{review.verdict.title}</h2>
        <p>{review.verdict.text}</p>
      </div>
      <ReplanCard review={review} />
      <button type="button" className="p-link pr-more" aria-expanded={more} onClick={() => setMore((x) => !x)}>
        {more ? "Hide the weeks" : "Show the weeks"}
      </button>
      {more && (
      <div className="pr-weeks" aria-hidden="true">
        {review.weeks.map((w) => {
          const r = w.planned ? w.done / w.planned : null;
          const tone = w.current ? "now" : r == null ? "none" : r >= 0.95 ? "good" : r >= 0.8 ? "ok" : "warn";
          const d = parseKey(w.monday);
          return (
            <div key={w.monday} className={`pr-week pr-${tone}`}>
              <span className="pr-n num">{Math.round(w.done)}</span>
              <span className="pr-col">
                {w.planned ? <span className="pr-plan" style={{ height: `${(w.planned / max) * 100}%` }} /> : null}
                <span className="pr-done" style={{ height: `${(w.done / max) * 100}%` }} />
              </span>
              <span className="pr-d">{w.current ? "This wk" : `${d.getDate()} ${MON[d.getMonth()]}`}</span>
              <span className="pr-p num">{w.planned ? `of ${Math.round(w.planned)}` : "no plan"}</span>
            </div>
          );
        })}
      </div>
      )}
      {more && children && <div className="p-coach pr-coach">{children}</div>}
    </section>
  );
}
