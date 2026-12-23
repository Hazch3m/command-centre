import { fitAroundDaysOff } from "../modules/running/daysOff";
import { useEffect, useMemo, useState } from "react";
import { todayKey, useToday } from "../core/time";
import { forecastRange } from "../modules/running/forecast";
import { mondayOf } from "../modules/running/plan";
import { setOverride } from "../modules/running/strava";
import type { ForecastWeek } from "../modules/running/forecast";
import { useRunningData, useOverrides } from "../modules/running/useRunning";
import { TargetPrefs } from "../modules/running/TargetPrefs";
import { Section, usePhoneNav } from "./common";
import { PlanReview } from "./PlanReview";
import { FitnessSource } from "./FitnessUpdate";
import { PlanWeek } from "./PlanWeeks";
import { openPlanDay } from "./WeekAhead";
import { PlanCoach } from "../modules/running/PlanCoach";
import { isEmptyPlan } from "../core/account";

import { RaceManager } from "../modules/running/RaceManager";
import { FitnessPredictor } from "./PlanGoals";
import { PlanMileage } from "./PlanMileage";
import { MethodCard } from "./MethodCard";

type View = "week" | "races" | "plan";
const VIEWS: { id: View; label: string; icon: string }[] = [
  { id: "week", label: "Week", icon: "M4 5h16v15H4zM4 9h16M8 3v4M16 3v4M7.5 13h2M11 13h2M14.5 13h2" },
  { id: "races", label: "Races", icon: "M6 21V4M6 4h11l-2 4 2 4H6" },
  { id: "plan", label: "Overview", icon: "M4 5h16M4 10h16M4 15h16M4 20h10" },
];
/** Old view names (All weeks, Pace on point) still land somewhere sensible. */
// (Progress has its own tab now: old links to the Plan's progress view open the week.)
const viewOf = (v: string | null | undefined): View => (v === "calendar" ? "plan" : v === "plan" || v === "races" ? v : "week");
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
  // A new week starts: move on to it.
  useEffect(() => setMonday(thisMonday), [thisMonday]);
  useEffect(() => {
    const onView = (e: Event) => {
      const v = (e as CustomEvent<string>).detail;
      if (v) pickView(v);
      // A link to the week means the one you're in, whichever you were last looking at.
      if (v === "week") setMonday(mondayOf(todayKey()));
    };
    window.addEventListener("cc:plan-view", onView);
    return () => window.removeEventListener("cc:plan-view", onView);
  }, []);
  if (!plan || !range) return <div className="p-screen" />;
  if (isEmptyPlan(plan))
    return (
      <div className="p-screen">
        <section className="p-start">
          <h2>No training plan yet</h2>
          <p className="p-start-note">Pick your race and how often you can run. The plan is built from your recent running.</p>
          <button className="p-pill" onClick={() => nav.push("adjust")}>
            Build your plan
          </button>
        </section>
        <Section title="Targets">
          <TargetPrefs compact />
        </Section>
      </div>
    );

  const openAdjust = () => {
    try {
      sessionStorage.setItem("cc-adjust-view", "adjust");
    } catch {
      /* private mode */
    }
    nav.push("adjust");
  };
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
          <PlanReview plan={plan}>
            <PlanCoach plan={plan} monday={thisMonday} compact />
          </PlanReview>
          <PlanMileage
            plan={plan}
            first={range.first}
            last={range.last}
            onOpen={(m) => {
              pickView("week");
              setMonday(mondayOf(m));
            }}
          />
          <div className="p-tools">
            <button type="button" className="p-tool" onClick={openAdjust}>
              Adjust plan
            </button>
            <button type="button" className="p-tool" onClick={() => nav.push("workout")}>
              New workout
            </button>
            <button type="button" className="p-tool" onClick={() => nav.push("plan")}>
              Full list
            </button>
          </div>
          <MethodCard plan={plan} />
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
        <PlanWeek
          plan={plan}
          runs={runs}
          overrides={overrides}
          today={today}
          first={range.first}
          last={range.last}
          monday={monday}
          setMonday={setMonday}
          onOpen={openPlanDay}
          footer={(fw) =>
            fw.week && fw.monday >= thisMonday && fw.days.some((d) => d.date >= today && !d.runs.length) ? (
              <div className="pw-foot">
                <DaysOff fw={fw} today={today} overrides={overrides} />
              </div>
            ) : null
          }
        />
      )}
    </div>
  );
}
