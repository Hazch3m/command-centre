import { useMemo, useState } from "react";
import { useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { addDays, parseKey, useToday } from "../core/time";
import { loadHealth } from "../modules/health/data";
import { useFitness } from "../modules/running/fitness";
import { bestDistance, fitnessLine, fmtT, predictionLine, responseWindows, yearOutlook, type FitnessPoint } from "../modules/running/outlook";
import { mondayOf } from "../modules/running/plan";
import { raceHistory } from "../modules/running/stats";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useRunningData } from "../modules/running/useRunning";
import { useScrub } from "./ProgressViz";
import { vdot } from "../modules/running/vo2";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const DIST = [
  { name: "5k", m: 5000, km: 5, garmin: "pred_5k" as const },
  { name: "10k", m: 10000, km: 10, garmin: "pred_10k" as const },
  { name: "Half", m: 21097.5, km: 21.0975, garmin: "pred_half" as const },
  { name: "Marathon", m: 42195, km: 42.195, garmin: "pred_marathon" as const },
];

/** Progress › Outlook: predictions over time, your best distance, how you respond to training, and a year ahead. */
export function OutlookPage() {
  const today = useToday();
  const { plan, runs } = useRunningData();
  const f = useFitness(plan);
  const cf = useCurrentFitness();
  const hv = useDataVersion("health");
  const health = useShared(`outlook-health:${hv}`, () => loadHealth(400).catch(() => [])).data;
  const data = useMemo(() => {
    if (!plan || !runs || !f) return null;
    const races = raceHistory(runs, plan, f.config.hrMax);
    const from = addDays(today, -364);
    const line = fitnessLine(
      f.weekly.map((w) => ({ week: w.week, smooth: w.smooth })),
      races.map((r) => ({ date: r.date, vdot: vdot(r.km * 1000, r.time), km: r.km })),
      (cf?.state.history ?? []).filter((h) => h.kind !== "start").map((h) => ({ date: h.date, vdot: h.vdot })),
      addDays(from, -112),
      today,
      f.shift,
    );
    const weekKm = new Map<string, number>();
    for (const r of runs) weekKm.set(mondayOf(r.date), (weekKm.get(mondayOf(r.date)) ?? 0) + r.distance / 1000);
    const bests = races.filter((r) => r.km < 40).map((r) => ({ date: r.date, vdot: vdot(r.km * 1000, r.time) }));
    const windows = responseWindows(line.filter((p) => p.date >= addDays(today, -540)), weekKm, bests);
    const thisMon = mondayOf(today);
    let recent = 0;
    for (let k = 1; k <= 8; k++) recent += weekKm.get(addDays(thisMon, -7 * k)) ?? 0;
    const ahead = plan.weeks.filter((w) => w.start >= thisMon && w.start < addDays(thisMon, 364)).map((w) => ((w.kmMin ?? 0) + (w.kmMax ?? w.kmMin ?? 0)) / 2 || +w.km || 0);
    const planKm = ahead.length >= 8 ? Math.round(ahead.reduce((a, b) => a + b, 0) / ahead.length) : null;
    const now = cf?.speed ?? f.current ?? line[line.length - 1]?.vdot ?? 50;
    // The line ends where you are now (the same fitness the predictions use).
    const shown = line.filter((p) => p.date >= from && p.date < thisMon).concat([{ date: today, vdot: Math.round(now * 10) / 10 }]);
    return { races, line: shown, windows, outlook: yearOutlook(now, cf?.gapNow ?? 2.9, recent / 8, planKm, windows), best: bestDistance(races, today) };
  }, [plan, runs, f, cf, today]);
  if (!data) return <div className="ol" aria-busy="true" />;
  return (
    <div className="ol">
      <PredictionsChart line={data.line} races={data.races} gap={cf?.gapNow ?? 2.9} garmin={health ?? []} today={today} />
      <BestDistanceCard b={data.best} />
      <ResponseCard windows={data.windows} />
      <YearCard o={data.outlook} />
    </div>
  );
}

