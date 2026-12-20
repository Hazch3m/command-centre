import { Note } from "../../phone/common";
import { useState } from "react";
import { analysePacing, equivalents, fmtP, fmtT } from "./outlook";
import { gapShare } from "./currentNow";
import type { RaceRow } from "./stats";
import type { Run, RunDetail } from "./strava";
import { useCurrentFitness } from "./useCurrentFitness";
import { predictTime } from "./vo2";

/** A race: how it was paced, what to do next time, and what it's worth at other distances. */
export function RacePacing({ run, race, detail }: { run: Run; race: RaceRow; detail: RunDetail | undefined }) {
  const cf = useCurrentFitness();
  const [eq, setEq] = useState(false);
  const meters = race.km * 1000;
  const gap = cf?.gapNow ?? 2.4;
  // Next time's goal: what your fitness now says for the distance, or this time if that's slower.
  const pred = cf ? predictTime(meters, cf.speed - gap * gapShare(meters)) : null;
  // (No more than 1% quicker than this race: even pacing plus a little fitness, not a leap.)
  const goal = pred ? Math.max(Math.min(pred, race.time), Math.round(race.time * 0.99)) : race.time;
  const p = analysePacing(run, detail, race.km, goal);
  const eqs = equivalents(meters, race.time, gap);
  if (!p) return null;
  const maxDev = Math.max(6, ...p.splits.map((s) => Math.abs(s.dev)));
  const W = 320;
  const H = 110;
  const mid = H / 2;
  const bw = W / p.splits.length;
  return (
    <section className="rp">
      <div className="rp-head">
        <h3>Pacing</h3>
        <span className={`rp-shape s-${p.shape.startsWith("fast start, faded") || p.shape === "positive" ? "watch" : "good"}`}>{p.shape[0].toUpperCase() + p.shape.slice(1)}</span>
      </div>
      <svg className="rp-chart" viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`Each km against your average pace of ${fmtP(p.avgPace)}/km`}>
        <line className="rp-avg" x1="0" x2={W} y1={mid} y2={mid} />
        <text className="rp-avg-l" x={W - 2} y={mid - 4} textAnchor="end">
          {fmtP(p.avgPace)} avg
        </text>
        {p.splits.map((s, i) => {
          const h = (Math.abs(s.dev) / maxDev) * (mid - 12);
          const x = i * bw + bw * 0.2;
          const fast = s.dev < 0;
          return (
            <g key={s.n}>
              <rect className={fast ? "rp-fast" : "rp-slow"} x={x} width={bw * 0.6} y={fast ? mid - h : mid} height={Math.max(1.5, h)} rx="3" />
              <text className="rp-v" x={x + bw * 0.3} y={fast ? mid - h - 4 : mid + h + 11} textAnchor="middle">
                {fmtP(s.pace)}
              </text>
              <text className="rp-x" x={x + bw * 0.3} y={H + 14} textAnchor="middle">
                {s.hr ? `km ${s.n} · ${s.hr}` : `km ${s.n}`}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="rp-key">Bars: each km against your average; up is quicker. Under each: heart rate.</p>
      <ul className="rp-notes">
        {p.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <h4 className="rp-sub">Next time</h4>
      <ul className="rp-adv">
        {p.advice.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      {p.next && (
        <div className="rp-next">
          <span>
            Splits for {fmtT(p.next.goal)}
            {pred && pred < race.time ? " (your fitness now)" : ""}:
          </span>
          <ol>
            {p.next.splits.map((s) => (
              <li key={s.n}>
                <small>{s.n}</small>
                <b>{fmtP(s.pace)}</b>
              </li>
            ))}
          </ol>
        </div>
      )}
      <button type="button" className="rp-eq-btn" aria-expanded={eq} onClick={() => setEq(!eq)}>
        {eq ? "Hide" : "Show"} what this is worth at other distances
      </button>
      {eq && (
        <>
          <table className="hs-table rp-eq">
            <thead>
              <tr>
                <th />
                <th>Tables</th>
                <th>You, today</th>
              </tr>
            </thead>
            <tbody>
              {eqs.map((e) => (
                <tr key={e.name} className={Math.abs(e.m - meters) / meters < 0.03 ? "on" : ""}>
                  <th>{e.name}</th>
                  <td>{fmtT(e.pure)}</td>
                  <td>{fmtT(e.yours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Note>Tables: Daniels' equivalents, as if your endurance matched your speed. You, today: with your endurance gap ({gap.toFixed(1)}), which costs you more the longer the race.</Note>
        </>
      )}
    </section>
  );
}
