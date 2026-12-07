import { SessionBump } from "./SessionBump";
import { RepaceDay } from "./RepaceDay";
import { fitAroundDaysOff } from "../modules/running/daysOff";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSwipe } from "./swipe";
import { addDays, parseKey, useToday } from "../core/time";
import { forecastRange, forecastWeek } from "../modules/running/forecast";
import { mondayOf } from "../modules/running/plan";
import { typeOfDay } from "../modules/running/runType";
import { setOverride } from "../modules/running/strava";
import type { ForecastDay, ForecastWeek } from "../modules/running/forecast";
import { useRunningData, useOverrides } from "../modules/running/useRunning";
import { TargetPrefs } from "../modules/running/TargetPrefs";
import { dayName, Section, usePhoneNav } from "./common";
import { Session, sessionTitle } from "./Today";
import { PlanReview } from "./PlanReview";
import { FitnessNotice, FitnessSource } from "./FitnessUpdate";
import { zoneOfDay } from "./WeekDays";
import { PracticeTag } from "../modules/running/PracticeTag";
import { PlanCoach } from "../modules/running/PlanCoach";
import { isEmptyPlan } from "../core/account";

import { RaceManager } from "../modules/running/RaceManager";
import { FitnessPredictor, PlanWeeksChart } from "./PlanGoals";
import { WeekAhead } from "./WeekAhead";

type View = "week" | "plan" | "races";
const VIEWS: { id: View; label: string; icon: string }[] = [
  { id: "week", label: "Week", icon: "M4 5h16v15H4zM4 9h16M8 3v4M16 3v4M7.5 13h2M11 13h2M14.5 13h2" },
  { id: "plan", label: "Plan", icon: "M4 5h16M4 10h16M4 15h16M4 20h10" },
  { id: "races", label: "Races", icon: "M6 21V4M6 4h11l-2 4 2 4H6" },
];
/** Old view names (All weeks, Pace on point) still land somewhere sensible. */
// (Progress has its own tab now: old links to the Plan's progress view open the week.)
const viewOf = (v: string | null | undefined): View => (v === "calendar" ? "plan" : v === "plan" || v === "races" ? v : "week");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const phase = (p: string) => p.replace(/\s*\(.*\)\s*$/, "").replace(/^Recovery and /, "");

/** Scrolls so the week's days sit just under the header, with the picked session below. */
function showWeekdays() {
  const el = document.querySelector(".p-pane.on .wkl-open") ?? document.querySelector(".p-pane.on .wkl");
  if (el) window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - 140), behavior: "smooth" });
}

/**
 * Move a session to another day this week: the two days swap (a rest day takes this one's place).
 * Days already run, or past, can't take part. Changed days can go back to the plan.
 */
