import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { addDays, parseKey, useToday } from "../core/time";
import { forecastWeek, type ForecastDay, type ForecastWeek } from "../modules/running/forecast";
import { mondayOf, type Plan } from "../modules/running/plan";
import { couldBe, fixDay, hardBeside, isRestDay, likely, likelyRanOn, type FixDay as Day } from "../modules/running/fixDay";
import { pushBack } from "../modules/running/shiftDays";
import { setOverride, type Run } from "../modules/running/strava";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { usePhoneNav } from "./common";
import { DayHero } from "./PlanHome";
import { shapeOf } from "./PlanWeeks";
import { SessionBump } from "./SessionBump";
import { useSwipe } from "./swipe";
import { sessionTitle } from "./Today";
import { WeekDays } from "./WeekDays";

const short = (d: string) => parseKey(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/**
 * A day of the plan, in a sheet over whatever page you're on (Today or the Plan): its week along the top to move
 * between days, the session below, and what you can change. Opened by openPlanDay; the page underneath stays put.
 */
export function DaySheetHost() {
  const [date, setDate] = useState<string | null>(null);
  // "2026-12-22|fix": the day with its changes open (from the run's own page).
  const [fix, setFix] = useState(false);
  useEffect(() => {
    const on = (e: Event) => {
      const [day, how] = ((e as CustomEvent<string>).detail || "").split("|");
      setFix(how === "fix");
      setDate(day || null);
    };
    window.addEventListener("cc:plan-day", on);
    return () => window.removeEventListener("cc:plan-day", on);
  }, []);
  // Going to another page from the sheet (Health, Paces) closes it.
  const nav = usePhoneNav();
  useEffect(() => setDate(null), [nav.tab, nav.pushed]);
  const { plan } = useRunningData();
  if (!date || !plan) return null;
  return createPortal(<DaySheet plan={plan} date={date} fix={fix} setDate={(x) => (setFix(false), setDate(x))} onClose={() => setDate(null)} />, document.body);
}

function DaySheet({ plan, date, fix, setDate, onClose }: { plan: Plan; date: string; fix: boolean; setDate: (d: string) => void; onClose: () => void }) {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const overrides = useOverrides();
  const monday = mondayOf(date);
  const fw = useMemo(() => forecastWeek(plan, monday, runs, overrides), [plan, monday, runs, overrides]);
  const d = fw.days.find((x) => x.date === date);
  const sheet = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  useSwipe(body, (dir) => setDate(addDays(date, dir)));
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [date]);
  // The page behind doesn't scroll while the sheet is up; Escape closes it (unless a run is open on top).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("day-sheet-open");
    const key = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".run-modal") && onClose();
    window.addEventListener("keydown", key);
    return () => {
      root.classList.remove("day-sheet-open");
      window.removeEventListener("keydown", key);
    };
  }, []);
  const move = (dy: number, ms: number) => {
    const el = sheet.current;
    if (!el) return;
    el.style.transition = ms ? `transform ${ms}ms cubic-bezier(0.2, 0.8, 0.2, 1)` : "none";
    el.style.transform = dy ? `translate3d(0, ${dy}px, 0)` : "";
  };
  const release = () => {
    const dy = drag.current?.dy ?? 0;
    drag.current = null;
    if (dy > 90) onClose();
    else move(0, 200);
  };
  const thisMonday = mondayOf(today);
  const name = monday === thisMonday ? "This week" : monday === addDays(thisMonday, 7) ? "Next week" : monday === addDays(thisMonday, -7) ? "Last week" : `${short(monday)} – ${short(addDays(monday, 6))}`;
  return (
    <div className="ds-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ds" ref={sheet} role="dialog" aria-modal="true" aria-label="Day in your plan">
        <header
          className="ds-head"
          onTouchStart={(e) => (drag.current = { y: e.touches[0].clientY, dy: 0 })}
          onTouchMove={(e) => {
            if (!drag.current) return;
            drag.current.dy = Math.max(0, e.touches[0].clientY - drag.current.y);
            move(drag.current.dy, 0);
          }}
          onTouchEnd={release}
          onTouchCancel={release}
        >
          <i className="ds-grip" aria-hidden="true" />
          <h2>{name}</h2>
          <button type="button" onClick={onClose}>
            Done
          </button>
        </header>
        <WeekDays fw={fw} today={today} sel={date} onDay={setDate} />
        <div className="ds-body" ref={body}>
          {d && <DayHero key={date + fix} fix={fix} d={d} today={today} tools={fw.week && canChange(d, fw, today) ? <DayTools plan={plan} runs={runs} overrides={overrides} d={d} fw={fw} today={today} onMoved={(to) => to && setDate(to)} /> : undefined} />}
        </div>
      </div>
    </div>
  );
}

const isRest = (d: ForecastDay) => d.kind === "rest" || d.kind === "optional" || !d.km;
/** Days to come, and sessions missed or run differently in a week that isn't history yet. */
const canChange = (d: ForecastDay, fw: ForecastWeek, today: string) => !d.race && (d.runs.length || d.date < today ? !isRest(d) && !fw.week?.frozen : true);

