import { useMemo, useState } from "react";
import { useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { addDays, parseKey, useToday } from "../core/time";
import { loadHealth } from "../modules/health/data";
import { useFitness } from "../modules/running/fitness";
import { bestDistance, fitnessLine, fmtMilestone, fmtT, milestones, raceSteps, type RaceStep, personalYear, predictionLine, progression, responseWindows, staleness, yearOutlook, type FitnessPoint, type Progression } from "../modules/running/outlook";
import { collectEfforts, PB_DISTANCES } from "../modules/running/pbs";
import { loadDetails } from "../modules/running/strava";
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
  const rv = useDataVersion("running");
  const details = useShared(`details-from:2024-01-01:${rv}`, () => loadDetails("2024-01-01")).data;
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
    const gap = cf?.gapNow ?? 2.9;
    const outlook = yearOutlook(now, gap, recent / 8, planKm, windows);
    // Your own progression: best efforts (5k to the half) and races, quarter by quarter.
    const efforts = details
      ? [
          ...collectEfforts(runs, details).map((e) => ({ date: e.date, m: PB_DISTANCES.find((x) => x.name === e.name)!.m, seconds: e.seconds })),
          ...races.map((r) => ({ date: r.date, m: r.km * 1000, seconds: r.time })),
        ]
      : [];
    const prog = progression(efforts, gap, today);
    const personal = personalYear(now, gap, recent / 8, prog, outlook.scenarios.map((x) => x.kmWeek));
    const planRow = personal?.find((x) => x.kmWeek === (planKm ?? 100)) ?? null;
    const perYear = planRow ? planRow.likely - now : (outlook.scenarios.find((x) => /plan/.test(x.label)) ?? outlook.scenarios[0]).likely - now;
    const firstRun = runs.reduce((a, r) => (r.date < a ? r.date : a), today);
    return { steps: raceSteps(races, gap), firstRun, races, line: shown, windows, outlook, best: bestDistance(races, today), stale: staleness(races, now, gap), miles: milestones(now, gap, perYear), prog, personal, planKm, now };
  }, [plan, runs, f, cf, today, details]);
  if (!data) return <div className="ol" aria-busy="true" />;
  return (
    <div className="ol">
      <Staircase steps={data.steps} from={data.firstRun} today={today} now={data.now} />
      <PredictionsChart line={data.line} races={data.races} gap={cf?.gapNow ?? 2.9} garmin={health ?? []} today={today} />
      <MilestonesCard m={data.miles} />
      <BestDistanceCard b={data.best} />
      <StaleCard s={data.stale} />
      <ResponseCard windows={data.windows} />
      <YearCard o={data.outlook} prog={data.prog} personal={data.personal} planKm={data.planKm} now={data.now} today={today} />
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

function YearCard({ o, prog, personal, planKm, now, today }: { o: ReturnType<typeof yearOutlook>; prog: Progression | null; personal: ReturnType<typeof personalYear>; planKm: number | null; now: number; today: string }) {
  // Your own progression when there's enough of it; the volume model otherwise.
  const rows = personal
    ? personal.map((p) => ({ km: p.kmWeek, plan: planKm != null && p.kmWeek === Math.round(planKm), likely: p.likely, low: p.low, high: p.high, fiveK: p.fiveK, marathon: p.marathon }))
    : o.scenarios.map((s) => ({ km: s.kmWeek, plan: /plan/.test(s.label), likely: s.likely, low: s.low, high: s.high, fiveK: s.fiveK, marathon: s.marathon }));
  const head = rows.find((r) => r.plan) ?? rows.find((r) => r.km === 100) ?? rows[0];
  return (
    <section className="vz">
      <h2 className="vz-h">A year from now</h2>
      {prog ? (
        <>
          <p className="ol-lede">
            {prog.lastYear != null ? `Your best fitness rose ${prog.lastYear.toFixed(1)} in the last 12 months. ` : ""}
            {prog.tau >= 3.5 ? "No sign yet of your progression levelling off" : `Your progression is levelling off towards about ${prog.ceiling.toFixed(1)}`}: at the training you've done, about +{prog.gain.toFixed(1)} in the next year ({prog.low.toFixed(1)} to {prog.high.toFixed(1)}).
            {` At ${head.km} km a week${head.plan ? " (your plan)" : ""}: about ${head.likely.toFixed(1)}, a 5k around ${fmtT(head.fiveK)} and a marathon around ${fmtT(head.marathon)}.`}
          </p>
          <ProgressionChart p={prog} now={now} today={today} target={head} />
        </>
      ) : (
        <p className="ol-lede">{o.line}</p>
      )}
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
          {rows.map((s) => (
            <tr key={s.km} className={s.plan ? "on" : ""}>
              <th>
                {s.km}
                {s.plan && <small>your plan</small>}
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
        {prog
          ? `From your own progression: your best each quarter (races and best efforts from 5k to the half), with a curve that levels off fitted through it ${prog.tau >= 3.5 ? "" : `(it says about ${prog.ceiling.toFixed(1)} is where your training so far leads)`}. That gain is at the volume you've run; more km a week adds half of what it's worth at the marathon (Tanda's volume model). The range covers curves that fit your history about as well.`
          : `From your fitness now (${o.now.toFixed(1)}), your last 8 weeks (${o.recentKm} km a week) and your endurance gap (${o.gap.toFixed(1)}): gains slow as you near what a volume can give, and more km raises that ceiling (Tanda's volume model). Your own progression takes over after four quarters of races or hard efforts.`}{" "}
        Injury, illness and life aren't in it.
      </p>
    </section>
  );
}

function ProgressionChart({ p, now, today, target }: { p: Progression; now: number; today: string; target: { likely: number; low: number; high: number } }) {
  const W = 340;
  const H = 140;
  const L = 30;
  const TOP = 8;
  const BASE = H - 18;
  const from = p.points[0].date;
  const to = addDays(today, 365);
  const span = (Date.parse(to) - Date.parse(from)) / 86400000;
  const x = (d: string) => L + ((Date.parse(d) - Date.parse(from)) / 86400000 / span) * (W - L - 8);
  const vals = [...p.points.map((q) => q.vdot), now, target.high, target.low, p.ceiling];
  const lo = Math.floor(Math.min(...vals)) - 1;
  const hi = Math.ceil(Math.max(...vals)) + 1;
  const y = (v: number) => BASE - ((v - lo) / (hi - lo)) * (BASE - TOP);
  const curve: string[] = [];
  for (let d = from; d <= today; d = addDays(d, 14)) curve.push(`${x(d)},${y(p.at(d))}`);
  const step = hi - lo > 12 ? 4 : 2;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  const years = [...new Set(p.points.map((q) => q.date.slice(0, 4)).concat([today.slice(0, 4), to.slice(0, 4)]))].filter((yr) => `${yr}-01-01` > from && `${yr}-01-01` < to);
  return (
    <svg className="ol-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Your best fitness each quarter, the curve through it and the year ahead">
      {ticks.map((t) => (
        <g key={t}>
          <line className="hp-grid" x1={L} x2={W - 4} y1={y(t)} y2={y(t)} />
          <text className="hp-yl" x={L - 4} y={y(t) + 3} textAnchor="end">
            {t}
          </text>
        </g>
      ))}
      <line className="ol-ceiling" x1={L} x2={W - 4} y1={y(p.ceiling)} y2={y(p.ceiling)} />
      <path className="ol-band" d={`M${x(today)},${y(now)} L${x(to)},${y(target.high)} L${x(to)},${y(target.low)} Z`} />
      <polyline className="ol-curve" points={curve.join(" ")} />
      <line className="ol-ahead" x1={x(today)} y1={y(now)} x2={x(to)} y2={y(target.likely)} />
      <polyline className="ol-best" points={p.points.map((q) => `${x(q.date)},${y(q.best)}`).join(" ")} />
      {p.points.map((q) => (
        <circle key={q.date} className="ol-q" cx={x(q.date)} cy={y(q.vdot)} r="3.2" />
      ))}
      <circle className="hp-sel" cx={x(today)} cy={y(now)} r="4.5" />
      {years.map((yr) => (
        <text key={yr} className="hp-xl" x={x(`${yr}-01-01`)} y={H - 4}>
          {yr}
        </text>
      ))}
    </svg>
  );
}

function MilestonesCard({ m }: { m: ReturnType<typeof milestones> }) {
  const c = m.closest;
  const when = (w: number | null) => (w == null ? "" : w <= 2 ? "any time now" : w < 9 ? `about ${w} weeks` : w < 52 ? `about ${Math.round(w / 4.3)} months` : "over a year");
  return (
    <section className="vz">
      <h2 className="vz-h">Next milestones</h2>
      {c && (
        <p className="ol-lede">
          Closest: <b>sub-{fmtMilestone(c.target)} {c.name}</b>, {c.awayVdot.toFixed(1)} VDOT away{c.weeks ? ` (${when(c.weeks)} at your rate)` : ""}.
        </p>
      )}
      <table className="hs-table ol-miles">
        <thead>
          <tr>
            <th />
            <th>Now</th>
            <th>Next</th>
            <th>Away</th>
          </tr>
        </thead>
        <tbody>
          {m.rows.map((r) => (
            <tr key={r.name} className={c && r.name === c.name ? "on" : ""}>
              <th>{r.name}</th>
              <td>{fmtT(r.now)}</td>
              <td>sub-{fmtMilestone(r.target)}</td>
              <td>
                {r.awayVdot.toFixed(1)}
                <small>{when(r.weeks)}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hs-note">Away: the fitness (VDOT) it needs beyond yours now, with your endurance gap as it is; the marathon and half come closer as the gap closes too. When: at your projected rate.</p>
    </section>
  );
}

function StaleCard({ s }: { s: ReturnType<typeof staleness> }) {
  return (
    <section className="vz">
      <h2 className="vz-h">Most out of date</h2>
      <p className="ol-lede">{s.line}</p>
      <table className="hs-table ol-stale">
        <thead>
          <tr>
            <th />
            <th>Best</th>
            <th>Worth now</th>
            <th>Behind</th>
          </tr>
        </thead>
        <tbody>
          {s.rows.map((r) => (
            <tr key={r.name} className={s.most && r.name === s.most.name && (r.behind ?? 0) > 0 ? "on" : ""}>
              <th>
                {r.name}
                <small>{r.pb ? dm(r.pb.date) + " " + r.pb.date.slice(2, 4) : "never raced"}</small>
              </th>
              <td>{r.pb ? fmtT(r.pb.time) : "–"}</td>
              <td>{fmtT(r.now)}</td>
              <td className={r.behind != null && r.behind > 0 ? "ol-down" : ""}>{r.behind == null ? "–" : r.behind > 0 ? fmtT(r.behind) : "up to date"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Fitness in races since your first run: a staircase of bests, or race by race (it can go down). */
function Staircase({ steps, from, today, now }: { steps: RaceStep[]; from: string; today: string; now: number }) {
  const [mode, setMode] = useState<"best" | "each">("best");
  const W = 340;
  const H = 170;
  const L = 28;
  const TOP = 14;
  const BASE = H - 18;
  const span = Math.max(1, (Date.parse(today) - Date.parse(from)) / 86400000);
  const x = (d: string) => L + ((Date.parse(d) - Date.parse(from)) / 86400000 / span) * (W - L - 8);
  const xs = steps.map((s2) => x(s2.date));
  const scrub = useScrub(xs);
  if (!steps.length)
    return (
      <section className="vz">
        <h2 className="vz-h">Fitness in races</h2>
        <p className="ol-lede">Your first race starts the staircase.</p>
      </section>
    );
  const level = (s2: RaceStep) => (mode === "best" ? s2.best : s2.vdot);
  const vals = steps.map((s2) => s2.vdot).concat([now]);
  const lo = Math.floor(Math.min(...vals)) - 1;
  const hi = Math.ceil(Math.max(...vals)) + 1;
  const y = (v: number) => BASE - ((v - lo) / (hi - lo)) * (BASE - TOP);
  // The steps: flat at each level until the next race, then straight up (or down).
  let d = "";
  steps.forEach((s2, i) => {
    const yy = y(level(s2));
    d += i === 0 ? `M${x(s2.date)},${yy}` : ` H${x(s2.date)} V${yy}`;
  });
  d += ` H${x(today)}`;
  const sel = scrub.i != null ? steps[scrub.i] : [...steps].reverse().find((s2) => (mode === "best" ? s2.pb : true))!;
  const pbs = steps.filter((s2) => s2.pb);
  const first = pbs[0];
  const lastPb = pbs[pbs.length - 1];
  const step = hi - lo > 14 ? 4 : 2;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  const years: string[] = [];
  for (let yr = +from.slice(0, 4) + 1; yr <= +today.slice(0, 4); yr++) years.push(`${yr}-01-01`);
  const dmy = (d2: string) => `${dm(d2)} ${d2.slice(0, 4)}`;
  const delta = sel === steps[0] ? null : mode === "best" ? (sel.pb ? sel.up : 0) : sel.change;
  return (
    <section className="vz">
      <div className="vz-row">
        <h2 className="vz-h">Fitness in races</h2>
        <div className="pm-mode" role="tablist" aria-label="How the races count">
          <button type="button" role="tab" aria-selected={mode === "best"} className={mode === "best" ? "on" : ""} onClick={() => (setMode("best"), scrub.clear())}>
            Bests
          </button>
          <button type="button" role="tab" aria-selected={mode === "each"} className={mode === "each" ? "on" : ""} onClick={() => (setMode("each"), scrub.clear())}>
            Every race
          </button>
        </div>
      </div>
      <p className="ol-lede">
        {mode === "best"
          ? pbs.length < 2
            ? `${first.name} set your first step. Each race better than any before it will add another.`
            : `Up ${(lastPb.best - first.vdot).toFixed(1)} in ${pbs.length - 1} step${pbs.length === 2 ? "" : "s"} since ${dmy(first.date)}: each one a race better than any before it.`
          : "Each race sets the level until the next, so a slower race steps down."}
      </p>
      <div className="ol-read">
        <b className="num">{level(sel).toFixed(1)}</b>
        <span>
          {sel.name} · {fmtT(sel.time)} · {dmy(sel.date)}
        </span>
        <small className={delta != null && delta > 0 ? "ol-up" : delta != null && delta < 0 ? "ol-down" : ""}>
          {delta == null ? "first race" : delta > 0 ? `+${delta.toFixed(1)}` : delta < 0 ? `−${Math.abs(delta).toFixed(1)}` : mode === "best" ? "not a step" : "no change"}
        </small>
      </div>
      <svg className="ol-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={mode === "best" ? "Your best race fitness over time, rising in steps" : "Your fitness race by race"} {...scrub.props}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="hp-grid" x1={L} x2={W - 4} y1={y(t)} y2={y(t)} />
            <text className="hp-yl" x={L - 4} y={y(t) + 3} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        <path className={`ol-stairs ${mode}`} d={d} />
        <line className="ol-now" x1={x(today)} x2={x(today)} y1={y(level(steps[steps.length - 1]))} y2={y(now)} />
        <circle className="ol-now-dot" cx={x(today)} cy={y(now)} r="3.5" />
        {steps.map((s2, i) => (
          <circle key={s2.date + s2.name} className={`ol-step ${s2.pb ? "pb" : mode === "best" ? "under" : s2.change != null && s2.change < 0 ? "down" : "same"}`} cx={xs[i]} cy={y(mode === "best" && !s2.pb ? s2.vdot : level(s2))} r={s2.pb ? 4.5 : 3} />
        ))}
        <circle className="hp-sel" cx={x(sel.date)} cy={y(level(sel))} r="7" />
        <text className="hp-xl" x={L} y={H - 4}>
          {MON[parseKey(from).getMonth()]} {from.slice(2, 4)}
        </text>
        {years.map((yr) => (
          <text key={yr} className="hp-xl" x={x(yr)} y={H - 4}>
            {yr.slice(0, 4)}
          </text>
        ))}
      </svg>
      <p className="hp-key">
        <span className="ol-k-pb" /> A new best <span className="ol-k-under" /> {mode === "best" ? "Not a best" : "Lower than the race before"} <span className="ol-k-now" /> Your fitness now
      </p>
      <ul className="ol-steps">
        {(mode === "best" ? pbs : steps).slice().reverse().map((s2) => (
          <li key={s2.date + s2.name} className={s2.pb ? "pb" : ""}>
            <span>{dm(s2.date)} {s2.date.slice(2, 4)}</span>
            <b>
              {s2.name}
              <small>
                {s2.km >= 40 ? "Marathon" : s2.km >= 20 ? "Half" : s2.km >= 9.5 ? "10k" : s2.km >= 4.8 && s2.km <= 5.2 ? "5k" : `${Math.round(s2.km * 10) / 10} km`} · {fmtT(s2.time)}
              </small>
            </b>
            <em className="num">{s2.vdot.toFixed(1)}</em>
            <i className={`num ${(mode === "best" ? s2.up : s2.change ?? 0) > 0 ? "ol-up" : (mode === "best" ? 0 : s2.change ?? 0) < 0 ? "ol-down" : ""}`}>
              {mode === "best" ? (s2 === first ? "first" : `+${s2.up.toFixed(1)}`) : s2.change == null ? "first" : `${s2.change > 0 ? "+" : s2.change < 0 ? "−" : "±"}${Math.abs(s2.change).toFixed(1)}`}
            </i>
          </li>
        ))}
      </ul>
      <p className="hs-note">Each race as VDOT, with the endurance gap's share added for longer races so a marathon and a 5k are on one scale. Races far below your others (a practice, a long run named like a race) are left out.</p>
    </section>
  );
}
