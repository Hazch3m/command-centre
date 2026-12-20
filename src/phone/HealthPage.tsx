import { Note } from "./common";
import { useEffect, useMemo, useState } from "react";
import { useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { addDays, parseKey, useToday } from "../core/time";
import { loadHealth, syncHealth, type HealthDay } from "../modules/health/data";
import { measures, summary, type Measure, type Status } from "../modules/health/bands";
import { useScrub } from "./ProgressViz";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const WORD: Record<Status, string> = { good: "Good", watch: "Watch", bad: "Low", none: "–" };
const BETTER: Record<Measure["better"], string> = { higher: "Higher is better", lower: "Lower is better", "in range": "In the band is best" };

type Range = 30 | 182;

/** Health (phone): each measure with its good band, coloured dots and the 7-day trend, so good and bad read at a glance. */
export function HealthPage() {
  const today = useToday();
  const v = useDataVersion("health");
  const rows = useShared(`health-page:${v}`, () => loadHealth(260)).data;
  const [range, setRange] = useState<Range>(() => {
    try {
      return localStorage.getItem("cc-health-range") === "182" ? 182 : 30;
    } catch {
      return 30;
    }
  });
  useEffect(() => {
    syncHealth().catch(() => {});
  }, []);
  // Nothing in the window (the watch hasn't synced for a while): show the window up to the latest data instead.
  const lastData = rows?.reduce((a, r) => (r.hrv != null || r.rhr != null || r.sleep_secs != null ? (r.date > a ? r.date : a) : a), "") ?? "";
  const to = lastData && lastData < addDays(today, -(range - 1)) ? lastData : today;
  const from = addDays(to, -(range - 1));
  const ms = useMemo(() => (rows ? measures(rows.filter((r) => r.date <= to), from) : []), [rows, from, to]);
  if (!rows) return <div className="hp" aria-busy="true" />;
  if (!rows.length)
    return (
      <div className="hp">
        <section className="vz">
          <p className="hp-lede">No health data yet. Connect Garmin in Settings to see HRV, resting heart rate, sleep and Body Battery here.</p>
        </section>
      </div>
    );
  const s = summary(ms, today);
  const pick = (r: Range) => {
    setRange(r);
    try {
      localStorage.setItem("cc-health-range", String(r));
    } catch {
      /* private mode */
    }
  };
  return (
    <div className="hp">
      <section className={`vz hp-sum s-${s.status}`}>
        <div className="vz-row">
          <h2 className="vz-h">This morning</h2>
          <div className="pm-mode" role="tablist" aria-label="How far back">
            {([30, 182] as const).map((r) => (
              <button key={r} type="button" role="tab" aria-selected={range === r} className={range === r ? "on" : ""} onClick={() => pick(r)}>
                {r === 30 ? "30 days" : "6 months"}
              </button>
            ))}
          </div>
        </div>
        <p className="hp-line">{s.line}</p>
        {to !== today && <p className="hp-lede">Garmin's latest is from {dm(to)}: the charts show the {range === 30 ? "30 days" : "6 months"} up to it.</p>}
        <div className="hp-chips">
          {ms
            .filter((m) => m.id !== "vo2")
            .map((m) => (
              <span key={m.id} className={`hp-chip s-${m.latest && m.latest.date >= addDays(today, -1) ? m.latest.status : "none"}`}>
                {m.name.replace(" on waking", "").replace("Training readiness", "Readiness").replace("Resting heart rate", "Resting HR")}
              </span>
            ))}
        </div>
      </section>
      {ms.map((m) => (
        <MeasureCard key={m.id} m={m} from={from} to={to} today={today} />
      ))}
      <Predictions rows={rows} />
    </div>
  );
}

function MeasureCard({ m, from, to, today }: { m: Measure; from: string; to: string; today: string }) {
  const W = 340;
  const H = 120;
  const L = 26;
  const TOP = 6;
  const BASE = H - 16;
  const days = Math.max(1, (Date.parse(to) - Date.parse(from)) / 86400000);
  const x = (d: string) => L + ((Date.parse(d) - Date.parse(from)) / 86400000 / days) * (W - L - 4);
  const xs = m.points.map((p) => x(p.date));
  const scrub = useScrub(xs);
  if (!m.points.length)
    return (
      <section className="vz hp-card">
        <h2 className="vz-h">{m.name}</h2>
        <p className="hp-lede">{m.verdict}</p>
      </section>
    );
  const vals = [...m.points.map((p) => p.value), ...m.bands.flatMap((b) => [b.lo, b.hi]), ...(m.fixed ? [m.fixed.lo, m.fixed.bad] : [])];
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (m.fixed && m.id !== "sleep") hi = Math.max(hi, Math.min(m.fixed.hi, hi + (hi - lo) * 0.2));
  const pad = (hi - lo) * 0.08 || 1;
  lo -= pad;
  hi += pad;
  const y = (v: number) => BASE - ((v - lo) / (hi - lo)) * (BASE - TOP);
  const clampY = (v: number) => Math.max(TOP, Math.min(BASE, y(v)));
  const sel = scrub.i != null ? m.points[scrub.i] : m.latest!;
  const ticks = niceTicks(lo, hi, 3);
  // The bands: per day (HRV, resting HR) as a shape, or fixed lines.
  const bandPath =
    m.bands.length > 1
      ? `M${m.bands.map((b) => `${x(b.date)},${clampY(b.hi)}`).join(" L")} L${[...m.bands]
          .reverse()
          .map((b) => `${x(b.date)},${clampY(b.lo)}`)
          .join(" L")} Z`
      : null;
  const badPath =
    m.bands.length > 1
      ? m.badSide === "below"
        ? `M${m.bands.map((b) => `${x(b.date)},${clampY(b.bad)}`).join(" L")} L${x(m.bands[m.bands.length - 1].date)},${BASE} L${x(m.bands[0].date)},${BASE} Z`
        : `M${m.bands.map((b) => `${x(b.date)},${clampY(b.bad)}`).join(" L")} L${x(m.bands[m.bands.length - 1].date)},${TOP} L${x(m.bands[0].date)},${TOP} Z`
      : null;
  const fresh = m.latest && m.latest.date >= addDays(today, -1);
  return (
    <section className="vz hp-card">
      <div className="vz-row">
        <h2 className="vz-h">{m.name}</h2>
        <span className={`hp-status s-${sel.status}`}>{WORD[sel.status]}</span>
      </div>
      <div className="hp-read">
        <b className="num">{m.fmt(sel.value)}</b>
        {m.unit && <span>{m.unit}</span>}
        <small>{scrub.i != null ? dm(sel.date) : fresh ? (m.id === "rhr" || m.id === "bb" || m.id === "vo2" ? "today" : "last night") : `from ${dm(sel.date)}`}</small>
      </div>
      <p className="hp-verdict">{scrub.i != null ? "" : m.verdict}</p>
      <svg className="hp-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${m.name}, ${BETTER[m.better].toLowerCase()}; ${m.bandText}`} {...scrub.props}>
        {m.fixed && (
          <>
            <rect className="hp-bad" x={L} width={W - L - 4} y={clampY(m.fixed.bad)} height={BASE - clampY(m.fixed.bad)} />
            <rect className="hp-watch" x={L} width={W - L - 4} y={clampY(m.fixed.lo)} height={clampY(m.fixed.bad) - clampY(m.fixed.lo)} />
            <rect className="hp-good" x={L} width={W - L - 4} y={clampY(m.fixed.hi)} height={clampY(m.fixed.lo) - clampY(m.fixed.hi)} />
          </>
        )}
        {badPath && <path className="hp-bad" d={badPath} />}
        {bandPath && <path className="hp-good" d={bandPath} />}
        {ticks.map((t) => (
          <g key={t}>
            <line className="hp-grid" x1={L} x2={W - 4} y1={y(t)} y2={y(t)} />
            <text className="hp-yl" x={L - 4} y={y(t) + 3} textAnchor="end">
              {m.id === "sleep" ? t : m.fmt(t)}
            </text>
          </g>
        ))}
        {m.avg7.length > 1 && <polyline className="hp-avg" points={m.avg7.map((p) => `${x(p.date)},${y(p.value)}`).join(" ")} />}
        {m.id === "vo2" && <polyline className="hp-avg" points={m.points.map((p) => `${x(p.date)},${y(p.value)}`).join(" ")} />}
        {m.id !== "vo2" &&
          m.points.map((p, i) => <circle key={p.date} className={`hp-dot s-${p.status}`} cx={xs[i]} cy={y(p.value)} r={m.points.length > 60 ? 2.2 : 3.2} />)}
        <circle className="hp-sel" cx={x(sel.date)} cy={y(sel.value)} r="5" />
        {monthTicks(from, to).map((d) => (
          <text key={d} className="hp-xl" x={x(d)} y={H - 2}>
            {(Date.parse(to) - Date.parse(from)) / 86400000 > 60 ? MON[parseKey(d).getMonth()] : dm(d)}
          </text>
        ))}
      </svg>
      <p className="hp-key">
        <span className="hp-k-good" /> {m.bandText}
        <span className="hp-sep" />
        {BETTER[m.better]}
      </p>
    </section>
  );
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const span = hi - lo;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(Math.round(t * 100) / 100);
  return out;
}

/** Labels along the bottom: months over a long range, weekly dates over 30 days. */
function monthTicks(from: string, to: string): string[] {
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  const out: string[] = [];
  if (days > 60) {
    for (let d = from; d <= to; d = addDays(d, 1)) if (d.slice(8) === "01" && (Date.parse(to) - Date.parse(d)) / 86400000 > 6) out.push(d);
  } else for (let k = 0; k * 10 < days - 4; k++) out.push(addDays(from, k * 10));
  return out;
}

function Predictions({ rows }: { rows: HealthDay[] }) {
  const ps = rows.filter((r) => r.pred_5k != null);
  const last = ps[ps.length - 1];
  const first = ps.find((r) => r.date >= addDays(last?.date ?? "", -90)) ?? ps[0];
  if (!last) return null;
  const t = (s: number | null) => {
    if (s == null) return "–";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = Math.round(s % 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${m}:${String(ss).padStart(2, "0")}`;
  };
  const rowsOut: [string, keyof HealthDay][] = [
    ["5k", "pred_5k"],
    ["10k", "pred_10k"],
    ["Half", "pred_half"],
    ["Marathon", "pred_marathon"],
  ];
  return (
    <section className="vz">
      <h2 className="vz-h">Garmin's race predictions</h2>
      <table className="hs-table">
        <thead>
          <tr>
            <th />
            <th>Now</th>
            <th>{dm(first.date)}</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {rowsOut.map(([name, k]) => {
            const a = first[k] as number | null;
            const b = last[k] as number | null;
            const ch = a != null && b != null ? b - a : null;
            return (
              <tr key={name}>
                <th>{name}</th>
                <td>{t(b)}</td>
                <td>{t(a)}</td>
                <td className={ch == null ? "" : ch < 0 ? "hp-faster" : ch > 0 ? "hp-slower" : ""}>{ch == null || first === last ? "–" : `${ch < 0 ? "−" : "+"}${t(Math.abs(ch))}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Note>Garmin's own estimates; your plan's predictions are on Progress. Faster is green.</Note>
    </section>
  );
}