function DayTools({ plan, runs, overrides, d, fw, today, onMoved }: { plan: Plan; runs: Run[]; overrides?: Map<string, string>; d: ForecastDay; fw: ForecastWeek; today: string; onMoved: (to: string | null) => void }) {
  if (d.runs.length) return <FixDay plan={plan} runs={runs} overrides={overrides} d={d} today={today} onDone={onMoved} />;
  if (d.date < today)
    return (
      <>
        <FixDay plan={plan} runs={runs} overrides={overrides} d={d} today={today} onDone={onMoved} />
        <PushBack plan={plan} runs={runs} overrides={overrides} d={d} today={today} missed onDone={onMoved} />
      </>
    );
  return (
    <>
      <MoveSession d={d} fw={fw} today={today} overrides={overrides} onMoved={onMoved} />
      {!isRest(d) && <PushBack plan={plan} runs={runs} overrides={overrides} d={d} today={today} onDone={onMoved} />}
      <SessionBump plan={plan} d={d} week={fw} />
    </>
  );
}

const dayName = (k: string) => new Date(k + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
const sessionLabel = (t: string) => {
  if (/^rest\b/i.test(t)) return "Rest";
  const sh = /strides/i.test(t) ? "+ strides" : shapeOf(t);
  const kmm = /^(\d+(?:\.\d+)?)\s*km/.exec(t)?.[1];
  return `${sessionTitle(t, /long run/i.test(t) ? "long" : "easy")}${sh ? ` ${sh}` : ""}${kmm ? ` · ${kmm} km` : ""}`;
};

/**
 * A day that didn't go to plan. Run: say what it was (an easy run, or another day's session) and where the planned
 * session goes. Missed: move it to a day to come, or to one you've run (you did it then), and that day's own session
 * goes where you say. The days that change are shown before you save.
 */
function FixDay({ plan, runs, overrides, d, today, onDone }: { plan: Plan; runs: Run[]; overrides?: Map<string, string>; d: ForecastDay; today: string; onDone: (to: string | null) => void }) {
  const ran = d.runs.length > 0;
  const days: Day[] = useMemo(() => {
    const m = mondayOf(d.date);
    return [0, 1, 2].flatMap((k) => forecastWeek(plan, addDays(m, 7 * k), runs, overrides).days).map((x) => ({ date: x.date, text: x.text || "Rest", kind: x.kind, race: !!x.race, runs: x.runs }));
  }, [plan, runs, overrides, d.date]);
  const week = days.slice(0, 7);
  const [as, setAs] = useState(() => (ran ? likely(week, d.date) : "rest"));
  // A missed day: the day its session was, or will be, run.
  const [moved, setMoved] = useState<string | null>(() => (ran ? null : likelyRanOn(week, d.date)));
  const [to, setTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const targets = days.filter((x) => x.date >= today && !x.runs.length && !x.race).slice(0, 7);
  const ranOn = week.filter((x) => x.date !== d.date && x.runs.length > 0 && !x.race);
  // Moved onto a day already run: that day's own session is the one that needs a new place.
  const onto = ranOn.find((x) => x.date === moved) ?? null;
  const loose = ran ? d : onto && !isRestDay(onto) ? onto : null;
  const changes = ran ? fixDay(days, { from: d.date, as, to }) : onto ? fixDay(days, { from: onto.date, as: d.date, to: loose ? to : null }) : fixDay(days, { from: d.date, as: "rest", to: moved });
  const landed = loose ? to : onto ? null : moved;
  const beside = landed ? hardBeside(days, changes, landed) : null;
  const edited = week.filter((x) => overrides?.has(x.date));
  const write = async (c: Iterable<[string, string | null]>, then: string | null) => {
    setBusy(true);
    try {
      await Promise.all([...c].map(([k, t]) => setOverride(k, t)));
      onDone(then);
    } finally {
      setBusy(false);
    }
  };
  const chip = (key: string, on: boolean, text: string, pick: () => void) => (
    <button key={key} type="button" className={"fd-chip" + (on ? " on" : "")} aria-pressed={on} onClick={pick}>
      {text}
    </button>
  );
  return (
    <section className="pb fd" aria-label="Fix this day">
      {ran && (
        <>
          <h4>What was this run?</h4>
          <div className="fd-chips" role="group" aria-label="What was this run?">
            {chip("easy", as === "easy", "Easy run", () => setAs("easy"))}
            {couldBe(week, d.date).map((x) => chip(x.date, as === x.date, `${dayName(x.date)}: ${sessionLabel(x.text)}`, () => setAs(x.date)))}
          </div>
        </>
      )}
      {!ran && (
        <>
          <h4>Move {sessionLabel(d.text)} to</h4>
          <div className="fd-chips" role="group" aria-label="Move the missed session to">
            {ranOn.map((x) => chip(x.date, moved === x.date, `${dayName(x.date)} ✓ ran`, () => (setMoved(x.date), setTo(null))))}
            {targets.map((x) => chip(x.date, moved === x.date, x.date === today ? "Today" : dayName(x.date), () => setMoved(x.date)))}
            {chip("none", moved === null, "Drop it", () => setMoved(null))}
          </div>
        </>
      )}
      {loose && (
        <>
          <h4>Move {sessionLabel(loose.text)} to</h4>
          <div className="fd-chips" role="group" aria-label="Move the planned session to">
            {targets.map((x) => chip(x.date, to === x.date, x.date === today ? "Today" : dayName(x.date), () => setTo(x.date)))}
            {chip("none", to === null, "Drop it", () => setTo(null))}
          </div>
        </>
      )}
      <h4>The days become</h4>
      <ul>
        {[...changes].sort(([a], [b]) => a.localeCompare(b)).map(([k, t]) => (
          <li key={k}>
            <span>{dayName(k)}</span>
            <b>{sessionLabel(t)}</b>
            <s>{sessionLabel(days.find((x) => x.date === k)?.text || "Rest")}</s>
          </li>
        ))}
      </ul>
      {beside && <p className="pb-note pb-warn">Next to {dayName(beside.date)}: {sessionLabel(changes.get(beside.date) ?? beside.text)}. Two hard days in a row.</p>}
      <div className="pb-actions">
        <button type="button" className="p-pill" disabled={busy} onClick={() => void write(changes, landed ?? moved)}>
          {busy ? "Saving…" : "Save"}
        </button>
        {edited.length > 0 && (
          <button type="button" className="p-pill p-pill-quiet" disabled={busy} onClick={() => void write(edited.map((x): [string, null] => [x.date, null]), null)}>
            Reset week to plan
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * Move a session to another day this week: the two days swap (a rest day takes this one's place).
 * Days missed can't take part. Changed days can go back to the plan.
 */
function MoveSession({ d, fw, today, overrides, onMoved }: { d: ForecastDay; fw: ForecastWeek; today: string; overrides?: Map<string, string>; onMoved: (to: string) => void }) {
  const [busy, setBusy] = useState(false);
  // A day to come, or one already run (you did this session then; its own comes here).
  const free = (x: ForecastDay) => (x.date >= today || x.runs.length > 0) && !x.race;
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
 * Push this session back a day: it goes to the next day you can run (today, for one you missed), that day's to the
 * next, until a rest day takes the last. Shows the new days first; nothing changes until you confirm.
 */
function PushBack({ plan, runs, overrides, d, today, missed, onDone }: { plan: Plan; runs: Run[]; overrides?: Map<string, string>; d: ForecastDay; today: string; missed?: boolean; onDone: (to: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const shift = useMemo(() => {
    if (!open) return null;
    const m = mondayOf(d.date);
    const days = [0, 1, 2].flatMap((k) => forecastWeek(plan, addDays(m, 7 * k), runs, overrides).days);
    return { s: pushBack(days.map((x) => ({ date: x.date, text: x.text || "Rest", kind: x.kind, fixed: x.runs.length > 0 || !!x.race })), d.date, today), days };
  }, [open, plan, runs, overrides, d.date, today]);
  const save = async () => {
    if (!shift) return;
    setBusy(true);
    try {
      await Promise.all([...shift.s.changes].map(([k, t]) => setOverride(k, t)));
      setOpen(false);
      onDone([...shift.s.changes.keys()].find((k) => k > d.date && k >= today) ?? null);
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <div className="pb-row">
        <button type="button" className="p-tool" onClick={() => setOpen(true)}>
          {missed ? "Do it today, push the week back" : "Push back a day"}
        </button>
      </div>
    );
  const ch = shift ? [...shift.s.changes].filter(([k]) => k !== d.date) : [];
  return (
    <section className="pb" aria-label="Push back a day">
      <h4>{ch.length ? "The days become" : "Nothing to push"}</h4>
      <ul>
        {ch.map(([k, t]) => {
          const before = shift!.days.find((x) => x.date === k)?.text || "Rest";
          return (
            <li key={k}>
              <span>{dayName(k)}</span>
              <b>{sessionLabel(t)}</b>
              <s>{sessionLabel(before)}</s>
            </li>
          );
        })}
      </ul>
      {shift?.s.stopAt && <p className="pb-note">{dayName(shift.s.stopAt)} was a rest day: it takes the last session, so the days after stay as they are.</p>}
      {shift?.s.dropped && <p className="pb-note pb-warn">No rest day within reach: {sessionLabel(shift.s.dropped)} drops out.</p>}
      <div className="pb-actions">
        <button type="button" className="p-pill" disabled={busy || !ch.length} onClick={() => void save()}>
          {busy ? "Moving…" : "Push back"}
        </button>
        <button type="button" className="p-pill p-pill-quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </section>
  );
}
