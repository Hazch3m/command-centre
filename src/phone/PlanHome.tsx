import { useState, type ReactNode } from "react";
import { addDays, parseKey, todayKey } from "../core/time";
import type { ForecastDay, ForecastWeek } from "../modules/running/forecast";
import { PracticeTag } from "../modules/running/PracticeTag";
import { RunCoach } from "../modules/running/RunCoach";
import { useMainRun } from "./useMainRun";
import { openRun } from "../modules/running/RunView";
import { typeOfDay } from "../modules/running/runType";
import { duration, km, pace } from "../modules/running/stats";
import { useRunningData } from "../modules/running/useRunning";
import { SendToWatch } from "../modules/watch/SendToWatch";
import { EffortProfile, SessionSegments, segmentsOf, zoneOf } from "./EffortProfile";
import { ZoneIcon } from "./icons";
import { RepaceDay } from "./RepaceDay";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { detailOf, sessionTitle, TodayBrief } from "./Today";
import { zoneOfDay } from "./WeekDays";

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Today", "Tomorrow", "Yesterday" or the weekday; then the date. */
function when(date: string, today: string): { day: string; date: string } {
  const d = parseKey(date);
  const day = date === today ? "Today" : date === addDays(today, 1) ? "Tomorrow" : date === addDays(today, -1) ? "Yesterday" : DAY[d.getDay()];
  return { day, date: `${date === today || date === addDays(today, 1) || date === addDays(today, -1) ? DAY[d.getDay()] + " " : ""}${d.getDate()} ${MON[d.getMonth()]}` };
}

/** The session's own pace, from its target: "3:42–3:46" (or null when it's by feel). */
const mainPace = (p: string | null) => /\d:\d\d(?:[–-]\d:\d\d)?/.exec(p ?? "")?.[0] ?? null;

/**
 * The chosen day, big: what it is in one word, its distance and pace, its shape and steps, and what to do with
 * it (send it to the watch). Once run: what you ran, and the coach's read of it.
 */
