import { useMemo } from "react";
import { addDays, diffDays, useToday } from "../core/time";
import { forecastWeek, type ForecastDay } from "../modules/running/forecast";
import { mondayOf, type Plan } from "../modules/running/plan";
import { fmtTime } from "../modules/running/pbs";
import { useMainRun } from "./useMainRun";
import { RunCoach } from "../modules/running/RunCoach";
import { openRun } from "../modules/running/RunView";
import { typeOfDay } from "../modules/running/runType";
import { km, pace } from "../modules/running/stats";
import { goalRace } from "../modules/running/status";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { useWeatherBrief } from "../modules/weather";
import { SendToWatch } from "../modules/watch/SendToWatch";
import { useStatus } from "./Cockpit";
import { usePhoneNav, useReadiness } from "./common";
import { zoneOf } from "./EffortProfile";
import { ZoneIcon } from "./icons";
import { RepaceDay } from "./RepaceDay";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { sessionTitle } from "./Today";
import { openPlanDay } from "./WeekAhead";
import { WeekDays } from "./WeekDays";
import { useReadiness as useRaceReadiness } from "../modules/running/ReadinessCard";

const mainPace = (p: string | null) => /\d:\d\d(?:[–-]\d:\d\d)?/.exec(p ?? "")?.[0] ?? null;

/**
 * Today as a dashboard: today's run as one tile (the full session is on the Plan), the week, the race,
 * fitness, recovery, the weather and your last run, each a tile you can tap through.
 */
export function TodayDash({ plan }: { plan: Plan }) {
  const today = useToday();
  const nav = usePhoneNav();
  const { runs = [] } = useRunningData();
  const overrides = useOverrides();
  const fw = useMemo(() => forecastWeek(plan, mondayOf(today), runs, overrides), [plan, today, runs, overrides]);
  const d = fw.days.find((x) => x.date === today);
  const next = fw.days.find((x) => x.date === addDays(today, 1)) ?? forecastWeek(plan, addDays(mondayOf(today), 7), runs, overrides).days[0];
  return (
    <div className="dash">
      {d && <SessionTile d={d} next={next} today={today} onOpen={() => openPlanDay(nav, today)} />}
      <section className="dash-t dash-week" aria-label="This week">
        <button type="button" className="dash-head" onClick={() => nav.setTab("training")}>
          <span>This week</span>
          <b className="num">
            {fw.actualKm.toFixed(0)}
            <small>{fw.plannedKm ? ` / ${fw.plannedKm} km` : " km"}</small>
          </b>
        </button>
        {fw.plannedKm ? (
          <span className="dash-meter" aria-hidden="true">
            <i style={{ width: `${Math.min(100, (fw.actualKm / fw.plannedKm) * 100)}%` }} />
          </span>
        ) : null}
        <WeekDays fw={fw} today={today} onDay={(x) => openPlanDay(nav, x)} />
      </section>
      <div className="dash-grid">
        <RaceTile plan={plan} today={today} />
        <FitnessTile />
        <RecoveryTile />
        <WeatherTile />
      </div>
      <LastRunTile today={today} />
    </div>
  );
}

/** Today's run, small: what it is, its km and pace, send it to the watch; once run, what you ran and the coach's headline. */
function SessionTile({ d, next, today, onOpen }: { d: ForecastDay; next?: ForecastDay; today: string; onOpen: () => void }) {
  const rest = typeOfDay(d.kind) === "rest" || !d.km;
  const ran = d.runs;
  const zone = d.race ? "race" : rest ? (ran.length ? "easy" : "rest") : zoneOf(d.text, d.kind);
  const title = d.race ? d.race.name : rest ? (ran.length ? "Extra run" : "Rest day") : sessionTitle(d.text, d.kind);
  const rk = ran.reduce((a, r) => a + km(r.distance), 0);
  const rt = ran.reduce((a, r) => a + r.moving_time, 0);
  const p = mainPace(d.pace);
  // The coach reads the session itself when the day was run in parts, not the cool-down after it.
  const last = useMainRun(d);
  const lthr = useCurrentFitness()?.lthr ?? null;
  return (
    <>
      <section className={`dash-session z-${zone}` + (ran.length ? " done" : "")} aria-label={`Today: ${title}`}>
        <button type="button" className="dash-session-main" onClick={onOpen}>
          <span className="dash-badge" aria-hidden="true">
            {ran.length ? "✓" : <ZoneIcon zone={zone} title={title} size={22} />}
          </span>
          <span className="dash-session-what">
            <small>{ran.length ? "Today · done" : "Today"}</small>
            <b>{title}</b>
            <span className="num">
              {ran.length
                ? `${rk.toFixed(1)} km · ${pace(rk * 1000, rt)}/km${ran.length === 1 && ran[0].avg_hr ? ` · ${Math.round(ran[0].avg_hr)} bpm` : ""}`
                : rest
                  ? next && next.km
                    ? `Tomorrow: ${next.race ? next.race.name : sessionTitle(next.text, next.kind).toLowerCase()}, ${next.km} km`
                    : "Recovery is training too"
                  : `${d.km} km${p ? ` · ${p}/km` : ""}`}
            </span>
          </span>
          <span className="dash-chev" aria-hidden="true">
            ›
          </span>
        </button>
        {!rest && !ran.length && /threshold/i.test(d.text) && lthr ? <p className="dash-cap">Heart rate under {lthr} is the target; pace is secondary.</p> : null}
        {!rest && !d.race && !ran.length && d.date >= today && <SendToWatch date={d.date} text={d.text} compact />}
        {last && <RunCoach id={last.id} line onOpen={() => openRun(last.id)} />}
      </section>
      <RepaceDay d={d} today={today} />
    </>
  );
}

