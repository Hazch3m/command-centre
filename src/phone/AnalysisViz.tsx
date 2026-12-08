import { useMemo, useState } from "react";
import { useDataVersion } from "../core/events";
import { addDays, diffDays, parseKey, useToday } from "../core/time";
import { useQuery } from "../core/useQuery";
import { marathonShape, useFitness, type Fitness } from "../modules/running/fitness";
import { loadGarminZones, loadZoneSettings, resolveZones, ZONE_NAMES } from "../modules/running/hrZones";
import { fmtTime } from "../modules/running/pbs";
import { aerobicTrend } from "../modules/running/progression";
import { dailyLoad, easyShare, formLevel, loadSeries, monotony, zoneMinutes, type LoadPoint } from "../modules/running/runalyze";
import { RUN_TYPE_LABEL, typeOfRun, type RunType } from "../modules/running/runType";
import { duration } from "../modules/running/stats";
import { loadDetails, type Run, type RunDetail } from "../modules/running/strava";
import { useRunningData } from "../modules/running/useRunning";
import { useScrub } from "./ProgressViz";
import { useChartWidth } from "./useChartWidth";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const runsOnly = (rs: Run[]) => rs.filter((r) => /run/i.test(r.sport ?? "run"));

/**
 * Deeper stats, Runalyze-style, as pictures you can touch: form (fitness, fatigue and their difference),
 * marathon shape, race predictions, time in heart-rate zones, what kind of running you do, month by month,
 * this year against last, and how your easy pace at a fixed heart rate is moving.
 */
export function AnalysisPage() {
  const today = useToday();
  const { plan, runs = [] } = useRunningData();
  const f = useFitness(plan);
  const rv = useDataVersion("running");
  const zq = useQuery(() => Promise.all([loadZoneSettings(), loadGarminZones(), loadDetails(addDays(today, -55))]), [rv, today]).data;
  const rs = useMemo(() => runsOnly(runs).filter((r) => r.date <= today), [runs, today]);
  if (!f) return <div className="p-screen" />;
  const zones = zq ? resolveZones(zq[0], zq[1], f.config) : null;
  return (
    <div className="an">
      <FormCard runs={rs} f={f} today={today} />
      {f.current != null && <ShapeCard runs={rs} today={today} vdot={f.current} />}
      <PredictionsCard f={f} />
      {zones && <ZonesCard runs={rs} today={today} floors={zones.floors} details={zq?.[2]} />}
      <MixCard runs={rs} today={today} />
      <MonthsCard runs={rs} today={today} />
      <YearCard runs={rs} today={today} />
      <EfficiencyCard runs={rs} today={today} hrMax={f.config.hrMax} />
    </div>
  );
}

// ---- Form: fitness, fatigue and form over the last four months --------------------------------------------------

const FORM_WORD = { fresh: "Fresh", neutral: "Steady", productive: "Productive", tired: "Tired", overload: "Overloaded" } as const;