export function DayHero({ d, today, next, tools, fix }: { fix?: boolean; d: ForecastDay; today: string; next?: ForecastDay; tools?: ReactNode }) {
  const { plan } = useRunningData();
  const cf = useCurrentFitness();
  const lthr = cf?.lthr ?? plan?.built?.hr?.lthr ?? null;
  const [change, setChange] = useState(!!fix);
  const rest = typeOfDay(d.kind) === "rest" || !d.km;
  const zone = d.race ? "race" : rest ? (d.runs.length ? "easy" : "rest") : zoneOf(d.text, d.kind);
  const title = d.race ? d.race.name : rest ? (d.runs.length ? "Extra run" : "Rest day") : sessionTitle(d.text, d.kind);
  const w = when(d.date, today);
  const ran = d.runs;
  const rk = ran.reduce((a, r) => a + km(r.distance), 0);
  const rt = ran.reduce((a, r) => a + r.moving_time, 0);
  const hr = ran.length === 1 ? ran[0].avg_hr : null;
  const p = mainPace(d.pace);
  const segs = !rest && !d.race ? segmentsOf(d.text, plan) : [];
  const future = d.date >= todayKey();
  // Run in parts (warm-up, session, cool-down): the coach reads the session.
  const main = useMainRun(d);
  const changeRow = tools && (
    <div className="dh-change">
      <button type="button" className={"dh-change-btn" + (ran.length ? " dh-fix" : "")} aria-expanded={change} onClick={() => setChange((x) => !x)}>
        {change ? "Close" : ran.length ? "Ran something else? Fix it" : future ? "Change this day" : "Missed it? Move it"}
      </button>
      {change && tools}
    </div>
  );
  return (
    <>
      {/* On a day you've run, first: below, it sits under the whole session and the coach's review. */}
      {ran.length > 0 && changeRow}
      <article className={`dh z-${zone}` + (ran.length ? " done" : "")} aria-label={`${w.day}: ${title}`}>
        <div className="dh-top">
          <span className="dh-when">
            <b>{w.day}</b> {w.date}
          </span>
          {ran.length ? <span className="dh-badge">✓ Done</span> : !rest && <ZoneIcon zone={zone} title={title} size={20} />}
        </div>
        <h2 className="dh-title">{title}</h2>
        {ran.length ? (
          <dl className="dh-stats">
            <div>
              <dt>Distance</dt>
              <dd className="num">
                {rk.toFixed(1)}
                <small>km</small>
              </dd>
            </div>
            <div>
              <dt>Pace</dt>
              <dd className="num">
                {pace(rk * 1000, rt)}
                <small>/km</small>
              </dd>
            </div>
            {hr ? (
              <div>
                <dt>Heart rate</dt>
                <dd className="num">
                  {Math.round(hr)}
                  <small>bpm</small>
                </dd>
              </div>
            ) : (
              <div>
                <dt>Time</dt>
                <dd className="num">{duration(rt)}</dd>
              </div>
            )}
          </dl>
        ) : !rest ? (
          <dl className="dh-stats">
            <div>
              <dt>Distance</dt>
              <dd className="num">
                {d.km}
                <small>km</small>
              </dd>
            </div>
            {p ? (
              <div>
                <dt>{d.race ? "Race pace" : zone === "easy" || zone === "long" ? "Pace" : "Reps at"}</dt>
                {/* A steady run's pace is a range (easy is a band, not a number); a session's is its reps' pace. */}
                <dd className={"num" + (zone === "easy" || zone === "long" ? " dh-range" : "")}>
                  {zone === "easy" || zone === "long" ? p : p.split(/[–-]/)[0]}
                  <small>/km</small>
                </dd>
              </div>
            ) : d.pace ? (
              <div>
                <dt>Effort</dt>
                <dd className="dh-feel">{d.pace.replace(/ · .*/, "")}</dd>
              </div>
            ) : null}
            {d.strength && (
              <div>
                <dt>Strength</dt>
                <dd className="dh-feel">20 min</dd>
              </div>
            )}
          </dl>
        ) : null}
        {d.date === today && <TodayBrief />}
        {/* The session's shape, where it has one (a steady run's is a flat bar: nothing to show). */}
        {!rest && !d.race && !["easy", "long"].includes(zone) && <EffortProfile text={d.text} kind={d.kind} plan={plan} height={44} />}
        {segs.length ? (
          <SessionSegments text={d.text} plan={plan} />
        ) : !rest ? (
          <p className="dh-text">
            {d.race ? `${d.race.target ? `Aiming for ${d.race.target}.` : "Race day."}` : detailOf(d.text)}
            {!d.race && <PracticeTag text={d.text} kind={false} />}
          </p>
        ) : null}
        {p && segs.length > 0 && d.pace && /bpm/.test(d.pace) && <p className="dh-note num">Heart rate {d.pace.split(" · ").slice(1).join(" · ")}</p>}
        {!rest && /threshold/i.test(d.text) && lthr ? <p className="dh-cap">Heart rate under {lthr} is the target: if it passes {lthr}, slow down. Pace is secondary.</p> : null}
        {rest && !ran.length && (
          <p className="dh-text">
            Recovery is training too.
            {next && next.km ? ` Next: ${next.race ? next.race.name : sessionTitle(next.text, next.kind).toLowerCase()}, ${next.km} km.` : ""}
          </p>
        )}
        {!rest && !d.race && !ran.length && future && <SendToWatch date={d.date} text={d.text} compact />}
        {ran.map((r) => (
          <button key={r.id} type="button" className="dh-run" onClick={() => openRun(r.id)}>
            <span>
              {r.name}
              {r.start_local ? ` · ${r.start_local.slice(11, 16)}` : ""}
            </span>
            <span>See the run ›</span>
          </button>
        ))}
      </article>
      {main && <RunCoach id={main.id} compact />}
      <RepaceDay d={d} today={today} />
      {!ran.length && changeRow}
    </>
  );
}

/** The week as a list of its sessions: each day's colour, what it is and its km; the chosen one marked. */
export function WeekList({ fw, today, sel, onPick }: { fw: ForecastWeek; today: string; sel: string; onPick: (date: string) => void }) {
  return (
    <ol className="wl" aria-label="The week's sessions">
      {fw.days.map((d) => {
        const rest = typeOfDay(d.kind) === "rest" || !d.km;
        const ranKm = d.runs.reduce((a, r) => a + km(r.distance), 0);
        const title = d.race ? d.race.name : rest ? (ranKm ? "Extra run" : "Rest") : sessionTitle(d.text, d.kind);
        const date = parseKey(d.date);
        return (
          <li key={d.date}>
            <button
              type="button"
              className={`wl-day z-${zoneOfDay(d)}` + (d.date === sel ? " on" : "") + (d.date === today ? " today" : "") + (ranKm ? " done" : "") + (rest && !ranKm ? " rest" : "") + (d.date < today && !ranKm && !rest ? " missed" : "")}
              onClick={() => onPick(d.date)}
            >
              <span className="wl-date">
                <small>{d.date === today ? "Today" : DOW[date.getDay()]}</small>
                <b className="num">{date.getDate()}</b>
              </span>
              <span className="wl-what">
                <b>{title}</b>
                {!rest && <small className="num">{ranKm ? `Done · ${ranKm.toFixed(1)} km` : mainPace(d.pace) ? `${mainPace(d.pace)}/km` : (d.pace ?? "").replace(/ · .*/, "")}</small>}
              </span>
              <span className="wl-km num">{rest && !ranKm ? "" : `${ranKm ? ranKm.toFixed(1) : d.km} km`}</span>
              {ranKm > 0 && <span className="wl-tick" aria-label="done">✓</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
