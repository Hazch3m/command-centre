import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, parseKey, useToday } from "../core/time";
import { forecastWeek } from "../modules/running/forecast";
import { mondayOf, type Plan } from "../modules/running/plan";
import { useOverrides, useRunningData } from "../modules/running/useRunning";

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

/**
 * The plan as weekly mileage, start to race day: what you ran (solid) against what the plan asked (outline),
 * then the plan's km ahead (lighter), the phases as a band under the bars and the races flagged. Tap a week to
 * read it; open it to see its days.
 */
export function PlanMileage({ plan, first, last, onOpen }: { plan: Plan; first: string; last: string; onOpen: (monday: string) => void }) {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const overrides = useOverrides();
  const thisMonday = mondayOf(today);
  const start = useMemo(() => {
    // At least 12 weeks of what you've run (before the plan too), at most 26.
    const back = addDays(thisMonday, -7 * 12);
    const most = addDays(thisMonday, -7 * 26);
    return first < back ? (first > most ? first : most) : back;
  }, [first, thisMonday]);
  const weeks = useMemo(() => {
    const out: { m: string; planned: number; done: number; phase: string; race: string | null; n: string | number | null }[] = [];
    for (let m = start; m <= last; m = addDays(m, 7)) {
      const w = forecastWeek(plan, m, runs, overrides);
      out.push({ m, planned: w.plannedKm ?? 0, done: w.actualKm, phase: w.week ? phaseName(w.week.phase) : "", race: w.days.find((x) => x.race)?.race?.name ?? null, n: w.week?.week ?? null });
    }
    return out;
  }, [plan, start, last, runs, overrides]);
  const nowIdx = Math.max(0, weeks.findIndex((w) => w.m === thisMonday));
  const [on, setOn] = useState(nowIdx);
  const scroller = useRef<HTMLDivElement | null>(null);
  // Open on this week, a little in from the left so the weeks just run show too.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, nowIdx * 22 - el.clientWidth * 0.3);
  }, [nowIdx]);
  if (!weeks.length) return null;
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.planned, w.done)));
  const peak = weeks.reduce((a, w) => (w.planned > a.planned ? w : a), weeks[0]);
  const w = weeks[Math.min(on, weeks.length - 1)];
  const past = w.m < thisMonday;
  const now = w.m === thisMonday;
  const H = 170;
  return (
    <section className="vz pm">
      <div className="vz-row">
        <h2 className="vz-h">Weekly mileage</h2>
        <span className="vz-chip ok num">
          Peak {Math.round(peak.planned)} km · {day(peak.m)}
        </span>
      </div>
      <div className="pm-read">
        <div className="vz-fit-big num">
          <b>{Math.round(past || now ? w.done : w.planned)}</b>
          <span>{past || now ? (w.planned ? `of ${Math.round(w.planned)} km` : "km") : "km planned"}</span>
        </div>
        <div className="pm-meta">
          <b>{now ? "This week" : `${w.n ? `Week ${w.n} · ` : ""}${day(w.m)}`}</b>
          <span className={`pm-phase z-${phaseZone(w.phase)}`}>{w.race ? `⚑ ${w.race}` : w.phase || "Before the plan"}</span>
        </div>
      </div>
      <div className="pm-scroll" ref={scroller} data-noswipe>
        <div className="pm-chart" style={{ width: `${weeks.length * 22 + 8}px`, height: `${H + 34}px` }}>
          {weeks.map((x, k) => {
            const fut = x.m > thisMonday;
            const cur = x.m === thisMonday;
            const first = k === 0 || parseKey(x.m).getMonth() !== parseKey(weeks[k - 1].m).getMonth();
            return (
              <button
                key={x.m}
                type="button"
                className={"pm-week" + (fut ? " fut" : "") + (cur ? " now" : "") + (k === on ? " on" : "") + (x.planned && x.done >= x.planned * 0.9 ? " hit" : "")}
                style={{ left: `${k * 22 + 4}px`, height: `${H}px` }}
                onClick={() => setOn(k)}
                aria-label={`${day(x.m)}: ${fut ? `${Math.round(x.planned)} km planned` : `${Math.round(x.done)} of ${Math.round(x.planned)} km`}`}
              >
                {x.race && <b className="pm-flag">⚑</b>}
                {x.planned > 0 && <i className="pm-plan" style={{ height: `${(x.planned / max) * (H - 18)}px` }} />}
                {!fut && <i className="pm-done" style={{ height: `${Math.max(2, (x.done / max) * (H - 18))}px` }} />}
                <i className={`pm-band z-${phaseZone(x.phase)}`} />
                {first && <small className="pm-mon">{MON[parseKey(x.m).getMonth()]}</small>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="pm-foot">
        <span className="vz-legend">
          <span>
            <i className="pm-k-done" /> Ran
          </span>
          <span>
            <i className="pm-k-plan" /> Planned
          </span>
        </span>
        <button type="button" className="pm-open" onClick={() => onOpen(w.m)}>
          Open {now ? "this week" : "week"} ›
        </button>
      </div>
    </section>
  );
}
