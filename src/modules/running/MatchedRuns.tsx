import { useMemo } from "react";
import { parseKey } from "../../core/time";
import { matchedRuns } from "./matched";
import { openRun } from "./RunView";
import { duration, pace } from "./stats";
import type { Run } from "./strava";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]} ${String(parseKey(d).getFullYear()).slice(2)}`;

/** Run view → matched runs: every run on this route, pace over time, this one marked; tap one to open it. */
export function MatchedRuns({ run, runs }: { run: Run; runs: Run[] }) {
  const m = useMemo(() => matchedRuns(run, runs), [run, runs]);
  if (!m) return null;
  const W = 320;
  const H = 70;
  const ps = m.runs.map((r) => r.moving_time / (r.distance / 1000));
  const lo = Math.min(...ps);
  const hi = Math.max(...ps);
  const t0 = parseKey(m.runs[0].date).getTime();
  const t1 = parseKey(m.runs[m.runs.length - 1].date).getTime();
  const x = (d: string) => 10 + ((parseKey(d).getTime() - t0) / Math.max(1, t1 - t0)) * (W - 20);
  // Faster is up.
  const y = (p: number) => 8 + ((p - lo) / Math.max(1, hi - lo)) * (H - 16);
  const recent = [...m.runs].reverse().slice(0, 6);
  return (
    <section className="mr">
      <div className="mr-head">
        <h3>This route</h3>
        <span className="muted small">
          {m.runs.length} runs · {m.rank === 1 ? "this is your fastest" : `this one ${m.rank}${m.rank === 2 ? "nd" : m.rank === 3 ? "rd" : "th"} fastest`}
        </span>
      </div>
      <svg className="mr-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Pace on this route over time; higher is faster">
        <path d={m.runs.map((r, i) => `${i ? "L" : "M"}${x(r.date).toFixed(1)} ${y(ps[i]).toFixed(1)}`).join("")} className="mr-line" />
        {m.runs.map((r, i) => (
          <circle key={r.id} cx={x(r.date)} cy={y(ps[i])} r={r.id === run.id ? 5 : 3} className={r.id === run.id ? "mr-me" : r.id === m.best.id ? "mr-best" : "mr-dot"} />
        ))}
      </svg>
      <div className="mr-list">
        {recent.map((r) => (
          <button key={r.id} type="button" className={"mr-row" + (r.id === run.id ? " on" : "")} onClick={() => r.id !== run.id && openRun(r.id)}>
            <span>{fmt(r.date)}</span>
            <b className="num">{pace(r.distance, r.moving_time)}/km</b>
            <span className="num">{duration(r.moving_time)}</span>
            <span className="num muted">{r.avg_hr ? `${Math.round(r.avg_hr)} bpm` : ""}</span>
            {r.id === m.best.id && <i className="mr-tag">Best</i>}
          </button>
        ))}
      </div>
    </section>
  );
}
