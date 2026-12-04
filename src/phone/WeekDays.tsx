import type { ForecastDay, ForecastWeek } from "../modules/running/forecast";
import { typeOfDay } from "../modules/running/runType";
import { parseKey } from "../core/time";
import { zoneOf } from "./EffortProfile";

const DOW = ["S", "M", "T", "W", "T", "F", "S"];
const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A day's zone: what colour its marker wears. */
export function zoneOfDay(d: ForecastDay): string {
  if (d.race) return "race";
  if (typeOfDay(d.kind) === "rest" || !d.km) return d.runs.length ? "easy" : "rest";
  return zoneOf(d.text, d.kind);
}

/**
 * The week as seven equal columns: the day's letter and date, a dot in its zone colour (solid once run,
 * a ring while to come, nothing on a rest day) and its km. Today is outlined; tap a day to open it.
 */
export function WeekDays({ fw, today, sel, onDay }: { fw: ForecastWeek; today: string; sel?: string; onDay: (date: string) => void }) {
  return (
    <div className="wd" role="group" aria-label="Days of the week">
      {fw.days.map((d) => {
        const ran = d.runs.reduce((a, r) => a + r.distance / 1000, 0);
        const rest = !ran && (typeOfDay(d.kind) === "rest" || !d.km);
        const date = parseKey(d.date);
        const k = ran ? ran.toFixed(ran >= 10 ? 0 : 1) : rest ? "" : String(d.km);
        return (
          <button
            key={d.date}
            type="button"
            className={`wd-day z-${zoneOfDay(d)}` + (d.date === today ? " today" : "") + (d.date === sel ? " on" : "") + (ran ? " done" : "") + (rest ? " rest" : "") + (d.date < today && !ran && !rest ? " missed" : "")}
            onClick={() => onDay(d.date)}
            aria-label={`${DAY[date.getDay()]} ${date.getDate()}: ${rest ? "rest" : ran ? `ran ${ran.toFixed(1)} km` : `${d.km} km planned`}`}
          >
            <small>{DOW[date.getDay()]}</small>
            <b className="num">{date.getDate()}</b>
            <i aria-hidden="true" />
            <span className="num">{k}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Today: the week strip with its km so far. */
export function TodayWeek({ fw, today, onDay }: { fw: ForecastWeek; today: string; onDay: (date: string) => void }) {
  return (
    <section className="tw" aria-label="This week">
      <div className="tw-head">
        <h2>This week</h2>
        <span className="num">
          <b>{fw.actualKm.toFixed(0)}</b>
          {fw.plannedKm ? ` of ${fw.plannedKm} km` : " km"}
        </span>
      </div>
      <WeekDays fw={fw} today={today} onDay={onDay} />
    </section>
  );
}