function PredictionsChart({ line, races, gap, garmin, today }: { line: FitnessPoint[]; races: ReturnType<typeof raceHistory>; gap: number; garmin: { date: string; pred_5k: number | null; pred_10k: number | null; pred_half: number | null; pred_marathon: number | null }[]; today: string }) {
  const [di, setDi] = useState(0);
  const d = DIST[di];
  const pts = predictionLine(line, d.m, gap);
  const rs = races.filter((r) => Math.abs(r.km - d.km) / d.km < 0.03 && r.date >= (pts[0]?.date ?? today));
  const g = garmin.filter((x) => x[d.garmin] != null && x.date >= (pts[0]?.date ?? today) && parseKey(x.date).getDay() === 1).map((x) => ({ date: x.date, seconds: x[d.garmin]! }));
  const W = 340;
  const H = 150;
  const L = 44;
  const TOP = 8;
  const BASE = H - 18;
  const from = pts[0]?.date ?? addDays(today, -364);
  const span = Math.max(1, (Date.parse(today) - Date.parse(from)) / 86400000);
  const x = (dt: string) => L + ((Date.parse(dt) - Date.parse(from)) / 86400000 / span) * (W - L - 6);
  const xs = pts.map((p) => x(p.date));
  const scrub = useScrub(xs);
  if (!pts.length)
    return (
      <section className="vz">
        <h2 className="vz-h">Predictions over time</h2>
        <p className="ol-lede">Not enough runs yet for a fitness line.</p>
      </section>
    );
  const all = [...pts.map((p) => p.seconds), ...rs.map((r) => r.time), ...g.map((p) => p.seconds)];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo) * 0.08 || 10;
  // Faster is up.
  const y = (s: number) => TOP + ((s - (lo - pad)) / (hi - lo + 2 * pad)) * (BASE - TOP);
  const sel = scrub.i != null ? pts[scrub.i] : pts[pts.length - 1];
  const first = pts[0];
  const delta = sel.seconds - first.seconds;
  const step = [10, 15, 20, 30, 60, 120, 300, 600, 900].find((x2) => (hi - lo + 2 * pad) / x2 <= 4) ?? 900;
  const ticks: number[] = [];
  for (let t = Math.ceil((lo - pad) / step) * step; t <= hi + pad; t += step) ticks.push(t);
  return (
    <section className="vz">
      <div className="vz-row">
        <h2 className="vz-h">Predictions over time</h2>
      </div>
      <div className="pm-mode ol-tabs" role="tablist" aria-label="Distance">
        {DIST.map((x2, i) => (
          <button key={x2.name} type="button" role="tab" aria-selected={di === i} className={di === i ? "on" : ""} onClick={() => (setDi(i), scrub.clear())}>
            {x2.name}
          </button>
        ))}
      </div>
      <div className="ol-read">
        <b className="num">{fmtT(sel.seconds)}</b>
        <span>{scrub.i != null ? `week of ${dm(sel.date)}` : "now"}</span>
        <small className={delta < 0 ? "ol-up" : delta > 0 ? "ol-down" : ""}>{delta ? `${delta < 0 ? "−" : "+"}${fmtT(Math.abs(delta))} since ${dm(first.date)}` : ""}</small>
      </div>
      <svg className="ol-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Predicted ${d.name} over the last year, faster up`} {...scrub.props}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="hp-grid" x1={L} x2={W - 4} y1={y(t)} y2={y(t)} />
            <text className="hp-yl" x={L - 4} y={y(t) + 3} textAnchor="end">
              {fmtT(t)}
            </text>
          </g>
        ))}
        {g.length > 1 && <polyline className="ol-garmin" points={g.map((p) => `${x(p.date)},${y(p.seconds)}`).join(" ")} />}
        <polyline className="ol-line" points={pts.map((p) => `${x(p.date)},${y(p.seconds)}`).join(" ")} />
        {rs.map((r) => (
          <g key={r.id}>
            <circle className="ol-race" cx={x(r.date)} cy={y(r.time)} r="5" />
          </g>
        ))}
        <circle className="hp-sel" cx={x(sel.date)} cy={y(sel.seconds)} r="5" />
        {pts
          .filter((p, i) => i === 0 || parseKey(p.date).getMonth() !== parseKey(pts[i - 1].date).getMonth())
          .filter((_, i) => i % 2 === 0)
          .map((p) => (
            <text key={p.date} className="hp-xl" x={x(p.date)} y={H - 4}>
              {MON[parseKey(p.date).getMonth()]}
            </text>
          ))}
      </svg>
      <p className="hp-key">
        <span className="ol-k-line" /> Your prediction
        <span className="ol-k-race" /> Races
        {g.length > 1 && (
          <>
            <span className="ol-k-garmin" /> Garmin's
          </>
        )}
      </p>
    </section>
  );
}

