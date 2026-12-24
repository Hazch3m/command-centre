import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useSwipe } from "./swipe";
import { addDays, parseKey } from "../core/time";
import { forecastWeek, type ForecastDay, type ForecastWeek } from "../modules/running/forecast";
import { mondayOf, type Plan } from "../modules/running/plan";
import { loadDetails, type Run, type RunDetail } from "../modules/running/strava";
import { ranEasyInstead } from "../modules/running/fixDay";
import { paceRange } from "../modules/running/pace";
import { useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { typeOfDay } from "../modules/running/runType";
import { km } from "../modules/running/stats";
import { sessionTitle } from "./Today";
import { zoneOfDay } from "./WeekDays";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const phaseName = (p: string) => p.replace(/\s*\(.*\)\s*$/, "").replace(/^Recovery and /, "");

/** "Threshold: 4 × 8 min at …" → "4 × 8 min"; "25 min T at …" → "25 min"; long runs → "". */
export function shapeOf(text: string): string {
  const reps = /(\d+\s*(?:sets of \d+\s*)?×\s*[\d.:]+\s*(?:km|min|m|s)\b)/i.exec(text);
  if (reps) return reps[1].replace(/\s+/g, " ").replace("sets of ", "× ");
  const t = /(\d+)\s*min\s+T\b/.exec(text);
  if (t) return `${t[1]} min`;
  const steady = /(\d+)\s*km\s+(steady|at MP)/i.exec(text);
  if (steady) return `${steady[1]} km ${steady[2] === "steady" ? "steady" : "at MP"}`;
  const mp = /last (\d+) at MP/i.exec(text);
  if (mp) return `last ${mp[1]} at MP`;
  return "";
}

const paceOf = (p: string | null) => /\d:\d\d(?:[–-]\d:\d\d)?/.exec(p ?? "")?.[0] ?? null;

function DayRow({ d, today, off, onOpen }: { d: ForecastDay; today: string; off: boolean; onOpen: () => void }) {
  const rest = typeOfDay(d.kind) === "rest" || !d.km;
  const ranKm = d.runs.reduce((a, r) => a + km(r.distance), 0);
  const title = d.race ? d.race.name : rest ? (ranKm ? "Extra run" : "Rest") : sessionTitle(d.text, d.kind);
  const steady = ["Easy run", "Recovery run"].includes(title);
  const shape = rest || d.race ? "" : steady ? (/strides/i.test(d.text) ? "+ strides" : "") : shapeOf(d.text);
  const session = !rest && !d.race && !steady && title !== "Long run";
  const p = session || (title === "Long run" && shape) ? paceOf(d.pace) : null;
  const missed = d.date < today && !ranKm && !rest;
  const date = parseKey(d.date);
  return (
    <li>
      <button
        type="button"
        data-day={d.date}
        className={`pw-day z-${zoneOfDay(d)}` + (d.date === today ? " today" : "") + (ranKm ? " done" : "") + (rest && !ranKm ? " rest" : "") + (missed ? " missed" : "") + (session ? " key" : "")}
        onClick={onOpen}
      >
        <span className="pw-date">
          <small>{d.date === today ? "Today" : DOW[date.getDay()]}</small>
          <b className="num">{date.getDate()}</b>
        </span>
        <span className="pw-what">
          <b>
            {title}
            {shape && <span> {shape}</span>}
          </b>
          {p && !ranKm && <small className="num">{p}/km</small>}
          {off && <small className="pw-off">Ran easy instead · fix</small>}
        </span>
        <span className="pw-km num">{rest && !ranKm ? "" : ranKm ? ranKm.toFixed(1) : d.km}</span>
        <span className="pw-mark" aria-hidden="true">
          {ranKm ? "✓" : "›"}
        </span>
      </button>
    </li>
  );
}

function WeekCard({ fw, today, thisMonday, onOpen, footer, easyPace }: { easyPace: string | null; fw: ForecastWeek; today: string; thisMonday: string; onOpen: (d: string) => void; footer?: ReactNode }) {
  const off = Math.round((parseKey(fw.monday).getTime() - parseKey(thisMonday).getTime()) / (7 * 86400000));
  const name = off === 0 ? "This week" : off === 1 ? "Next week" : off === -1 ? "Last week" : fw.week ? `Week ${fw.week.week}` : dm(fw.monday);
  const end = addDays(fw.monday, 6);
  const range = parseKey(fw.monday).getMonth() === parseKey(end).getMonth() ? `${parseKey(fw.monday).getDate()}–${dm(end)}` : `${dm(fw.monday)} – ${dm(end)}`;
  const v = useDataVersion("running");
  const easyR = paceRange(easyPace);
  const easyMid = easyR ? (easyR[0] + easyR[1]) / 2 : null;
  const live = fw.monday <= today && !fw.week?.frozen;
  const details = useShared(live ? `details-from:${addDays(fw.monday, -1)}:${v}` : "details-none", () => (live ? loadDetails(addDays(fw.monday, -1)) : Promise.resolve(new Map<string, RunDetail>()))).data;
  const started = fw.monday <= today;
  const hasDays = !!fw.week || fw.days.some((d) => d.km || d.runs.length || d.race);
  return (
    <section className={"pw" + (off === 0 ? " now" : "") + (off < 0 ? " past" : "")} aria-label={`${name}, ${range}`} data-week={fw.monday}>
      <header className="pw-head">
        <div>
          <h2>{name}</h2>
          <span>
            {range}
            {fw.week && off >= -1 && off <= 1 ? ` · week ${fw.week.week}` : ""}
          </span>
        </div>
        {(fw.plannedKm || fw.actualKm > 0) && (
          <span className="pw-total num">
            {started ? (
              <>
                <b>{Math.round(fw.actualKm)}</b>
                {fw.plannedKm ? ` / ${fw.plannedKm}` : ""} km
              </>
            ) : (
              <>
                <b>{fw.plannedKm}</b> km
              </>
            )}
          </span>
        )}
      </header>
      {started && fw.plannedKm ? (
        <span className="pw-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(100, (fw.actualKm / fw.plannedKm) * 100)}%` }} />
        </span>
      ) : null}
      {hasDays ? (
        <ol className="pw-days">
          {fw.days.map((d) => (
            <DayRow key={d.date} d={d} today={today} off={live && !!details && ranEasyInstead({ ...d, race: !!d.race }, details, easyMid)} onOpen={() => onOpen(d.date)} />
          ))}
        </ol>
      ) : fw.block ? (
        <p className="pw-block">{fw.block.key}</p>
      ) : (
        <p className="pw-block">No plan this week.</p>
      )}
      {footer}
    </section>
  );
}

/** One week in the strip: its date, a bar per day (height by km, colour by session) and the week's km. */
function Chip({ fw, today, thisMonday, on, onPick, maxKm }: { fw: ForecastWeek; today: string; thisMonday: string; on: boolean; onPick: () => void; maxKm: number }) {
  const off = Math.round((parseKey(fw.monday).getTime() - parseKey(thisMonday).getTime()) / (7 * 86400000));
  const started = fw.monday <= today;
  const total = started ? Math.round(fw.actualKm) : fw.plannedKm;
  return (
    <button type="button" className={"pw-chip" + (on ? " on" : "") + (off === 0 ? " now" : "") + (off < 0 ? " past" : "")} aria-pressed={on} aria-label={`Week of ${dm(fw.monday)}${total ? `, ${total} km` : ""}`} onClick={onPick} data-chip={fw.monday}>
      <small>{off === 0 ? "This week" : dm(fw.monday)}</small>
      <span className="pw-bars" aria-hidden="true">
        {fw.days.map((d) => {
          const ran = d.runs.reduce((a, r) => a + km(r.distance), 0);
          const k = ran || (typeOfDay(d.kind) === "rest" ? 0 : (d.km ?? 0));
          return <i key={d.date} className={`z-${zoneOfDay(d)}` + (ran ? " ran" : d.date < today && k ? " miss" : "")} style={{ height: k ? `${Math.max(12, Math.min(100, (k / maxKm) * 100))}%` : undefined }} />;
        })}
      </span>
      <b className="num">{total || "–"}</b>
    </button>
  );
}

/**
 * Plan › Week: a strip of weeks to scroll sideways (the whole plan, its shape at a glance), and the chosen week
 * below, each day one line (what, the session's shape, its pace, its km). Swipe the week to move on; tap a day to
 * open it in a sheet.
 */
export function PlanWeek(p: {
  plan: Plan;
  runs: Run[];
  overrides?: Map<string, string>;
  today: string;
  first: string;
  last: string;
  monday: string;
  setMonday: (m: string) => void;
  onOpen: (d: string) => void;
  footer?: (fw: ForecastWeek) => ReactNode;
}) {
  const thisMonday = mondayOf(p.today);
  const weeks = useMemo(() => {
    const out: ForecastWeek[] = [];
    for (let m = p.first; m <= p.last; m = addDays(m, 7)) out.push(forecastWeek(p.plan, m, p.runs, p.overrides));
    return out;
  }, [p.plan, p.runs, p.overrides, p.first, p.last]);
  const maxKm = useMemo(() => Math.max(20, ...weeks.flatMap((w) => w.days.map((d) => Math.max(d.km ?? 0, d.actualKm)))), [weeks]);
  const fw = weeks.find((w) => w.monday === p.monday) ?? forecastWeek(p.plan, p.monday, p.runs, p.overrides);
  const strip = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // Keep the chosen week in the middle of the strip: already there when the page opens, gliding after that.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const box = strip.current;
    const el = box?.querySelector<HTMLElement>(`[data-chip="${p.monday}"]`);
    if (!box || !el) return;
    const a = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    box.scrollTo({ left: box.scrollLeft + a.left - b.left - (b.width - a.width) / 2, behavior: placed.current ? "smooth" : ("instant" as ScrollBehavior) });
    placed.current = true;
  }, [p.monday, p.first]);
  const can = (d: 1 | -1) => {
    const m = addDays(p.monday, 7 * d);
    return m >= p.first && m <= p.last;
  };
  useSwipe(card, (d) => can(d) && p.setMonday(addDays(p.monday, 7 * d)), can);
  const phase = fw.week ? phaseName(fw.week.phase) : null;
  return (
    <div className="pws">
      <div className="pw-strip" ref={strip} data-noswipe role="group" aria-label="Weeks of the plan">
        {weeks.map((w) => (
          <Chip key={w.monday} fw={w} today={p.today} thisMonday={thisMonday} on={w.monday === p.monday} onPick={() => p.setMonday(w.monday)} maxKm={maxKm} />
        ))}
      </div>
      {(phase || p.monday !== thisMonday) && (
        <div className="pw-nav">
          {phase ? <span className="pw-phase">{phase}</span> : <span />}
          {p.monday !== thisMonday && (
            <button type="button" className="pw-back" onClick={() => p.setMonday(thisMonday)}>
              This week
            </button>
          )}
        </div>
      )}
      <div ref={card} data-noswipe>
        <WeekCard easyPace={p.plan.paces.find((z) => /^easy/i.test(z.zone))?.now ?? null} fw={fw} today={p.today} thisMonday={thisMonday} onOpen={p.onOpen} footer={p.footer?.(fw)} />
      </div>
    </div>
  );
}
