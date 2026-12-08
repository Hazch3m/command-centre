import { useMemo } from "react";
import { useDataVersion } from "../core/events";
import { addDays, diffDays, parseKey, useToday } from "../core/time";
import { useShared } from "../core/useShared";
import { loadHealth } from "../modules/health/data";
import { useFitness } from "../modules/running/fitness";
import type { ForecastDay } from "../modules/running/forecast";
import type { Plan } from "../modules/running/plan";
import { fmtTime } from "../modules/running/pbs";
import { fatigueFlags } from "../modules/running/replanChecks";
import { fitnessGauge, fmtGap, freshGauge, ghostPath, ghostRun, trainingGauge } from "../modules/running/status";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { usePhoneNav, useReadiness } from "./common";
import { useChartWidth } from "./useChartWidth";

/*
 * The cockpit: the top of Today. Two tiles side by side (you against your plan's ghost, and today's run),
 * then three gauges (fitness, training, freshness). Everything a tap from its detail.
 */

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Everything "how am I doing" needs, worked out once. */
export function useStatus() {
  const today = useToday();
  const { plan, runs = [] } = useRunningData();
  const overrides = useOverrides();
  const f = useFitness(plan);
  const hv = useDataVersion("health");
  const health = useShared(`health40:${hv}:${today}`, () => loadHealth(40)).data;
  const readiness = useReadiness(today);
  // Your current fitness (spec v1.3): the number the paces come from.
  const cf = useCurrentFitness();
  return useMemo(() => {
    if (!plan || !f) return null;
    const ghost = ghostRun(plan, f, today, cf?.state.vdot);
    const training = trainingGauge(plan, runs, today, overrides);
    const flags = fatigueFlags({ plan, today, runs, health: health ?? [] });
    const fresh = freshGauge(flags, f.load, readiness ? { score: readiness.score, level: readiness.level } : null);
    const fitness = fitnessGauge(f, today, ghostPath(plan, f, today), cf?.state.vdot);
    return { ghost, training, fresh, fitness, f, today };
  }, [plan, f, runs, overrides, health, readiness, today, cf]);
}

/**
 * How you're doing, in one quiet card: you against your plan's ghost on one line, then fitness, training
 * and recovery side by side. Each is a tap from its detail.
 */
export function Cockpit({ noGhost }: { plan?: Plan; todayRun?: ForecastDay; tomorrowRun?: ForecastDay; noGhost?: boolean }) {
  const s = useStatus();
  const nav = usePhoneNav();
  const today = useToday();
  const toProgress = () => nav.setTab("stats");
  if (!s) return null;
  const g = s.ghost;
  const days = g ? diffDays(today, g.race.date!) : null;
  const near = g ? Math.abs(g.ahead) < 15 : false;
  const tone = !g ? "" : near ? "ck-ok" : g.ahead >= 0 ? "ck-good" : "ck-warn";
  return (
    <section className="gl" aria-label="How you're doing">
      {g && !noGhost && (
        <button type="button" className={"gl-ghost " + tone} onClick={toProgress}>
          <span className="gl-race">
            {g.race.name} · {days} days
          </span>
          <span className="gl-verdict">
            <b>{near ? "On plan" : g.ahead >= 0 ? `${fmtGap(g.ahead)} ahead` : `${fmtGap(g.ahead)} behind`}</b>
            <span className="num">≈ {fmtTime(g.atThisRate)}</span>
          </span>
          <span className="p-chev" aria-hidden="true">
            ›
          </span>
        </button>
      )}
      <div className="gl-row">
        <button type="button" className="gl-g" onClick={toProgress}>
          <small>Fitness</small>
          <b className="num">{s.fitness ? s.fitness.value.toFixed(1) : "–"}</b>
          <i className={"num " + (s.fitness?.change == null ? "" : s.fitness.change >= 0.05 ? "up" : s.fitness.change <= -0.05 ? "down" : "")}>
            {s.fitness?.change == null ? "VDOT" : `${s.fitness.change >= 0 ? "+" : "−"}${Math.abs(s.fitness.change).toFixed(1)} in 4 wk`}
          </i>
        </button>
        <button type="button" className="gl-g" onClick={toProgress}>
          <small>Training</small>
          <b className="num">{s.training.share != null ? `${Math.round(s.training.share * 100)}%` : `${s.training.avgKm} km`}</b>
          <i className="num">{s.training.share == null ? "a week, last 4" : "of plan, 4 wk"}</i>
        </button>
        <button type="button" className={"gl-g ck-" + s.fresh.tone} onClick={() => nav.push("health")}>
          <small>Recovery</small>
          <b>{s.fresh.label}</b>
          <i>{s.fresh.short}</i>
        </button>
      </div>
    </section>
  );
}