/** The goal race: days to go and the time you're on course for. */
function RaceTile({ plan, today }: { plan: Plan; today: string }) {
  const nav = usePhoneNav();
  const race = goalRace(plan, today);
  const r = useRaceReadiness(plan, race);
  if (!race) return null;
  const days = diffDays(today, race.date!);
  return (
    <button type="button" className="dash-t dash-race" onClick={() => nav.setTab("stats")}>
      <small>{race.name}</small>
      <b className="num">{days}</b>
      <span>{days === 1 ? "day to go" : "days to go"}</span>
      {r?.predicted ? <em className="num">≈ {fmtTime(r.predicted)}</em> : null}
    </button>
  );
}

/** Fitness: the number, its change and a little line of the last weeks. */
function FitnessTile() {
  const s = useStatus();
  const nav = usePhoneNav();
  const pts = useMemo(() => (s?.f.weekly ?? []).filter((w) => w.smooth != null).slice(-12).map((w) => w.smooth!), [s?.f]);
  if (!s?.fitness) return null;
  const lo = Math.min(...pts) - 0.3;
  const hi = Math.max(...pts) + 0.3;
  const line = pts.map((v, i) => `${i ? "L" : "M"}${((i / Math.max(1, pts.length - 1)) * 100).toFixed(1)} ${(30 - ((v - lo) / Math.max(0.1, hi - lo)) * 28).toFixed(1)}`).join("");
  const ch = s.fitness.change;
  return (
    <button type="button" className="dash-t dash-fit" onClick={() => nav.setTab("stats")}>
      <small>Fitness</small>
      <b className="num">{s.fitness.value.toFixed(1)}</b>
      <span className={"num " + (ch == null ? "" : ch >= 0.05 ? "up" : ch <= -0.05 ? "down" : "")}>{ch == null ? "VDOT" : `${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(1)} in 4 wk`}</span>
      {pts.length > 2 && (
        <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="dash-spark" aria-hidden="true">
          <path d={line} />
        </svg>
      )}
    </button>
  );
}

/** Recovery: one word, coloured, and why. */
function RecoveryTile() {
  const s = useStatus();
  const nav = usePhoneNav();
  const rd = useReadiness(useToday());
  if (!s) return null;
  return (
    <button type="button" className={"dash-t dash-rec ck-" + s.fresh.tone} onClick={() => nav.push("health")}>
      <small>Recovery</small>
      <b>{s.fresh.label}</b>
      <span>{rd ? `Readiness ${rd.score}` : s.fresh.short}</span>
    </button>
  );
}

/** The weather now and the best time to run. */
function WeatherTile() {
  const w = useWeatherBrief();
  const nav = usePhoneNav();
  if (!w) return null;
  return (
    <button type="button" className="dash-t dash-wx" onClick={() => nav.push("weather")}>
      <small>Weather</small>
      <b className="num">
        {w.icon} {w.temp}°
      </b>
      <span>{w.best ? `Best ${w.best}` : w.text}</span>
    </button>
  );
}

/** Your last run before today: one row. */
function LastRunTile({ today }: { today: string }) {
  const { runs = [] } = useRunningData();
  const last = useMemo(() => [...runs].filter((r) => r.date < today).sort((a, b) => (a.start_local < b.start_local ? 1 : -1))[0], [runs, today]);
  if (!last) return null;
  const when = last.date === addDays(today, -1) ? "Yesterday" : new Date(last.date + "T12:00").toLocaleDateString("en-GB", { weekday: "long" });
  return (
    <button type="button" className="dash-t dash-last" onClick={() => openRun(last.id)}>
      <span>
        <small>Last run · {when}</small>
        <b>{last.name}</b>
      </span>
      <span className="num">
        <b>{km(last.distance).toFixed(1)}</b> km · {pace(last.distance, last.moving_time)}/km
      </span>
    </button>
  );
}