function MoveSession({ d, fw, today, overrides, onMoved }: { d: ForecastDay; fw: ForecastWeek; today: string; overrides?: Map<string, string>; onMoved: (to: string) => void }) {
  const [busy, setBusy] = useState(false);
  const free = (x: ForecastDay) => x.date >= today && !x.runs.length && !x.race;
  const changed = fw.days.filter((x) => overrides?.has(x.date) && free(x));
  if (d.race) return null;
  const swap = async (to: ForecastDay) => {
    setBusy(true);
    try {
      await Promise.all([setOverride(d.date, to.text || "Rest"), setOverride(to.date, d.text || "Rest")]);
      onMoved(to.date);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="p-move">
      <span className="p-move-label">Move to</span>
      <div className="p-move-days" role="group" aria-label="Move this session to another day">
        {fw.days.map((x) => (
          <button
            key={x.date}
            type="button"
            className={"p-move-day" + (x.date === d.date ? " here" : "") + (x.kind === "key" || x.kind === "long" ? " key" : "")}
            disabled={busy || x.date === d.date || !free(x)}
            title={x.text || "Rest"}
            onClick={() => swap(x)}
          >
            {new Date(x.date + "T12:00").toLocaleDateString("en-GB", { weekday: "short" }).slice(0, 2)}
          </button>
        ))}
      </div>
      {changed.length > 0 && (
        <button type="button" className="link-btn small" disabled={busy} onClick={() => Promise.all(changed.map((x) => setOverride(x.date, null)))}>
          Put this week back as planned
        </button>
      )}
    </div>
  );
}

/**
 * Days you can't run this week: pick them, see the week fitted into the days left (long run on the last day you can
 * run, sessions 48 h apart, easy km shared out), then confirm. Saved as day edits, so "Put back" undoes it.
 */
function DaysOff({ fw, today, overrides }: { fw: ForecastWeek; today: string; overrides?: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const movable = fw.days.filter((d) => d.date >= today && !d.runs.length && !d.race);
  const edited = fw.days.filter((d) => overrides?.has(d.date) && d.date >= today && !d.runs.length);
  const r = useMemo(() => fitAroundDaysOff(fw.days, off, today), [fw, off, today]);
  const short = (d: string) => new Date(d + "T12:00").toLocaleDateString("en-GB", { weekday: "short" });
  const save = async () => {
    setBusy(true);
    try {
      await Promise.all([...r.changes].map(([d, t]) => setOverride(d, t)));
      setOpen(false);
      setOff(new Set());
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <div className="p-daysoff-row">
        <button type="button" className="p-tool" onClick={() => setOpen(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="4" y="5" width="16" height="15" rx="2" />
            <path d="M4 10h16M9 3v4M15 3v4M9.5 13.5l5 5M14.5 13.5l-5 5" />
          </svg>
          Days off
        </button>
        {edited.length > 0 && (
          <button type="button" className="p-link" disabled={busy} onClick={() => void Promise.all(edited.map((d) => setOverride(d.date, null)))}>
            Put this week back as planned
          </button>
        )}
      </div>
    );
  return (
    <section className="p-daysoff" aria-label="Days you can't run">
      <b>Which days can't you run?</b>
      <div className="p-move-days" role="group">
        {movable.map((d) => (
          <button key={d.date} type="button" aria-pressed={off.has(d.date)} className={"p-move-day" + (off.has(d.date) ? " off" : "")} onClick={() => setOff((s) => { const n = new Set(s); if (n.has(d.date)) n.delete(d.date); else n.add(d.date); return n; })}>
            {short(d.date).slice(0, 2)}
          </button>
        ))}
      </div>
      {r.changes.size > 0 && (
        <>
          <ul className="p-daysoff-list">
            {movable.map((d) => (
              <li key={d.date} className={r.changes.has(d.date) ? "changed" : ""}>
                <span>{short(d.date)}</span> {r.changes.get(d.date) ?? (d.text || "Rest")}
              </li>
            ))}
          </ul>
          <p className="p-row-sub">
            {r.before} → {r.after} km for the days left.{r.notes.length ? " " + r.notes.join(" ") : ""}
          </p>
        </>
      )}
      <div className="p-start-pills">
        <button type="button" className="p-pill" disabled={busy || !r.changes.size} onClick={() => void save()}>
          {busy ? "Saving…" : "Fit my week"}
        </button>
        <button type="button" className="p-pill p-pill-quiet" onClick={() => (setOpen(false), setOff(new Set()))}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function Training() {
  const today = useToday();
  const nav = usePhoneNav();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const thisMonday = mondayOf(today);
  const [monday, setMonday] = useState(thisMonday);
  const [sel, setSel] = useState(today);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [view, setView] = useState<View>(() => viewOf(sessionStorage.getItem("cc-plan-view")));
  const pickView = (raw: string) => {
    const v = viewOf(raw);
    setView(v);
    sessionStorage.setItem("cc-plan-view", v);
  };
  // From this week (even when the plan starts later) to the plan's last week.
  const range = useMemo(() => {
    const r = plan ? forecastRange(plan, today) : null;
    return r ? { ...r, first: r.first < thisMonday ? r.first : thisMonday } : null;
  }, [plan, today, thisMonday]);
  const fw = useMemo(() => (plan ? forecastWeek(plan, monday, runs, overrides) : null), [plan, monday, runs, overrides]);
  // Swipe across the week (its days and session) to go to the week before or after.
  const weekRef = useRef<HTMLDivElement | null>(null);
  const can = (d: number) => !!range && addDays(monday, 7 * d) >= range.first && addDays(monday, 7 * d) <= range.last;
  useSwipe(weekRef, (d) => can(d) && setMonday(addDays(monday, 7 * d)), can);
  // A day asked for from elsewhere (a key session on Today): its week, that day, the session in view.
  const want = useRef<string | null>(null);
  useEffect(() => {
    if (want.current && mondayOf(want.current) === monday) {
      setSel(want.current);
      want.current = null;
      return;
    }
    setSel(monday === thisMonday ? today : monday);
  }, [monday]);
  useEffect(() => {
    const on = (e?: Event) => {
      let date = (e as CustomEvent<string> | undefined)?.detail ?? null;
      try {
        date ??= sessionStorage.getItem("cc-plan-day");
        sessionStorage.removeItem("cc-plan-day");
      } catch {
        /* private mode */
      }
      if (!date) return;
      setView("week");
      want.current = date;
      if (mondayOf(date) === monday) {
        setSel(date);
        want.current = null;
      } else setMonday(mondayOf(date));
      window.setTimeout(() => showWeekdays(), 450);
    };
    on();
    window.addEventListener("cc:plan-day", on);
    const onView = (e: Event) => {
      const v = (e as CustomEvent<string>).detail;
      if (v) pickView(v);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("cc:plan-view", onView);
    return () => {
      window.removeEventListener("cc:plan-day", on);
      window.removeEventListener("cc:plan-view", onView);
    };
  }, [monday]);
  if (!plan || !fw || !range) return <div className="p-screen" />;
  if (isEmptyPlan(plan))
    return (
      <div className="p-screen">
        <section className="p-start">
          <h2>No training plan yet</h2>
          <p className="p-start-note">Pick your race, how many days a week you can run and your level: the plan is built from your recent running, with paces, long runs and a taper, and goes to your watch.</p>
          <button className="p-pill" onClick={() => nav.push("adjust")}>
            Build your plan
          </button>
        </section>
        <Section title="Targets">
          <TargetPrefs compact />
        </Section>
      </div>
    );
  const go = (n: number) => {
    const m = addDays(monday, 7 * n);
    if (m >= range.first && m <= range.last) setMonday(m);
  };

  const dayMax = Math.max(1, ...fw.days.map((d) => Math.max(d.km ?? 0, d.runs.reduce((a, r) => a + r.distance / 1000, 0))));
  const openAdjust = () => {
    try {
      sessionStorage.setItem("cc-adjust-view", "adjust");
    } catch {
      /* private mode */
    }
    nav.push("adjust");
  };
  const off = Math.round((parseKey(monday).getTime() - parseKey(thisMonday).getTime()) / (7 * 86400000));
  return (
    <div className="p-screen">
      <nav className="p-subnav" role="tablist" aria-label="Plan views">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? "on" : ""} onClick={() => pickView(v.id)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={v.icon} />
            </svg>
            <span>{v.label}</span>
          </button>
        ))}
      </nav>
      {view === "plan" && (
        <>
          <div className="p-weekbar p-planbar">
            <button className="p-round" onClick={() => go(-1)} disabled={monday <= range.first} aria-label="Previous week">
              ‹
            </button>
            <div className="p-weekbar-mid">
              <b>
                {fw.week ? `Week ${fw.week.week}` : fmt(monday)}
                {off !== 0 && <span className="p-when">{off === 1 ? "next week" : off === -1 ? "last week" : off > 0 ? `in ${off} weeks` : `${-off} weeks ago`}</span>}
              </b>
              <span className="p-row-sub">
                {fmt(monday)} – {fmt(addDays(monday, 6))}
                {monday !== thisMonday && (
                  <>
                    {" · "}
                    <button type="button" className="link-btn" onClick={() => setMonday(thisMonday)}>
                      this week
                    </button>
                  </>
                )}
              </span>
            </div>
            <button className="p-round" onClick={() => go(1)} disabled={monday >= range.last} aria-label="Next week">
              ›
            </button>
          </div>
          <WeekAhead
            plan={plan}
            monday={monday}
            onDay={(d) => {
              setSel(d);
              pickView("week");
              window.setTimeout(() => showWeekdays(), 60);
            }}
          />
          <Section title="Every week" className="p-padded">
            <PlanWeeksChart plan={plan} first={range.first} last={range.last} sel={monday} onPick={setMonday} />
          </Section>
          <Section title="Your plan">
            <button className="p-row p-row-btn" onClick={() => nav.push("plan")}>
              <span className="p-row-main">
                <span className="p-row-title">Every session, week by week</span>
                <span className="p-row-sub">The whole plan as a list</span>
              </span>
              <span className="p-chev">›</span>
            </button>
            <button className="p-row p-row-btn" onClick={openAdjust}>
              <span className="p-row-main">
                <span className="p-row-title">Adjust plan</span>
                <span className="p-row-sub">Mileage, long runs, run days, easier weeks</span>
              </span>
              <span className="p-chev">›</span>
            </button>
          </Section>
          <Section title="Fitness and paces">
            <FitnessSource />
          </Section>
        </>
      )}
      {view === "races" && (
        <>
          <FitnessPredictor plan={plan} />
          <Section title="Your races" className="p-padded">
            <div className="p-embed">
              <RaceManager plan={plan} />
            </div>
          </Section>
        </>
      )}
      {view === "week" && (
        <>
          {monday === thisMonday && <FitnessNotice />}
          <div ref={weekRef} data-noswipe className="wkl">
            {/* The week: which one, how far through its km, then its seven days, one row each. */}
            <div className="wkl-head">
              <button type="button" className="wkl-arrow" onClick={() => go(-1)} disabled={monday <= range.first} aria-label="Previous week">
                ‹
              </button>
              <div className="wkl-title">
                <b>{off === 0 ? "This week" : off === 1 ? "Next week" : off === -1 ? "Last week" : fw.week ? `Week ${fw.week.week}` : fmt(monday)}</b>
                <span>
                  {fmt(monday)} – {fmt(addDays(monday, 6))}
                  {fw.week ? ` · ${off === 0 || off === 1 || off === -1 ? `week ${fw.week.week}, ` : ""}${phase(fw.week.phase).toLowerCase()}` : ""}
                </span>
              </div>
              <button type="button" className="wkl-arrow" onClick={() => go(1)} disabled={monday >= range.last} aria-label="Next week">
                ›
              </button>
            </div>
            {(fw.plannedKm || fw.actualKm > 0) && (
              <div className="wkl-sum">
                <span className="num">
                  <b>{fw.actualKm.toFixed(0)}</b> {fw.plannedKm ? `of ${fw.plannedKm} km` : "km"}
                </span>
                {fw.plannedKm ? (
                  <span className="wkl-meter" aria-hidden="true">
                    <span style={{ width: `${Math.min(100, (fw.actualKm / fw.plannedKm) * 100)}%` }} />
                  </span>
                ) : null}
                {monday !== thisMonday && (
                  <button type="button" className="p-link" onClick={() => setMonday(thisMonday)}>
                    Today
                  </button>
                )}
              </div>
            )}
            {fw.week || fw.days.some((d) => d.km || d.runs.length || d.race) ? (
              <div className="wkl-days">
                {fw.days.map((d) =>
                  d.date === sel ? (
                    <div key={d.date} className="wkl-open">
                      <Session d={d} label={dayName(d.date, today)} compact={expanded !== d.date} onOpen={() => setExpanded(d.date)} onClose={() => setExpanded(null)} />
                      <RepaceDay d={d} today={today} />
                      {expanded === d.date && (
                        <>
                          {fw.week && d.date >= today && !d.runs.length && <MoveSession d={d} fw={fw} today={today} overrides={overrides} onMoved={(to) => (setSel(to), setExpanded(to))} />}
                          {fw.week && d.date >= today && !d.runs.length && <SessionBump plan={plan} d={d} week={fw} />}
                          <button type="button" className="p-link p-less" onClick={() => setExpanded(null)}>
                            Show less
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <DayRow key={d.date} d={d} today={today} max={dayMax} onPick={() => (setSel(d.date), setExpanded(null))} />
                  ),
                )}
              </div>
            ) : fw.block ? (
              <div className="p-hint center">{`${fw.block.key}. No day-by-day sessions this far out yet.`}</div>
            ) : plan.weeks[0] && plan.weeks[0].start > monday ? (
              <div className="p-hint center">
                Your plan starts on {new Date(plan.weeks[0].start + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}. Until then, run easy as you like.{" "}
                <button type="button" className="link-btn" onClick={() => setMonday(plan.weeks[0].start)}>
                  See week 1 ›
                </button>
              </div>
            ) : (
              <div className="p-hint center">No plan this week.</div>
            )}
          </div>

          {/* The week's tools: change the plan, block out days you can't run, make a workout. */}
          <div className="p-tools">
            <button type="button" className="p-tool" onClick={openAdjust}>
              Adjust plan
            </button>
            {fw.week && fw.days.some((d) => d.date >= today && !d.runs.length) && <DaysOff fw={fw} today={today} overrides={overrides} />}
            <button type="button" className="p-tool" onClick={() => nav.push("workout")}>
              New workout
            </button>
          </div>

          {/* How the last weeks went and what to change: under the week, not in front of it. */}
          {monday === thisMonday ? (
            <PlanReview plan={plan}>
              <PlanCoach plan={plan} monday={monday} compact />
            </PlanReview>
          ) : (
            <Section title="Plan check">
              <div className="p-coach">
                <PlanCoach plan={plan} monday={monday} compact />
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** One day of the week, as a row: the day and date, the session in a word with its pace, the km. */
function DayRow({ d, today, max, onPick }: { d: ForecastDay; today: string; max: number; onPick: () => void }) {
  const z = zoneOfDay(d);
  const rest = typeOfDay(d.kind) === "rest" || !d.km;
  const ran = d.runs.reduce((a, r) => a + r.distance / 1000, 0);
  const secs = d.runs.reduce((a, r) => a + r.moving_time, 0);
  const title = d.race ? d.race.name : rest ? (ran ? "Extra run" : "Rest") : sessionTitle(d.text, d.kind);
  const p = ran ? Math.round(secs / ran) : 0;
  const sub = ran
    ? `Done · ${Math.floor(p / 60)}:${String(p % 60).padStart(2, "0")}/km`
    : rest
      ? ""
      : d.pace
        ? d.pace.replace(/^(\d+:\d\d(?:[–-]\d+:\d\d)?)(?!\/km)/, "$1/km")
        : "";
  const date = parseKey(d.date);
  const isToday = d.date === today;
  return (
    <button
      type="button"
      className={`wkl-day z-${z}` + (ran ? " done" : "") + (isToday ? " today" : "") + (d.date < today && !ran && !rest ? " missed" : "")}
      style={{ ["--w" as string]: Math.min(1, Math.max(ran, d.km ?? 0) / max) }}
      onClick={onPick}
    >
      <span className="wkl-date">
        <b>{isToday ? "Today" : DOW[date.getDay()]}</b>
        <small className="num">{date.getDate()}</small>
      </span>
      <span className="wkl-dot" aria-hidden="true" />
      <span className="wkl-what">
        <span className="wkl-t">
          {title}
          {!rest && <PracticeTag text={d.text} />}
        </span>
        {sub && <span className="wkl-s num">{sub}</span>}
      </span>
      <span className="wkl-km num">{rest && !ran ? "" : <>{(ran || d.km || 0).toFixed(ran ? 1 : 0)}<small> km</small></>}</span>
    </button>
  );
}