function FormCard({ runs, f, today }: { runs: Run[]; f: Fitness; today: string }) {
  const [ref, W] = useChartWidth();
  const { series, mono } = useMemo(() => {
    const daily = dailyLoad(runs, f.config);
    return { series: loadSeries(daily, addDays(today, -119), today), mono: monotony(daily, today) };
  }, [runs, f.config, today]);
  const H = 150;
  const top = Math.max(10, ...series.map((p) => Math.max(p.ctl, p.atl))) * 1.08;
  const tsbMax = Math.max(5, ...series.map((p) => Math.abs(p.tsb)));
  const x = (i: number) => 4 + (i / Math.max(1, series.length - 1)) * (W - 8);
  const y = (v: number) => 6 + (1 - v / top) * (H * 0.62);
  const mid = H * 0.82;
  const yf = (v: number) => mid - (v / tsbMax) * (H * 0.16);
  const path = (k: "ctl" | "atl") => series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[k]).toFixed(1)}`).join("");
  const xs = useMemo(() => series.map((_, i) => x(i)), [series, W]);
  const sc = useScrub(xs);
  const p: LoadPoint | undefined = sc.i != null ? series[sc.i] : series[series.length - 1];
  if (!p) return null;
  const lvl = formLevel(p);
  return (
    <section className="vz an-form">
      <div className="vz-row">
        <h2 className="vz-h">Form</h2>
        <span className={"vz-chip an-lvl-" + lvl}>{FORM_WORD[lvl]}</span>
      </div>
      <div className="an-trio num">
        <span>
          <i className="ctl" />
          <small>Fitness</small>
          <b>{Math.round(p.ctl)}</b>
        </span>
        <span>
          <i className="atl" />
          <small>Fatigue</small>
          <b>{Math.round(p.atl)}</b>
        </span>
        <span>
          <i className="tsb" />
          <small>Form</small>
          <b>
            {p.tsb >= 0 ? "+" : "−"}
            {Math.abs(Math.round(p.tsb))}
          </b>
        </span>
        <span className="an-when">{sc.i != null ? day(p.date) : "today"}</span>
      </div>
      <div ref={ref}>
        <svg {...sc.props} className="vz-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Fitness ${Math.round(p.ctl)}, fatigue ${Math.round(p.atl)}, form ${Math.round(p.tsb)}`} onPointerLeave={sc.clear}>
          <line x1={0} x2={W} y1={mid} y2={mid} className="vz-today" />
          {series.map((q, i) => (i % 2 === 0 ? <rect key={q.date} x={x(i) - 1.2} width={2.4} y={Math.min(mid, yf(q.tsb))} height={Math.abs(yf(q.tsb) - mid)} className={q.tsb >= 0 ? "an-tsb-up" : "an-tsb-down"} /> : null))}
          <path d={path("atl")} className="an-atl" />
          <path d={path("ctl")} className="an-ctl" />
          {sc.i != null && <line x1={x(sc.i)} x2={x(sc.i)} y1={0} y2={H} className="vz-cursor" />}
          {[0, 30, 60, 90].map((d) => (
            <text key={d} x={x(series.length - 1 - d)} y={H - 1} textAnchor="middle" className="vz-ax">
              {d === 0 ? "now" : `${d}d`}
            </text>
          ))}
        </svg>
      </div>
      <div className="an-foot num">
        <span>
          Monotony <b>{mono.monotony == null ? "–" : mono.monotony.toFixed(1)}</b>
        </span>
        <span>
          Strain <b>{Math.round(mono.strain)}</b>
        </span>
        <span>
          Load 7d <b>{Math.round(mono.week)}</b>
        </span>
      </div>
    </section>
  );
}

// ---- Marathon shape: a gauge ------------------------------------------------------------------------------------

function ShapeCard({ runs, today, vdot }: { runs: Run[]; today: string; vdot: number }) {
  const s = useMemo(() => marathonShape(runs, today, vdot), [runs, today, vdot]);
  const pct = Math.round(Math.min(1.2, s.total) * 100);
  const a = Math.min(1, s.total);
  const R = 70;
  const cx = 90;
  const cy = 84;
  const arc = (t: number) => {
    const ang = Math.PI * (1 - t);
    return `${cx + R * Math.cos(ang)} ${cy - R * Math.sin(ang)}`;
  };
  const tone = s.total >= 0.9 ? "good" : s.total >= 0.7 ? "ok" : "warn";
  return (
    <section className="vz an-shape">
      <h2 className="vz-h">Marathon shape</h2>
      <div className="an-shape-body">
        <svg viewBox="0 0 180 96" className="an-gauge" role="img" aria-label={`Marathon shape ${pct}%`}>
          <path d={`M${arc(0)} A${R} ${R} 0 0 1 ${arc(1)}`} className="an-gauge-bg" />
          <path d={`M${arc(0)} A${R} ${R} 0 0 1 ${arc(a)}`} className={"an-gauge-fg " + tone} pathLength={1} style={{ ["--a" as string]: a }} />
          <text x={cx} y={cy - 6} textAnchor="middle" className="an-gauge-n">
            {pct}%
          </text>
        </svg>
        <div className="an-bars">
          <span>
            <small>Weekly km</small>
            <i>
              <em style={{ width: `${Math.min(100, s.weekly * 100)}%` }} />
            </i>
            <b className="num">
              {Math.round(s.kmPerWeek)}/{Math.round(s.targetKm)}
            </b>
          </span>
          <span>
            <small>Long runs</small>
            <i>
              <em style={{ width: `${Math.min(100, s.long * 100)}%` }} />
            </i>
            <b className="num">{Math.round(s.long * 100)}%</b>
          </span>
        </div>
      </div>
    </section>
  );
}