/** Progress → the race against the ghost in full: both paths to race day, the goal, and what the gap means. */
export function GhostCard() {
  const s = useStatus();
  const [ref, W] = useChartWidth();
  const g = s?.ghost;
  if (!g) return null;
  const H = 150;
  const all = [...g.you, ...g.ghost].map((p) => p.t).concat(g.goalTime != null ? [g.goalTime] : []);
  const pad = Math.max(30, (Math.max(...all) - Math.min(...all)) * 0.08);
  const lo = Math.min(...all) - pad;
  const hi = Math.max(...all) + pad;
  const t0 = parseKey(g.from).getTime();
  const t1 = parseKey(g.race.date!).getTime();
  const L = 44;
  const x = (d: string) => L + ((parseKey(d).getTime() - t0) / Math.max(1, t1 - t0)) * (W - L - 12);
  const y = (t: number) => 8 + ((t - lo) / (hi - lo)) * (H - 16);
  const line = (ps: { date: string; t: number }[]) => ps.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)} ${y(p.t).toFixed(1)}`).join("");
  const step = hi - lo > 1800 ? 600 : hi - lo > 600 ? 300 : 60;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  const months: string[] = [];
  for (let d = g.from; d <= g.race.date!; d = addDays(d, 1)) if (parseKey(d).getDate() === 1) months.push(d);
  const me = g.you[g.you.length - 1];
  const ghostMe = g.ghost.reduce((a, p) => (Math.abs(diffDays(p.date, s!.today)) < Math.abs(diffDays(a.date, s!.today)) ? p : a), g.ghost[0]);
  const near = Math.abs(g.ahead) < 15;
  const hm = (t: number) => {
    const m = Math.round(t / 60);
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  };
  return (
    <section className="pg-card ck-ghostcard">
      <div className="pg-goal-head">
        <h2>You vs your plan</h2>
        <span className="muted">{g.race.name}</span>
      </div>
      <p className="pg-verdict">{near ? "Right where your plan expects" : `${fmtGap(g.ahead)} ${g.ahead > 0 ? "fitter than" : "behind"} your plan, at ${g.race.name}'s distance`}</p>
      <svg ref={ref} className="pg-chart" viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label="Your fitness and your plan's path to race day, as race times">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - 4} y1={y(t)} y2={y(t)} className="pg-grid" />
            <text x={L - 6} y={y(t) + 3} textAnchor="end" className="pg-axis">
              {g.goal > 3600 ? hm(t) : fmtTime(t)}
            </text>
          </g>
        ))}
        {months.map((d) => (
          <text key={d} x={x(d)} y={H + 12} textAnchor="middle" className="pg-axis">
            {MON[parseKey(d).getMonth()]}
          </text>
        ))}
        <line x1={x(s!.today)} x2={x(s!.today)} y1={4} y2={H - 4} className="ck-todayline" />
        <path d={line(g.ghost)} className="ck-ghostline" />
        <path d={line(g.you)} className="ck-youline" />
        <circle cx={x(ghostMe.date)} cy={y(ghostMe.t)} r={4} className="ck-ghostdot" />
        <circle cx={x(me.date)} cy={y(me.t)} r={5} className="ck-me" />
        <circle cx={x(g.race.date!)} cy={y(g.goal)} r={4} className="ck-flag" />
        <text x={x(g.race.date!) - 6} y={y(g.goal) - 8} textAnchor="end" className="pg-axis ck-flagtext">
          Plan {fmtTime(g.goal)}
        </text>
        {g.goalTime != null && Math.abs(g.goalTime - g.goal) > 20 && (
          <>
            <line x1={x(g.race.date!) - 22} x2={x(g.race.date!) + 4} y1={y(g.goalTime)} y2={y(g.goalTime)} className="ck-goalline" />
            <text x={x(g.race.date!) - 26} y={y(g.goalTime) + 3} textAnchor="end" className="pg-axis">
              Goal {fmtTime(g.goalTime)}
            </text>
          </>
        )}
      </svg>
      <div className="ck-legend">
        <span>
          <i className="you" /> You
        </span>
        <span>
          <i className="ghost" /> Your plan's ghost
        </span>
      </div>
      <p className="pg-note">
        The ghost is your plan on legs: each week it has the fitness the plan's paces are set from, rising to what the plan aims for on race day. This week it would run {g.race.name} in {fmtTime(g.ghostNow)}; on today's fitness you'd run {fmtTime(g.youNow)}. Keep that gap and race day is about <b>{fmtTime(g.atThisRate)}</b>
        {g.goalTime != null ? ` (your goal: ${fmtTime(g.goalTime)})` : ""}. Times are fitness alone, as if the endurance were all there; the race prediction above also counts long runs and volume.
      </p>
    </section>
  );
}
