import { useChartWidth } from "./useChartWidth";
import { goalRace } from "../modules/running/status";
import { useStatus } from "./Cockpit";
import { AnalysisPage } from "./AnalysisViz";
import { HistoryPage } from "./PlanHistory";
import { MethodPage } from "./MethodCheck";
import { OutlookPage } from "./OutlookPage";
import { FitnessLine, GhostRace, RaceTrack, ReadinessRings, VolumeBars } from "./ProgressViz";
import { EffortCard } from "./EffortCard";
import { DistanceGoals } from "./DistanceGoals";
import { useMemo, useState, type ReactNode } from "react";
import { addDays, parseKey, useToday } from "../core/time";
import { isEmptyPlan } from "../core/account";
import { useFitness, type Fitness } from "../modules/running/fitness";
import { fmtPace, type PaceCheck } from "../modules/running/pace";
import type { ForecastDay } from "../modules/running/forecast";
import { usePaceChecks } from "../modules/running/PaceOnPoint";
import { mondayOf, type Plan } from "../modules/running/plan";
import { fmtTime } from "../modules/running/pbs";
import { aerobicTrend, consistency, consistencySummary, sessionChange, sessionKind, type SessionKind, type SessionPoint } from "../modules/running/progression";
import { useReadiness } from "../modules/running/ReadinessCard";
import { openRun } from "../modules/running/RunView";
import { raceHistory } from "../modules/running/stats";
import { type Run } from "../modules/running/strava";
import { useRunningData, useOverrides } from "../modules/running/useRunning";
import { vdot } from "../modules/running/vo2";
import { Section, usePhoneNav } from "./common";
import { WellnessTrend } from "./WellnessTrend";