// ---- Race predictions -------------------------------------------------------------------------------------------

function PredictionsCard({ f }: { f: Fitness }) {
  const rows = f.predictions.filter((p) => p.seconds != null && ["5k", "10k", "Half", "Marathon", "5K", "10K", "Half marathon", "Half-Marathon"].some((n) => p.name.toLowerCase() === n.toLowerCase())).slice(0, 4);
  const [on, setOn] = useState<number | null>(null);
  if (!rows.length) return null;
  return (
    <section className="vz an-pred">
      <h2 className="vz-h">Race predictions</h2>
      <div className="an-pred-rows">
        {rows.map((p, i) => {
          const was = p.secondsMonthAgo;
          const d = was != null ? p.seconds! - was : null;
          return (
            <button key={p.name} type="button" className={"an-pred-row" + (on === i ? " on" : "")} onClick={() => setOn(on === i ? null : i)}>
              <span className="an-pred-name">{p.name}</span>
              <b className="num">{fmtTime(p.seconds!)}</b>
              {d != null && Math.abs(d) >= 1 ? (
                <span className={"an-delta num " + (d < 0 ? "good" : "warn")}>
                  {d < 0 ? "▲" : "▼"} {fmtTime(Math.abs(d))}
                </span>
              ) : (
                <span className="an-delta num">–</span>
              )}
              {on === i && (
                <span className="an-pred-more num">
                  {mmss(p.seconds! / (p.distance / 1000))}/km
                  {was != null ? ` · a month ago ${fmtTime(was)}` : ""}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

// ---- Time in heart-rate zones -----------------------------------------------------------------------------------

function ZonesCard({ runs, today, floors, details }: { runs: Run[]; today: string; floors: number[]; details?: Map<string, Pick<RunDetail, "splits">> }) {
  // Eight weeks, each a stacked bar of its zones; the last four summed on top.
  const weeks = useMemo(() => {
    const out: { from: string; z: number[] }[] = [];
    for (let k = 7; k >= 0; k--) {
      const from = addDays(today, -7 * k - 6);
      const to = addDays(today, -7 * k);
      const z = zoneMinutes(runs.filter((r) => r.date <= to), { floors }, from, details).map((x) => x.minutes);
      out.push({ from, z });
    }
    return out;
  }, [runs, today, floors, details]);
  const [pick, setPick] = useState<number | null>(null);
  const last4 = [0, 1, 2, 3, 4].map((i) => weeks.slice(-4).reduce((a, w) => a + w.z[i], 0));
  const shown = pick != null ? weeks[pick].z : last4;
  const all = shown.reduce((a, b) => a + b, 0) || 1;
  const easy = easyShare(shown.map((minutes, i) => ({ zone: i + 1, minutes })));
  const max = Math.max(1, ...weeks.map((w) => w.z.reduce((a, b) => a + b, 0)));
  return (
    <section className="vz an-zones">
      <div className="vz-row">
        <h2 className="vz-h">Heart-rate zones</h2>
        {easy != null && <span className={"vz-chip " + (easy >= 0.75 ? "good" : "warn")}>{Math.round(easy * 100)}% easy</span>}
      </div>
      <div className="an-stack" aria-label="Time in each zone">
        {shown.map((m, i) => (m > 0 ? <i key={i} className={`hz${i + 1}`} style={{ flex: m }} title={`${ZONE_NAMES[i]}: ${Math.round(m)} min`} /> : null))}
      </div>
      <div className="an-zkeys num">
        {shown.map((m, i) => (
          <span key={i}>
            <i className={`hz${i + 1}`} />
            {ZONE_NAMES[i]} <b>{Math.round((m / all) * 100)}%</b>
          </span>
        ))}
      </div>
      <div className="an-zweeks" data-noswipe>
        {weeks.map((w, k) => {
          const tot = w.z.reduce((a, b) => a + b, 0);
          return (
            <button key={w.from} type="button" className={"an-zweek" + (pick === k ? " on" : "")} onClick={() => setPick(pick === k ? null : k)} aria-label={`Week from ${day(w.from)}: ${Math.round(tot)} min`}>
              <span style={{ height: `${(tot / max) * 100}%` }}>
                {w.z.map((m, i) => (m > 0 ? <i key={i} className={`hz${i + 1}`} style={{ flex: m }} /> : null)).reverse()}
              </span>
            </button>
          );
        })}
      </div>
      <p className="vz-cap">{pick != null ? `Week from ${day(weeks[pick].from)} · ${duration(Math.round(weeks[pick].z.reduce((a, b) => a + b, 0) * 60))}` : "Last 4 weeks. Tap a week."}</p>
    </section>
  );
}

// ---- What kind of running: a donut ------------------------------------------------------------------------------

const MIX_COLOUR: Record<RunType, string> = { easy: "var(--z-easy)", long: "var(--z-long)", speed: "var(--z-threshold)", race: "var(--z-race)", rest: "var(--card-3)" };

function MixCard({ runs, today }: { runs: Run[]; today: string }) {
  const from = addDays(today, -83);
  const mix = useMemo(() => {
    const m = new Map<RunType, number>();
    for (const r of runs) if (r.date >= from) m.set(typeOfRun(r), (m.get(typeOfRun(r)) ?? 0) + r.distance / 1000);
    return [...m.entries()].filter(([, k]) => k > 0).sort((a, b) => b[1] - a[1]);
  }, [runs, from]);
  const [on, setOn] = useState<RunType | null>(null);
  const total = mix.reduce((a, [, k]) => a + k, 0);
  if (!total) return null;
  const R = 52;
  const C = 2 * Math.PI * R;
  let acc = 0;
  const sel = mix.find(([t]) => t === on);
  return (
    <section className="vz an-mix">
      <h2 className="vz-h">Your running, 12 weeks</h2>
      <div className="an-mix-body">
        <svg viewBox="0 0 140 140" className="an-donut" role="img" aria-label={mix.map(([t, k]) => `${RUN_TYPE_LABEL[t]} ${Math.round((k / total) * 100)}%`).join(", ")}>
          {mix.map(([t, k]) => {
            const len = (k / total) * C;
            const el = (
              <circle
                key={t}
                cx={70}
                cy={70}
                r={R}
                className={"an-seg" + (on && on !== t ? " dim" : "")}
                stroke={MIX_COLOUR[t]}
                strokeDasharray={`${Math.max(0, len - 2)} ${C}`}
                strokeDashoffset={-acc}
                transform="rotate(-90 70 70)"
                onClick={() => setOn(on === t ? null : t)}
              />
            );
            acc += len;
            return el;
          })}
          <text x={70} y={68} textAnchor="middle" className="an-donut-n">
            {Math.round(sel ? sel[1] : total)}
          </text>
          <text x={70} y={86} textAnchor="middle" className="vz-ax">
            {sel ? `km ${RUN_TYPE_LABEL[sel[0]].toLowerCase()}` : "km in all"}
          </text>
        </svg>
        <div className="vz-keys">
          {mix.map(([t, k]) => (
            <button key={t} type="button" className={"vz-key" + (on === t ? " on" : "")} style={{ ["--c" as string]: MIX_COLOUR[t] }} onClick={() => setOn(on === t ? null : t)}>
              <i />
              <span>{RUN_TYPE_LABEL[t]}</span>
              <b className="num">{Math.round((k / total) * 100)}%</b>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---- Month by month ---------------------------------------------------------------------------------------------

function MonthsCard({ runs, today }: { runs: Run[]; today: string }) {
  const months = useMemo(() => {
    const out: { m: string; km: number; n: number; sec: number; climb: number; longest: number }[] = [];
    const t = parseKey(today);
    for (let k = 11; k >= 0; k--) {
      const d = new Date(t.getFullYear(), t.getMonth() - k, 1);
      const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const rs = runs.filter((r) => r.date.startsWith(m));
      out.push({ m, km: rs.reduce((a, r) => a + r.distance / 1000, 0), n: rs.length, sec: rs.reduce((a, r) => a + r.moving_time, 0), climb: rs.reduce((a, r) => a + (r.elevation ?? 0), 0), longest: Math.max(0, ...rs.map((r) => r.distance / 1000)) });
    }
    return out;
  }, [runs, today]);
  const [on, setOn] = useState(months.length - 1);
  const max = Math.max(1, ...months.map((m) => m.km));
  const cur = months[on];
  const name = (m: string) => MON[+m.slice(5) - 1];
  return (
    <section className="vz an-months">
      <h2 className="vz-h">Month by month</h2>
      <div className="an-mstats num">
        <span>
          <small>{name(cur.m)} {cur.m.slice(0, 4)}</small>
          <b>{Math.round(cur.km)} km</b>
        </span>
        <span>
          <small>Runs</small>
          <b>{cur.n}</b>
        </span>
        <span>
          <small>Time</small>
          <b>{duration(cur.sec)}</b>
        </span>
        <span>
          <small>Pace</small>
          <b>{cur.km ? mmss(cur.sec / cur.km) : "–"}</b>
        </span>
        <span>
          <small>Climb</small>
          <b>{Math.round(cur.climb)} m</b>
        </span>
        <span>
          <small>Longest</small>
          <b>{cur.longest.toFixed(1)} km</b>
        </span>
      </div>
      <div className="an-mbars" data-noswipe>
        {months.map((m, k) => (
          <button key={m.m} type="button" className={"an-mbar" + (k === on ? " on" : "")} onClick={() => setOn(k)} aria-label={`${name(m.m)}: ${Math.round(m.km)} km`}>
            <span>
              <i style={{ height: `${Math.max(2, (m.km / max) * 100)}%` }} />
            </span>
            <small>{name(m.m).slice(0, 1)}</small>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---- This year against last -------------------------------------------------------------------------------------

function YearCard({ runs, today }: { runs: Run[]; today: string }) {
  const [ref, W] = useChartWidth();
  const y = parseKey(today).getFullYear();
  const lines = useMemo(() => {
    const cum = (yr: number, upto: string) => {
      const pts: number[] = [];
      let acc = 0;
      const by = new Map<string, number>();
      for (const r of runs) if (r.date.startsWith(String(yr))) by.set(r.date, (by.get(r.date) ?? 0) + r.distance / 1000);
      for (let d = `${yr}-01-01`; d <= upto && d.startsWith(String(yr)); d = addDays(d, 1)) {
        acc += by.get(d) ?? 0;
        pts.push(acc);
      }
      return pts;
    };
    return { now: cum(y, today), last: cum(y - 1, `${y - 1}-12-31`) };
  }, [runs, today, y]);
  const H = 130;
  const top = Math.max(10, ...lines.now, ...lines.last) * 1.05;
  const x = (i: number) => 4 + (i / 364) * (W - 8);
  const yy = (v: number) => 6 + (1 - v / top) * (H - 18);
  const path = (ps: number[]) => ps.map((v, i) => (i % 3 === 0 || i === ps.length - 1 ? `${i ? "L" : "M"}${x(i).toFixed(1)} ${yy(v).toFixed(1)}` : "")).join("");
  const xs = useMemo(() => Array.from({ length: 365 }, (_, i) => x(i)), [W]);
  const sc = useScrub(xs);
  const i = sc.i ?? lines.now.length - 1;
  const nowV = lines.now[Math.min(i, lines.now.length - 1)] ?? 0;
  const lastV = lines.last[i] ?? null;
  const date = addDays(`${y}-01-01`, i);
  if (!lines.now.length && !lines.last.length) return null;
  return (
    <section className="vz an-year">
      <div className="vz-row">
        <h2 className="vz-h">
          {y} vs {y - 1}
        </h2>
        {lastV != null && i < lines.now.length && <span className={"vz-chip " + (nowV >= lastV ? "good" : "warn")}>{nowV >= lastV ? `+${Math.round(nowV - lastV)} km` : `−${Math.round(lastV - nowV)} km`}</span>}
      </div>
      <div className="an-trio num">
        <span>
          <i className="ctl" />
          <small>{y}</small>
          <b>{i < lines.now.length ? Math.round(nowV) : "–"}</b>
        </span>
        <span>
          <i className="last" />
          <small>{y - 1}</small>
          <b>{lastV != null ? Math.round(lastV) : "–"}</b>
        </span>
        <span className="an-when">{sc.i != null ? `by ${day(date)}` : "km so far"}</span>
      </div>
      <div ref={ref}>
        <svg {...sc.props} className="vz-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${y}: ${Math.round(lines.now[lines.now.length - 1] ?? 0)} km`} onPointerLeave={sc.clear}>
          <path d={path(lines.last)} className="an-last" />
          <path d={path(lines.now)} className="an-ctl" />
          {sc.i != null && <line x1={x(sc.i)} x2={x(sc.i)} y1={0} y2={H - 12} className="vz-cursor" />}
          {[0, 3, 6, 9].map((m) => (
            <text key={m} x={x(diffDays(`${y}-01-01`, `${y}-${String(m + 1).padStart(2, "0")}-01`))} y={H - 1} className="vz-ax">
              {MON[m]}
            </text>
          ))}
        </svg>
      </div>
    </section>
  );
}

// ---- Efficiency: easy pace at a fixed heart rate ----------------------------------------------------------------

function EfficiencyCard({ runs, today, hrMax }: { runs: Run[]; today: string; hrMax: number }) {
  const [ref, W] = useChartWidth();
  const t = useMemo(() => aerobicTrend(runs, hrMax, today, 12), [runs, hrMax, today]);
  const pts = t.points;
  const xs = useMemo(() => pts.map((_, i) => 8 + (i / Math.max(1, pts.length - 1)) * (W - 16)), [pts, W]);
  const sc = useScrub(xs);
  if (pts.length < 3) return null;
  const H = 110;
  const lo = Math.min(...pts.map((p) => p.pace)) - 5;
  const hi = Math.max(...pts.map((p) => p.pace)) + 5;
  // Faster (lower) is higher on the chart.
  const y = (s: number) => 8 + ((s - lo) / (hi - lo)) * (H - 24);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${xs[i].toFixed(1)} ${y(p.pace).toFixed(1)}`).join("");
  const p = pts[sc.i ?? pts.length - 1];
  const d = pts[pts.length - 1].pace - pts[0].pace;
  return (
    <section className="vz an-eff">
      <div className="vz-row">
        <h2 className="vz-h">Easy pace at {t.ref} bpm</h2>
        <span className={"vz-chip " + (d <= -2 ? "good" : d >= 2 ? "warn" : "ok")}>{d <= 0 ? `${Math.round(-d)} s/km faster` : `${Math.round(d)} s/km slower`}</span>
      </div>
      <div className="vz-fit-big num">
        <b>{mmss(p.pace)}</b>
        <span>
          /km · {MON[+p.month.slice(5) - 1]} {p.month.slice(0, 4)} · {p.runs} runs
        </span>
      </div>
      <div ref={ref}>
        <svg {...sc.props} className="vz-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Pace at ${t.ref} bpm`} onPointerLeave={sc.clear}>
          <path d={line} className="an-eff-line" />
          {pts.map((q, i) => (
            <circle key={q.month} cx={xs[i]} cy={y(q.pace)} r={i === (sc.i ?? pts.length - 1) ? 6 : 3.5} className="an-eff-dot" />
          ))}
          {pts.map((q, i) => (i % 2 === 0 ? <text key={q.month} x={xs[i]} y={H - 1} textAnchor="middle" className="vz-ax">{MON[+q.month.slice(5) - 1]}</text> : null))}
        </svg>
      </div>
    </section>
  );
}
