import { Note } from "./common";
import { useMemo, useState } from "react";
import { kvGet, kvSet } from "../core/db";
import { notifyChanged, useDataVersion } from "../core/events";
import { addDays, diffDays, parseKey, useToday } from "../core/time";
import { useShared } from "../core/useShared";
import { mondayOf } from "../modules/running/plan";
import type { Run } from "../modules/running/strava";
import { useRunningData } from "../modules/running/useRunning";

/*
 * Distance goals, like Strava's: km for the week, the month and the year, each with a ring for how far you
 * are, a mark for where you'd be at an even pace, and what you need a week from here.
 */

export interface Goals {
  week?: number;
  month?: number;
  year?: number;
}
const KEY = "running.distanceGoals";
const loadGoals = () => kvGet<Goals>(KEY, {});
export async function saveGoals(g: Goals) {
  await kvSet(KEY, g);
  await notifyChanged("goals");
}
export function useGoals(): Goals | undefined {
  const v = useDataVersion("goals");
  return useShared(`dgoals:${v}`, loadGoals).data;
}

interface Period {
  id: keyof Goals;
  label: string;
  from: string;
  to: string;
}
function periods(today: string): Period[] {
  const d = parseKey(today);
  const y = d.getFullYear();
  const m = d.getMonth();
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthEnd = new Date(y, m + 1, 0).getDate();
  const mon = mondayOf(today);
  return [
    { id: "week", label: "This week", from: mon, to: addDays(mon, 6) },
    { id: "month", label: parseKey(today).toLocaleDateString("en-GB", { month: "long" }), from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(monthEnd)}` },
    { id: "year", label: String(y), from: `${y}-01-01`, to: `${y}-12-31` },
  ];
}

export interface GoalProgress {
  id: keyof Goals;
  label: string;
  goal: number;
  done: number;
  /** Where an even pace would have you by today (0–1 of the goal). */
  expected: number;
  /** Km a week needed from today to make it (null when done). */
  perWeek: number | null;
}

export function goalProgress(goals: Goals, runs: Run[], today: string): GoalProgress[] {
  return periods(today)
    .filter((p) => goals[p.id])
    .map((p) => {
      const goal = goals[p.id]!;
      const done = runs.filter((r) => r.date >= p.from && r.date <= today && r.date <= p.to).reduce((a, r) => a + r.distance / 1000, 0);
      const days = diffDays(p.from, p.to) + 1;
      const gone = diffDays(p.from, today) + 1;
      const left = days - gone;
      return { id: p.id, label: p.label, goal, done, expected: Math.min(1, gone / days), perWeek: done >= goal ? null : left > 0 ? ((goal - done) / left) * 7 : goal - done };
    });
}

function Ring({ p }: { p: GoalProgress }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const f = Math.min(1, p.done / p.goal);
  const ahead = p.done / p.goal >= p.expected - 0.02;
  const a = p.expected * 2 * Math.PI - Math.PI / 2;
  return (
    <svg viewBox="0 0 84 84" className={"dg-ring" + (ahead ? " ahead" : "")} aria-hidden="true">
      <circle cx="42" cy="42" r={r} className="dg-track" />
      <circle cx="42" cy="42" r={r} className="dg-fill" strokeDasharray={`${f * c} ${c}`} transform="rotate(-90 42 42)" />
      <line x1={42 + Math.cos(a) * (r - 7)} y1={42 + Math.sin(a) * (r - 7)} x2={42 + Math.cos(a) * (r + 7)} y2={42 + Math.sin(a) * (r + 7)} className="dg-mark" />
      <text x="42" y="40" textAnchor="middle" className="dg-pct">
        {Math.round((p.done / p.goal) * 100)}%
      </text>
      <text x="42" y="54" textAnchor="middle" className="dg-sub">
        of {p.goal}
      </text>
    </svg>
  );
}

/** The goals' rings (Progress, and Today when you've set any). */
export function DistanceGoals({ card, edit: startEdit }: { card?: boolean; edit?: boolean }) {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const goals = useGoals();
  const [edit, setEdit] = useState(!!startEdit);
  const ps = useMemo(() => (goals ? goalProgress(goals, runs, today) : []), [goals, runs, today]);
  if (!goals) return null;
  if (!ps.length && !card) return null;
  return (
    <section className={card ? "pg-card dg" : "dg dg-inline"}>
      <div className="pg-goal-head">
        <h2>Distance goals</h2>
        <button type="button" className="p-link" onClick={() => setEdit((e) => !e)}>
          {edit ? "Done" : ps.length ? "Edit" : "Set goals"}
        </button>
      </div>
      {edit ? (
        <GoalEditor goals={goals} onDone={() => setEdit(false)} />
      ) : ps.length ? (
        <div className="dg-rings">
          {ps.map((p) => (
            <div key={p.id} className="dg-item">
              <Ring p={p} />
              <b>{p.label}</b>
              <span className="num">
                {p.done.toFixed(p.done < 100 ? 1 : 0)} km
              </span>
              <small className="num">{p.perWeek == null ? "Done ✓" : `${Math.round(p.perWeek)} km/wk to go`}</small>
            </div>
          ))}
        </div>
      ) : (
        <Note>Set a km goal for the week, the month or the year, and watch it fill as you run.</Note>
      )}
    </section>
  );
}

function GoalEditor({ goals, onDone }: { goals: Goals; onDone: () => void }) {
  const [g, setG] = useState<Goals>(goals);
  const field = (id: keyof Goals, label: string, step: number) => (
    <label className="dg-field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        step={step}
        placeholder="none"
        value={g[id] ?? ""}
        onChange={(e) => setG({ ...g, [id]: e.target.value ? Math.max(0, Math.round(+e.target.value)) || undefined : undefined })}
      />
      <small>km</small>
    </label>
  );
  return (
    <div className="dg-edit">
      {field("week", "Each week", 5)}
      {field("month", "Each month", 10)}
      {field("year", "This year", 100)}
      <button
        type="button"
        className="p-primary"
        onClick={async () => {
          await saveGoals(g);
          onDone();
        }}
      >
        Save goals
      </button>
    </div>
  );
}
