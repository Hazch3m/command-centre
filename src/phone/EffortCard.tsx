import { Note } from "./common";
import { useMemo } from "react";
import { parseKey } from "../core/time";
import { callWeek, effortWeeks, usualRange } from "../modules/running/effort";
import type { Run } from "../modules/running/strava";
import type { Vo2Config } from "../modules/running/vo2";
import { useChartWidth } from "./useChartWidth";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Progress → relative effort, week by week (12 weeks): each week's total as a bar, the usual range from the
 * three weeks before it as a band, and this week against its range.
 */
export function EffortCard({ runs, cfg, today }: { runs: Run[]; cfg: Vo2Config; today: string }) {
  const [ref, W] = useChartWidth();
  const weeks = useMemo(() => effortWeeks(runs, cfg, today, 12), [runs, cfg, today]);
  if (!weeks.some((w) => w.runs)) return null;
  const ranges = weeks.map((_, i) => usualRange(weeks, i));
  const now = weeks[weeks.length - 1];
  const range = ranges[ranges.length - 1];
  const call = callWeek(now.effort, range);
  const H = 120;
  const max = Math.max(1, ...weeks.map((w) => w.effort), ...ranges.map((r) => r?.hi ?? 0)) * 1.08;
  const bw = (W - 8) / weeks.length;
  const y = (v: number) => H - (v / max) * (H - 8);
  return (
    <section className="pg-card ef-card">
      <div className="pg-goal-head">
        <h2>Relative effort</h2>
        <span className="muted">from heart rate and time</span>
      </div>
      <p className="pg-verdict">
        This week <b className="num">{now.effort}</b>
        {range ? (
          <span className={`ef-call ef-${call}`}>
            {call === "within" ? " · within your usual" : call === "above" ? " · above your usual" : " · below your usual"} {range.lo}–{range.hi}
          </span>
        ) : null}
      </p>
      <svg ref={ref} className="pg-chart" viewBox={`0 0 ${W} ${H + 16}`} role="img" aria-label="Relative effort per week with your usual range">
        {weeks.map((w, i) => {
          const r = ranges[i];
          const x = 4 + i * bw;
          const c = callWeek(w.effort, r);
          const cur = i === weeks.length - 1;
          return (
            <g key={w.monday}>
              {r && <rect x={x + 1} width={bw - 2} y={y(r.hi)} height={Math.max(2, y(r.lo) - y(r.hi))} rx={3} className="ef-band" />}
              <rect x={x + bw * 0.22} width={bw * 0.56} y={y(w.effort)} height={Math.max(0, H - y(w.effort))} rx={3} className={`ef-bar ef-${c ?? "none"}${cur ? " ef-now" : ""}`} />
              {(i % 3 === 2 || cur) && (
                <text x={x + bw / 2} y={H + 13} textAnchor="middle" className="pg-axis">
                  {cur ? "Now" : `${parseKey(w.monday).getDate()} ${MON[parseKey(w.monday).getMonth()]}`}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <Note>
        About one point per easy minute; a hard hour is 100 or more. The band is your usual range, from the three weeks before. Above it is a big week (fine, now and then); below it, a recovery week.
      </Note>
    </section>
  );
}