function BestDistanceCard({ b }: { b: ReturnType<typeof bestDistance> }) {
  const vs = b.rows.filter((r) => r.vdot != null).map((r) => r.vdot!);
  const lo = vs.length ? Math.min(...vs) - 2 : 40;
  const hi = vs.length ? Math.max(...vs) + 0.5 : 60;
  return (
    <section className="vz">
      <h2 className="vz-h">Your best distance</h2>
      <p className="ol-lede">{b.line}</p>
      <ul className="ol-dist">
        {b.rows.map((r) => (
          <li key={r.name} className={b.best && r.name === b.best.name ? "on" : ""}>
            <span>{r.name}</span>
            <i>{r.vdot != null && <em style={{ width: `${((r.vdot - lo) / (hi - lo)) * 100}%` }} />}</i>
            <b className="num">{r.vdot != null ? r.vdot.toFixed(1) : "–"}</b>
            <small>{r.race ? `${fmtT(r.race.time)} · ${dm(r.race.date)}` : "no race in a year"}</small>
          </li>
        ))}
      </ul>
      <p className="hs-note">Your best race at each distance in the last 12 months, as VDOT: the same number means an equally good run.</p>
    </section>
  );
}

function ResponseCard({ windows }: { windows: ReturnType<typeof responseWindows> }) {
  if (windows.length < 2)
    return (
      <section className="vz">
        <h2 className="vz-h">How you respond to training</h2>
        <p className="ol-lede">A few months of training are needed to see this.</p>
      </section>
    );
  const W = 340;
  const H = 130;
  const mid = 72;
  const max = Math.max(3, ...windows.map((w) => Math.abs(w.change)));
  const bw = (W - 8) / windows.length;
  const fresh = windows.filter((w) => w.kind === "new" && w.km >= 40);
  const regain = windows.filter((w) => w.kind === "regain");
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const fRate = avg(fresh.map((w) => w.change));
  const fKm = avg(fresh.map((w) => w.km));
  const rRate = avg(regain.filter((w) => w.change > 0).map((w) => w.change));
  return (
    <section className="vz">
      <h2 className="vz-h">How you respond to training</h2>
      <p className="ol-lede">
        {fRate != null && fKm != null ? `On new ground you've gained about ${fRate.toFixed(1)} VDOT per 8 weeks, at ${Math.round(fKm)} km a week.` : "No 8-week stretch above your previous best yet."}
        {rRate != null ? ` Coming back after breaks you regain faster: about ${rRate.toFixed(1)} per 8 weeks.` : ""}
      </p>
      <svg className="ol-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Fitness change over each 8 weeks, with the km a week">
        <line className="pm-axis" x1="0" x2={W} y1={mid} y2={mid} />
        {windows.map((w, i) => {
          const h = (Math.abs(w.change) / max) * (mid - 14);
          const xx = 4 + i * bw + bw * 0.15;
          const up = w.change >= 0;
          return (
            <g key={w.start}>
              <rect className={`ol-w ${w.kind}${up ? "" : " down"}`} x={xx} width={bw * 0.7} y={up ? mid - h : mid} height={Math.max(1.5, h)} rx="2" />
              <text className="hp-xl" x={xx + bw * 0.35} y={H - 16} textAnchor="middle">
                {w.km}
              </text>
              {(i === 0 || parseKey(w.start).getMonth() !== parseKey(windows[i - 1].start).getMonth()) && i % 2 === 0 && (
                <text className="hp-xl" x={xx + bw * 0.35} y={H - 3} textAnchor="middle">
                  {MON[parseKey(w.start).getMonth()]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <p className="hp-key">
        <span className="ol-k-new" /> New ground <span className="ol-k-regain" /> Regaining <span className="hp-sep" /> Numbers: km a week
      </p>
    </section>
  );
}

function YearCard({ o }: { o: ReturnType<typeof yearOutlook> }) {
  return (
    <section className="vz">
      <h2 className="vz-h">A year from now</h2>
      <p className="ol-lede">{o.line}</p>
      <table className="hs-table ol-year">
        <thead>
          <tr>
            <th>km a week</th>
            <th>Fitness</th>
            <th>5k</th>
            <th>Marathon</th>
          </tr>
        </thead>
        <tbody>
          {o.scenarios.map((s) => (
            <tr key={s.kmWeek} className={/plan/.test(s.label) ? "on" : ""}>
              <th>
                {s.kmWeek}
                {/plan/.test(s.label) && <small>your plan</small>}
              </th>
              <td>
                {s.likely.toFixed(1)}
                <small>
                  {s.low.toFixed(1)}–{s.high.toFixed(1)}
                </small>
              </td>
              <td>{fmtT(s.fiveK)}</td>
              <td>{fmtT(s.marathon)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hs-note">
        From your fitness now ({o.now.toFixed(1)}), your last 8 weeks ({o.recentKm} km a week) and your endurance gap ({o.gap.toFixed(1)}). Gains slow as you near what a volume can give (a 30-week time constant); more km raises that ceiling, most for the marathon (Tanda's volume model). {o.personal != null ? `Scaled by your own response so far (${o.personal}× the usual).` : "Once you've had a few months on new ground, your own response scales it."} The range is half to one and a half times the likely gain: injury, illness and life aren't in it.
      </p>
    </section>
  );
}
