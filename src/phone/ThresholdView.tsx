import { useMemo } from "react";
import { addDays, parseKey, useToday } from "../core/time";
import { forecastWeek, type ForecastDay } from "../modules/running/forecast";
import { fmtPace, paceRange, verdictLabel, type PaceCheck } from "../modules/running/pace";
import { usePaceChecks } from "../modules/running/PaceOnPoint";
import { mondayOf, type Plan } from "../modules/running/plan";
import { openRun } from "../modules/running/RunView";
import type { Run } from "../modules/running/strava";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useOverrides } from "../modules/running/useRunning";
import { shapeOf } from "./PlanWeeks";
import { useScrub } from "./ProgressViz";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dm = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;

/** A threshold session: "Threshold: …", "Threshold tempo: …", "Threshold check: …" or "23 min T at …". */
export const isThreshold = (text: string) => /Threshold(?: check| tempo)?:|\d+\s*min\s+T\b|\bT at \d/i.test(text);

const tone = (c: PaceCheck) => (c.verdict === "on-point" ? "good" : /fast/.test(c.verdict) ? "fast" : "slow");
const rng = (r: [number, number]) => (r[0] === r[1] ? fmtPace(r[0]) : `${fmtPace(r[0])}–${fmtPace(r[1])}`);

interface Item {
  date: string;
  day: ForecastDay;
  target: [number, number] | null;
  check: PaceCheck | null;
  runId: string | null;
}

/**
 * Plan › Threshold: your threshold pace now, then every threshold session, done and to come: the target it set and
 * the pace your work came out at, on one chart and as a list you can open.
 */
