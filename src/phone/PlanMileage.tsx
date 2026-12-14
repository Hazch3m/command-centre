import { useMemo, useState } from "react";
import { addDays, parseKey, useToday } from "../core/time";
import { forecastWeek } from "../modules/running/forecast";
import { mondayOf, type Plan } from "../modules/running/plan";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { useScrub } from "./ProgressViz";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const phaseName = (p: string) => p.replace(/\s*\(.*\)\s*$/, "");

/** A phase's colour, from what it is for. */
function phaseZone(p: string): string {
  if (/taper/i.test(p)) return "threshold";
  if (/recover|rest|rebuild/i.test(p)) return "easy";
  if (/vo2|speed|sharpen/i.test(p)) return "vo2";
  if (/specific|race|marathon|half/i.test(p)) return "race";
  return "long";
}

type Mode = "ran" | "plan";
const MODE_KEY = "cc-pm-mode";
const RAN_WEEKS = 16;

interface Wk {
  m: string;
  planned: number;
  done: number;
  phase: string;
  race: string | null;
  n: string | number | null;
}

/**
 * Weekly mileage on Plan › Plan, the whole width, no sideways scrolling. Two views:
 *  - Ran: what you ran, the last 16 weeks to this one;
 *  - With plan: the plan start to race day, what you ran against what the plan asked (as it was then), and the
 *    plan's km ahead, its phases under the bars and the races flagged.
 * Drag across the bars to read a week; open it to see its days.
 */