/*
 * Progress: four questions, each answered with one number, its trend and the runs behind it.
 *   On track?        the goal race: if you raced today, race day if you follow the plan, the goal
 *   Getting fitter?  one fitness number (VDOT from your races and hard sessions), with Garmin as a cross-check
 *   What's improving? easy pace at a fixed heart rate (the aerobic engine) and your sessions' pace for the heart rate
 *   Is it happening, and are you absorbing it? planned vs done, sessions hit, resting HR and HRV
 * The raw model numbers (training load, zones, the fitness model, the run table) are one tap away, under Details.
 */

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const signed = (x: number, digits = 0) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x).toFixed(digits)}`;

type View = "overview" | "analysis" | "outlook" | "history" | "method";
const VIEWS: { id: View; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "analysis", label: "Analysis" },
  { id: "outlook", label: "Outlook" },
  { id: "history", label: "History" },
  { id: "method", label: "Method" },
];

export function Progress() {
  const today = useToday();
  const { plan } = useRunningData();
  const f = useFitness(plan);
  const [view, setView] = useState<View>(() => {
    const v = sessionStorage.getItem("cc-progress-view");
    return VIEWS.some((x) => x.id === v) ? (v as View) : "overview";
  });
  const pickView = (v: View) => {
    setView(v);
    try {
      sessionStorage.setItem("cc-progress-view", v);
    } catch {
      /* private mode */
    }
  };
  if (!plan || isEmptyPlan(plan) || !f)
    return (
      <div className="p-screen">
        <section className="p-start">
          <h2>Your progress shows here</h2>
          <p className="p-start-note">Once your runs come in from Garmin or Strava: your fitness and where it's heading, whether you're on track for your race, and what's improving.</p>
        </section>
      </div>
    );
  return (
    <div className="p-screen pg">
      <nav className="p-subnav" role="tablist" aria-label="Progress views">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? "on" : ""} onClick={() => pickView(v.id)}>
            <span>{v.label}</span>
          </button>
        ))}
      </nav>
      {view === "analysis" ? <AnalysisPage /> : view === "history" ? <HistoryPage /> : view === "method" ? <MethodPage /> : view === "outlook" ? <OutlookPage /> : <ProgressOverview plan={plan} f={f} today={today} />}
    </div>
  );
}

function ProgressOverview({ plan, f, today }: { plan: Plan; f: Fitness; today: string }) {
  const nav = usePhoneNav();
  return (
    <>
      <ProgressGraphics plan={plan} f={f} today={today} />
      <Section title="More" className="pg-details">
        <div className="p-group">
          <Row title="Training trends" onClick={() => nav.push("trends")} />
          <Row title="Race readiness and pace targets" onClick={() => nav.push("goals")} />
          <Row title="Training load and zones" onClick={() => nav.push("load")} />
          <Row title="Fitness model" onClick={() => nav.push("fitness")} />
          <Row title="Health" onClick={() => nav.push("health")} />
          <Row title="Run table" onClick={() => nav.push("analysis")} />
        </div>
      </Section>
    </>
  );
}

/** Progress, as pictures you can touch: the race, how ready you'll be, you vs the plan, fitness, weekly km. */
function ProgressGraphics({ plan, f, today }: { plan: Plan; f: Fitness; today: string }) {
  const race = goalRace(plan, today);
  const r = useReadiness(plan, race);
  const s = useStatus();
  const { runs = [] } = useRunningData();
  const overrides = useOverrides();
  return (
    <>
      {race && r && <RaceTrack race={race} r={r} today={today} />}
      {r && <ReadinessRings r={r} />}
      {s?.ghost && <GhostRace g={s.ghost} today={today} />}
      <FitnessLine f={f} today={today} />
      <VolumeBars plan={plan} runs={runs} overrides={overrides} today={today} />
    </>
  );
}

/** Progress › Training trends: the longer reads, one tap from Progress so it stays short. */
export function TrendsPage() {
  const today = useToday();
  const { plan, runs = [] } = useRunningData();
  const f = useFitness(plan);
  const nav = usePhoneNav();
  if (!plan || !f) return <div className="p-screen" />;
  return (
    <div className="p-screen pg">
      <AerobicCard runs={runs} f={f} today={today} />
      <SessionsCard plan={plan} runs={runs} />
      <ConsistencyCard plan={plan} runs={runs} today={today} />
      <EffortCard runs={runs} cfg={f.config} today={today} />
      <WellnessTrend card />
      <RacesCard plan={plan} runs={runs} f={f} onPbs={() => nav.push("pbs")} />
      <DistanceGoals card />
    </div>
  );
}

function Row({ title, sub, onClick }: { title: string; sub?: string; onClick: () => void }) {
  return (
    <button className="p-row p-row-btn" onClick={onClick}>
      <span className="p-row-main">
        <span className="p-row-title">{title}</span>
        {sub && <span className="p-row-sub">{sub}</span>}
      </span>
      <span className="p-chev">›</span>
    </button>
  );
}

function Card({ title, lead, children, className = "" }: { title: string; lead?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <section className={"pg-card " + className}>
      <h2>{title}</h2>
      {lead && <p className="pg-lead">{lead}</p>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// On track?


// ---------------------------------------------------------------------------------------------------------------
// What's improving? The aerobic engine

function AerobicCard({ runs, f, today }: { runs: Run[]; f: Fitness; today: string }) {
  const [chartRef, W] = useChartWidth();
  const t = useMemo(() => aerobicTrend(runs, f.config.hrMax, today), [runs, f.config.hrMax, today]);
  if (t.points.length < 2) return null;
  const first = t.points[0];
  const last = t.points[t.points.length - 1];
  const d = last.pace - first.pace;
  const H = 90;
  const ps = t.points.map((p) => p.pace);
  const lo = Math.min(...ps) - 5;
  const hi = Math.max(...ps) + 5;
  const bw = W / t.points.length;
  // Quicker is better: taller bars for quicker paces.
  const h = (p: number) => 10 + ((hi - p) / Math.max(1, hi - lo)) * (H - 22);
  return (
    <Card
      title="Aerobic engine"
      lead={
        <>
          <b className="pg-big num">{fmtPace(last.pace)}</b>/km at {t.ref} bpm
          <span className={"pg-delta " + (d <= 0 ? "up" : "down")}>
            {d <= 0 ? `${fmtPace(-d).replace(/^0:/, "")} s/km quicker` : `${fmtPace(d).replace(/^0:/, "")} s/km slower`} than {MON[+first.month.slice(5) - 1]}
          </span>
        </>
      }
    >
      <svg ref={chartRef} className="pg-chart" viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label="Easy pace at a fixed heart rate, month by month">
        {t.points.map((p, i) => (
          <g key={p.month}>
            <rect x={i * bw + bw * 0.18} width={bw * 0.64} y={H - h(p.pace)} height={h(p.pace)} rx={3} className="pg-bar">
              <title>{`${MON[+p.month.slice(5) - 1]}: ${fmtPace(p.pace)}/km at ${t.ref} bpm (${p.runs} runs)`}</title>
            </rect>
            <text x={i * bw + bw / 2} y={H - h(p.pace) - 3} textAnchor="middle" className="pg-val">
              {fmtPace(p.pace)}
            </text>
            <text x={i * bw + bw / 2} y={H + 12} textAnchor="middle" className="pg-axis">
              {MON[+p.month.slice(5) - 1]}
            </text>
          </g>
        ))}
      </svg>
      <p className="pg-note">Your easy runs' pace for the heart rate, as if every one were run at {t.ref} bpm (flat runs of 6 km or more). Quicker for the same heart rate means a bigger aerobic engine: it's the base the marathon is built on.</p>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// What's improving? Sessions

const KINDS: SessionKind[] = ["Threshold", "VO2 max", "10k pace", "Marathon pace"];

function SessionsCard({ plan, runs }: { plan: Plan; runs: Run[] }) {
  const checks = usePaceChecks(plan, runs, 26);
  const points: SessionPoint[] = useMemo(
    () =>
      (checks?.rows ?? [])
        .filter((r) => r.check.session && r.check.unit !== "bpm")
        .flatMap((r) => {
          const kind = sessionKind(r.day.text);
          return kind ? [{ r, kind }] : [];
        })
        .map(({ r, kind }: { r: { day: ForecastDay; check: PaceCheck }; kind: SessionKind }): SessionPoint => ({
          date: r.check.date,
          runId: r.check.runId,
          kind,
          label: r.check.autoZone ? r.day.text.replace(/\s*\(before the plan.*$/, "") : (/(?:Threshold|VO2 max|10K pace|5K pace|Marathon pace):\s*([^,]+)/.exec(r.day.text)?.[1] ?? r.day.text).replace(/ at .*$/, ""),
          pace: r.check.actual,
          target: r.check.target,
          hr: r.check.hr ?? null,
          onTarget: r.check.verdict === "on-point",
        })),
    [checks],
  );
  if (!points.length) return null;
  const recent = [...points].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const changes = KINDS.map((k) => ({ k, c: sessionChange(points, k) })).filter((x) => x.c);
  const hit = points.filter((p) => p.onTarget).length;
  return (
    <Card title="Sessions" lead={<>{hit} of {points.length} sessions on target in the last 6 months</>}>
      {changes.length > 0 && (
        <div className="pg-changes">
          {changes.map(({ k, c }) => (
            <div key={k} className="pg-change">
              <b>{k}</b>
              <span className="num">
                {fmtPace(c!.last.pace)}/km{c!.last.hr ? ` at ${Math.round(c!.last.hr)} bpm` : ""}
              </span>
              <small className={c!.pace <= 0 ? "up" : "down"}>
                {c!.pace <= 0 ? `${Math.round(-c!.pace)} s/km quicker` : `${Math.round(c!.pace)} s/km slower`}
                {c!.hr != null ? `, ${c!.hr <= 0 ? `${Math.round(-c!.hr)} bpm lower` : `${Math.round(c!.hr)} bpm higher`}` : ""} than {day(c!.first.date)}
              </small>
            </div>
          ))}
        </div>
      )}
      <ul className="pg-sessions">
        {recent.map((p) => (
          <li key={p.runId}>
            <button onClick={() => openRun(p.runId)}>
              <span className="pg-s-date">{day(p.date)}</span>
              <span className="pg-s-what">
                <em>{p.kind}</em> {p.label}
              </span>
              <span className="pg-s-num num">
                {fmtPace(p.pace)}
                {p.hr ? <i> · {Math.round(p.hr)}</i> : null}
              </span>
              <span className={"pg-dot " + (p.onTarget ? "ok" : "off")} title={p.onTarget ? "On target" : `Target ${fmtPace(p.target[0])}–${fmtPace(p.target[1])}`} />
            </button>
          </li>
        ))}
      </ul>
      <p className="pg-note">The work only (reps, not the warm-up and jogs), with its heart rate where the watch laps have it. Quicker for the same heart rate, or the same pace for less, is progress.</p>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Is it happening?

function ConsistencyCard({ plan, runs, today }: { plan: Plan; runs: Run[]; today: string }) {
  const [chartRef, W] = useChartWidth();
  const overrides = useOverrides();
  const ws = useMemo(() => consistency(plan, runs, today, 12, overrides), [plan, runs, today, overrides]);
  const s = consistencySummary(ws, today);
  const H = 90;
  const top = Math.max(10, ...ws.map((w) => Math.max(w.done, w.planned ?? 0)));
  const bw = W / ws.length;
  const y = (v: number) => H - (v / top) * (H - 8);
  return (
    <Card
      title="Training"
      lead={
        s.avg4 != null ? (
          <>
            <b className="pg-big num">{Math.round(s.avg4)}</b> km a week{s.planned4 ? <> of {Math.round(s.planned4)} planned</> : null}, last 4 weeks
          </>
        ) : null
      }
    >
      <svg ref={chartRef} className="pg-chart" viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label="Kilometres each week against the plan">
        {ws.map((w, i) => (
          <g key={w.monday}>
            {w.planned != null && <rect x={i * bw + bw * 0.12} width={bw * 0.76} y={y(w.planned)} height={H - y(w.planned)} rx={3} className="pg-planned" />}
            <rect x={i * bw + bw * 0.24} width={bw * 0.52} y={y(w.done)} height={H - y(w.done)} rx={3} className={"pg-done" + (w.monday === mondayOf(today) ? " now" : "")}>
              <title>{`Week of ${day(w.monday)}: ${Math.round(w.done)} km${w.planned ? ` of ${Math.round(w.planned)}` : ""}`}</title>
            </rect>
            {i % 3 === 0 && (
              <text x={i * bw + bw / 2} y={H + 12} textAnchor="middle" className="pg-axis">
                {day(w.monday)}
              </text>
            )}
          </g>
        ))}
      </svg>
      <div className="pg-stats">
        <span>
          <b className="num">{s.kmShare != null ? `${Math.round(s.kmShare * 100)}%` : "–"}</b>
          <small>of planned km, {s.weeks} weeks</small>
        </span>
        <span>
          <b className="num">{s.keysPlanned ? `${s.keysDone} of ${s.keysPlanned}` : "–"}</b>
          <small>sessions done</small>
        </span>
        <span>
          <b className="num">{s.longest ? `${Math.round(s.longest)} km` : "–"}</b>
          <small>longest run, 8 weeks</small>
        </span>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Races

function RacesCard({ plan, runs, f, onPbs }: { plan: Plan; runs: Run[]; f: Fitness; onPbs: () => void }) {
  const rows = useMemo(() => raceHistory(runs, plan, f.config.hrMax).slice(-6).reverse(), [runs, plan, f.config.hrMax]);
  if (!rows.length) return null;
  return (
    <Card title="Races">
      <ul className="pg-races">
        {rows.map((r) => (
          <li key={r.id}>
            <button onClick={() => openRun(r.id)}>
              <span className="pg-s-date">{day(r.date)}</span>
              <span className="pg-s-what">{r.name}</span>
              <span className="pg-s-num num">{fmtTime(r.time)}</span>
              <span className="pg-s-vdot num">{vdot(r.km * 1000, r.time).toFixed(1)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button className="p-link" onClick={onPbs}>
        All personal bests ›
      </button>
    </Card>
  );
}

/** The answers in brief, for Today on a computer: the goal, fitness and the aerobic engine, with a link to Progress. */
export function ProgressSummary({ plan, onOpen }: { plan: Plan; onOpen: () => void }) {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const f = useFitness(plan);
  const race = goalRace(plan, today);
  const r = useReadiness(plan, race);
  const aero = useMemo(() => (f ? aerobicTrend(runs, f.config.hrMax, today) : null), [runs, f, today]);
  if (!f) return null;
  const gap = r?.predicted != null && r.goal != null ? r.predicted - r.goal : null;
  const then = f.weekly.find((w) => w.week >= addDays(today, -91) && w.smooth != null)?.smooth ?? null;
  const a0 = aero?.points[0];
  const a1 = aero?.points[aero.points.length - 1];
  return (
    <button type="button" className="pg-sum" onClick={onOpen}>
      {race && r && (
        <span className="pg-sum-row">
          <small>{race.name}, race day</small>
          <b className="num">{r.predicted ? fmtTime(r.predicted) : "–"}</b>
          <i className={gap == null ? "" : gap <= 0 ? "up" : "down"}>{gap == null ? "" : gap <= 0 ? "on course" : `${fmtTime(gap)} off the goal`}</i>
        </span>
      )}
      <span className="pg-sum-row">
        <small>Fitness</small>
        <b className="num">{f.current != null ? f.current.toFixed(1) : "–"}</b>
        <i className={then != null && f.current != null && f.current >= then ? "up" : "down"}>{then != null && f.current != null ? `${signed(f.current - then, 1)} in 3 months` : ""}</i>
      </span>
      {a0 && a1 && a0 !== a1 && (
        <span className="pg-sum-row">
          <small>Easy pace at {aero!.ref} bpm</small>
          <b className="num">{fmtPace(a1.pace)}</b>
          <i className={a1.pace <= a0.pace ? "up" : "down"}>
            {Math.round(Math.abs(a1.pace - a0.pace))} s/km {a1.pace <= a0.pace ? "quicker" : "slower"} since {MON[+a0.month.slice(5) - 1]}
          </i>
        </span>
      )}
      <span className="p-link">Progress ›</span>
    </button>
  );
}