export function ThresholdView({ plan, runs, onDay }: { plan: Plan; runs: Run[]; onDay: (date: string) => void }) {
  const today = useToday();
  const overrides = useOverrides();
  const cf = useCurrentFitness();
  const checks = usePaceChecks(plan, runs, 20);
  const zone = plan.paces.find((z) => /^Threshold/i.test(z.zone));
  const now = paceRange(zone?.now ?? null);
  const hr = zone?.hr && zone.hr !== "null" ? zone.hr : null;
  const lthr = cf?.lthr ?? null;

  const { done, next } = useMemo(() => {
    const done: Item[] = (checks?.rows ?? [])
      .filter((r) => isThreshold(r.day.text) && !r.check.autoZone)
      .map((r) => ({ date: r.check.date, day: r.day, target: r.check.unit ? paceRange(r.day.pace) : r.check.target, check: r.check, runId: r.check.runId }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const next: Item[] = [];
    const m0 = mondayOf(today);
    for (let k = 0; k < 10 && next.length < 4; k++) {
      const fw = forecastWeek(plan, addDays(m0, 7 * k), runs, overrides);
      for (const d of fw.days) if (d.date >= today && !d.runs.length && isThreshold(d.text)) next.push({ date: d.date, day: d, target: paceRange(d.pace), check: null, runId: null });
    }
    return { done, next: next.slice(0, 4) };
  }, [checks, plan, runs, overrides, today]);

  const recent = done.slice(-6);
  const counts = { good: 0, fast: 0, slow: 0 } as Record<string, number>;
  for (const x of recent) if (x.check) counts[tone(x.check)]++;

  return (
    <div className="th">
      <section className="th-now" aria-label="Your threshold pace">
        <small>Threshold pace</small>
        <b className="num">{now ? rng(now) : "—"}</b>
        <span>/km</span>
        <dl>
          {hr && (
            <div>
              <dt>Heart rate</dt>
              <dd className="num">{hr}</dd>
            </div>
          )}
          {lthr && (
            <div>
              <dt>Cap</dt>
              <dd className="num">{lthr}</dd>
            </div>
          )}
          {cf && (
            <div>
              <dt>Fitness</dt>
              <dd className="num">{cf.state.vdot.toFixed(1)}</dd>
            </div>
          )}
        </dl>
      </section>

      {recent.length > 0 && (
        <p className="th-sum">
          Last {recent.length}: <b className="th-good">{counts.good} on pace</b>
          {counts.fast ? <b className="th-fast"> · {counts.fast} fast</b> : null}
          {counts.slow ? <b className="th-slow"> · {counts.slow} slow</b> : null}
        </p>
      )}

      {done.length + next.length > 0 ? <ThresholdChart done={done} next={next} now={now} today={today} /> : <p className="th-empty">No threshold sessions in the plan yet.</p>}

      {next.length > 0 && (
        <section className="th-list" aria-label="Coming up">
          <h3>Coming up</h3>
          <ul>
            {next.map((x) => (
              <li key={x.date}>
                <button type="button" onClick={() => onDay(x.date)}>
                  <span className="th-d">
                    <small>{DOW[parseKey(x.date).getDay()]}</small>
                    <b className="num">{parseKey(x.date).getDate()}</b>
                    <small>{MON[parseKey(x.date).getMonth()]}</small>
                  </span>
                  <span className="th-w">
                    <b>{shapeOf(x.day.text) || "Threshold"}</b>
                    <small>{x.day.km} km</small>
                  </span>
                  <span className="th-p num">{x.target ? rng(x.target) : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {done.length > 0 && (
        <section className="th-list" aria-label="Done">
          <h3>Done</h3>
          <ul>
            {[...done].reverse().map((x) => (
              <li key={x.date + x.runId}>
                <button type="button" onClick={() => x.runId && openRun(x.runId)}>
                  <span className="th-d">
                    <small>{DOW[parseKey(x.date).getDay()]}</small>
                    <b className="num">{parseKey(x.date).getDate()}</b>
                    <small>{MON[parseKey(x.date).getMonth()]}</small>
                  </span>
                  <span className="th-w">
                    <b>{shapeOf(x.day.text) || "Threshold"}</b>
                    <small className="num">
                      Target {x.target ? rng(x.target) : "—"}
                      {x.check?.hr ? ` · HR ${Math.round(x.check.hr)}` : ""}
                    </small>
                  </span>
                  {x.check && (
                    <span className={`th-r th-${tone(x.check)}`}>
                      <b className="num">{x.check.unit ? `${Math.round(-x.check.actual)}` : fmtPace(x.check.actual)}</b>
                      <small>{verdictLabel(x.check)}</small>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ThresholdChart({ done, next, now, today }: { done: Item[]; next: Item[]; now: [number, number] | null; today: string }) {
  const all = [...done, ...next].filter((x) => x.target || (x.check && !x.check.unit));
  const W = 340;
  const H = 180;
  const L = 34;
  const R = 8;
  const TOP = 10;
  const BASE = H - 20;
  const from = all.length ? (all[0].date < addDays(today, -84) ? all[0].date : addDays(today, -84)) : addDays(today, -84);
  const toRaw = all.length ? all[all.length - 1].date : today;
  const to = toRaw > addDays(today, 7) ? toRaw : addDays(today, 7);
  const span = Math.max(1, (Date.parse(to) - Date.parse(from)) / 86400000);
  const x = (d: string) => L + ((Date.parse(d) - Date.parse(from)) / 86400000 / span) * (W - L - R);
  const vals: number[] = [];
  for (const it of all) {
    if (it.target) vals.push(it.target[0], it.target[1]);
    if (it.check && !it.check.unit) vals.push(it.check.actual);
  }
  if (now) vals.push(now[0], now[1]);
  const lo = Math.floor((Math.min(...vals) - 3) / 5) * 5;
  const hi = Math.ceil((Math.max(...vals) + 3) / 5) * 5;
  // Faster is higher up.
  const y = (p: number) => TOP + ((p - lo) / Math.max(1, hi - lo)) * (BASE - TOP);
  const xs = all.map((it) => x(it.date));
  const scrub = useScrub(xs);
  const sel = scrub.i != null ? all[scrub.i] : done[done.length - 1] ?? next[0];
  const step = hi - lo > 40 ? 10 : 5;
  const ticks: number[] = [];
  for (let t = lo; t <= hi; t += step) ticks.push(t);
  const months: string[] = [];
  for (let d = parseKey(from); ; ) {
    d = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
    if (k > to) break;
    months.push(k);
  }
  return (
    <section className="th-chart" aria-label="Threshold sessions: target and what you ran">
      {sel && (
        <div className="th-read">
          <span>
            <b>{dm(sel.date)}</b> {shapeOf(sel.day.text) || "Threshold"}
          </span>
          <span className="num">
            {sel.target ? `Target ${rng(sel.target)}` : ""}
            {sel.check ? (
              <>
                {" · "}
                <b className={`th-${tone(sel.check)}`}>{sel.check.unit ? `HR ${Math.round(-sel.check.actual)}` : `ran ${fmtPace(sel.check.actual)}`}</b>
              </>
            ) : sel.date >= today ? " · to come" : ""}
          </span>
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Each threshold session's target pace, and the pace you ran" {...scrub.props}>
        {now && <rect className="th-zone" x={L} width={W - L - R} y={y(now[0])} height={Math.max(1.5, y(now[1]) - y(now[0]))} />}
        {ticks.map((t) => (
          <g key={t}>
            <line className="hp-grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} />
            <text className="hp-yl" x={L - 4} y={y(t) + 3} textAnchor="end">
              {fmtPace(t)}
            </text>
          </g>
        ))}
        <line className="th-today" x1={x(today)} x2={x(today)} y1={TOP} y2={BASE} />
        {all.map((it, i) =>
          it.target ? <rect key={"t" + i} className={"th-band" + (it.check ? "" : " next")} x={xs[i] - 3.5} width="7" y={y(it.target[0])} height={Math.max(2, y(it.target[1]) - y(it.target[0]))} rx="2" /> : null,
        )}
        {all.map((it, i) => (it.check && !it.check.unit ? <circle key={"c" + i} className={`th-dot th-${tone(it.check)}`} cx={xs[i]} cy={y(it.check.actual)} r="4.5" /> : null))}
        {sel && <line className="th-sel" x1={x(sel.date)} x2={x(sel.date)} y1={TOP} y2={BASE} />}
        {months.map((m) => (
          <text key={m} className="hp-xl" x={x(m)} y={H - 4}>
            {MON[parseKey(m).getMonth()]}
          </text>
        ))}
      </svg>
      <p className="hp-key">
        <span className="th-k-band" /> Target <span className="th-k-dot" /> You ran <span className="th-k-zone" /> Threshold now
      </p>
    </section>
  );
}