export function PlanMileage({ plan, first, last, onOpen }: { plan: Plan; first: string; last: string; onOpen: (monday: string) => void }) {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const overrides = useOverrides();
  const thisMonday = mondayOf(today);
  const [mode, setModeState] = useState<Mode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === "plan" ? "plan" : "ran";
    } catch {
      return "ran";
    }
  });
  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* private mode */
    }
  };

  const weeks = useMemo(() => {
    const from = mode === "ran" ? addDays(thisMonday, -7 * (RAN_WEEKS - 1)) : first < addDays(thisMonday, -7 * 12) ? first : addDays(thisMonday, -7 * 12);
    const to = mode === "ran" ? thisMonday : last;
    const out: Wk[] = [];
    for (let m = from; m <= to; m = addDays(m, 7)) {
      const w = forecastWeek(plan, m, runs, overrides);
      out.push({ m, planned: w.plannedKm ?? 0, done: w.actualKm, phase: w.week ? phaseName(w.week.phase) : "", race: w.days.find((x) => x.race)?.race?.name ?? null, n: w.week?.week ?? null });
    }
    return out;
  }, [plan, first, last, runs, overrides, mode, thisMonday]);

  const W = 340;
  const H = 150;
  const TOP = 14;
  const BASE = H - 10;
  const L = 22; // room for the km labels on the left
  const n = weeks.length;
  const bw = (W - L) / Math.max(1, n);
  const xs = weeks.map((_, k) => L + k * bw + bw / 2);
  const scrub = useScrub(xs);
  if (!n) return null;

  const max = Math.max(10, ...weeks.map((w) => Math.max(mode === "plan" ? w.planned : 0, w.done)));
  const step = max > 120 ? 50 : max > 60 ? 25 : 10;
  const top = Math.ceil((max * 1.05) / step) * step;
  const y = (km: number) => BASE - (km / top) * (BASE - TOP);
  const nowIdx = weeks.findIndex((w) => w.m === thisMonday);
  const sel = scrub.i ?? (nowIdx >= 0 ? nowIdx : n - 1);
  const w = weeks[Math.min(sel, n - 1)];
  const past = w.m < thisMonday;
  const now = w.m === thisMonday;
  const barW = Math.max(2, Math.min(18, bw * 0.7));
  const done = weeks.filter((x) => x.m < thisMonday);
  const avg4 = done.slice(-4).reduce((a, x) => a + x.done, 0) / Math.max(1, Math.min(4, done.length));
  const monthEvery = bw * 4.3 < 26 ? 2 : 1;

  return (
    <section className="vz pm">
      <div className="vz-row">
        <h2 className="vz-h">Weekly mileage</h2>
        <div className="pm-mode" role="tablist" aria-label="What the chart shows">
          {(["ran", "plan"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => (setMode(m), scrub.clear())}>
              {m === "ran" ? "Ran" : "With plan"}
            </button>
          ))}
        </div>
      </div>
      <div className="pm-read">
        <div className="vz-fit-big num">
          <b>{Math.round(past || now ? w.done : w.planned)}</b>
          <span>{past || now ? (mode === "plan" && w.planned ? `of ${Math.round(w.planned)} km` : "km") : "km planned"}</span>
        </div>
        <div className="pm-meta">
          <b>{now ? "This week" : `${mode === "plan" && w.n ? `Week ${w.n} · ` : ""}${day(w.m)}`}</b>
          {mode === "plan" ? (
            <span className={`pm-phase z-${phaseZone(w.phase)}`}>{w.race ? `⚑ ${w.race}` : w.phase || "Before the plan"}</span>
          ) : (
            <span className="pm-sub num">{Math.round(avg4)} km a week, last 4</span>
          )}
        </div>
      </div>
      <svg className={`pm-svg pm-m-${mode}`} viewBox={`0 0 ${W} ${H + 16}`} role="img" aria-label={mode === "ran" ? `Weekly km, last ${RAN_WEEKS} weeks` : `Weekly km against the plan, to ${day(last)}`} {...scrub.props}>
        <rect className="pm-sel" x={L + sel * bw} y={TOP - 8} width={bw} height={BASE - TOP + 8} rx="3" />
        {Array.from({ length: Math.floor((top - 1) / step) + 1 }, (_, k) => k * step).map((g) => (
          <g key={g}>
            <line className={g ? "pm-grid" : "pm-axis"} x1={L} x2={W} y1={y(g)} y2={y(g)} />
            {g > 0 && (
              <text className="pm-gl" x={L - 4} y={y(g) + 3} textAnchor="end">
                {g}
              </text>
            )}
          </g>
        ))}
        {mode === "plan" && nowIdx > 0 && <line className="pm-today" x1={L + nowIdx * bw} x2={L + nowIdx * bw} y1={TOP - 6} y2={BASE} />}
        {weeks.map((x, k) => {
          const cx = xs[k];
          const fut = x.m > thisMonday;
          const cur = x.m === thisMonday;
          const firstOfMonth = k === 0 || parseKey(x.m).getMonth() !== parseKey(weeks[k - 1].m).getMonth();
          const hit = x.planned > 0 && x.done >= x.planned * 0.9;
          return (
            <g key={x.m} className={(k === sel ? "on " : "") + (cur ? "now " : "") + (fut ? "fut " : "") + (hit ? "hit" : "")}>
              {mode === "plan" && fut && x.planned > 0 && <rect className="pm-fut" x={cx - barW / 2} y={y(x.planned)} width={barW} height={BASE - y(x.planned)} rx={Math.min(3, barW / 2)} />}
              {!fut && x.done > 0 && <rect className="pm-ran" x={cx - barW / 2} y={y(x.done)} width={barW} height={BASE - y(x.done)} rx={Math.min(3, barW / 2)} />}
              {mode === "plan" && !fut && x.planned > 0 && <line className="pm-cap" x1={cx - barW / 2 - 1} x2={cx + barW / 2 + 1} y1={y(x.planned)} y2={y(x.planned)} />}
              {mode === "plan" && x.phase && <rect className={`pm-band z-${phaseZone(x.phase)}`} x={L + k * bw + 0.5} y={BASE + 3} width={Math.max(1, bw - 1)} height="4" />}
              {mode === "plan" && x.race && <path className="pm-race" d={`M${cx} ${y(Math.max(x.planned, x.done)) - 3} l-3.5 -6 h7 z`} />}
              {firstOfMonth && k % monthEvery === 0 && !(k === 0 && weeks.slice(1, 3).some((v) => parseKey(v.m).getMonth() !== parseKey(x.m).getMonth())) && (
                <text className="pm-x" x={L + k * bw + 1} y={H + 13}>
                  {bw * 4.3 < 26 ? MON[parseKey(x.m).getMonth()][0] : MON[parseKey(x.m).getMonth()]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="pm-foot">
        <span className="vz-legend">
          <span>
            <i className="pm-k-done" /> Ran
          </span>
          {mode === "plan" && (
            <>
              <span>
                <i className="pm-k-cap" /> Planned
              </span>
              <span>
                <i className="pm-k-plan" /> Ahead
              </span>
            </>
          )}
        </span>
        <button type="button" className="pm-open" onClick={() => onOpen(w.m)}>
          Open week ›
        </button>
      </div>
    </section>
  );
}
