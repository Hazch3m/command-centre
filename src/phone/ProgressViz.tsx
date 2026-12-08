import { useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { addDays, diffDays, parseKey } from "../core/time";
import type { Fitness } from "../modules/running/fitness";
import { forecastWeek } from "../modules/running/forecast";
import { mondayOf, type Plan, type PlanRace } from "../modules/running/plan";
import { fmtTime } from "../modules/running/pbs";
import type { Readiness } from "../modules/running/readiness";
import { fmtGap, type Ghost } from "../modules/running/status";
import type { Run } from "../modules/running/strava";
import { useChartWidth } from "./useChartWidth";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string) => `${parseKey(d).getDate()} ${MON[parseKey(d).getMonth()]}`;
const hm = (t: number) => {
  const m = Math.round(t / 60);
  return t >= 3600 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}` : fmtTime(t);
};

/**
 * Drag (or tap) across a chart to read it: the nearest point to your finger. Horizontal drags scrub; the page
 * still scrolls vertically (touch-action: pan-y), and the tab swipe leaves it alone (data-noswipe).
 */
function useScrub(xs: number[]) {
  const [i, setI] = useState<number | null>(null);
  const el = useRef<SVGSVGElement | null>(null);
  const pick = (e: RPointerEvent) => {
    const r = el.current?.getBoundingClientRect();
    if (!r || !xs.length) return;
    const vb = el.current!.viewBox.baseVal.width || r.width;
    const px = ((e.clientX - r.left) / r.width) * vb;
    let best = 0;
    for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k] - px) < Math.abs(xs[best] - px)) best = k;
    setI(best);
  };
  return {
    i,
    clear: () => setI(null),
    props: {
      ref: el,
      onPointerDown: (e: RPointerEvent) => {
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        pick(e);
      },
      onPointerMove: (e: RPointerEvent) => (e.buttons || e.pointerType === "touch" ? pick(e) : undefined),
      "data-noswipe": "",
      style: { touchAction: "pan-y" } as const,
    },
  };
}

// ---- The race: three times on one track ---------------------------------------------------------------------

type Which = "now" | "day" | "goal";

/** The goal race as a track: today's time, race day's and your goal on one line, the one you pick big. */
export function RaceTrack({ race, r, today }: { race: PlanRace; r: Readiness; today: string }) {
  const marks = ([
    ["now", "Today", r.now],
    ["day", "Race day", r.predicted],
    ["goal", "Goal", r.goal],
  ] as [Which, string, number | null][]).filter((m) => m[2] != null) as [Which, string, number][];
  const [pick, setPick] = useState<Which>(marks.some((m) => m[0] === "day") ? "day" : marks[0]?.[0] ?? "now");
  if (!marks.length) return null;
  const ts = marks.map((m) => m[2]).concat(r.range ?? []);
  const lo = Math.min(...ts);
  const hi = Math.max(...ts);
  const pad = Math.max(30, (hi - lo) * 0.15);
  // Faster is further along the track (to the right).
  const at = (t: number) => 6 + ((hi + pad - t) / (hi - lo + 2 * pad)) * 88;
  const cur = marks.find((m) => m[0] === pick) ?? marks[0];
  const weeks = Math.ceil(diffDays(today, race.date!) / 7);
  const gap = r.goal != null && r.predicted != null ? r.predicted - r.goal : null;
  return (
    <section className="vz vz-race" aria-label={`${race.name}: ${cur[1]} ${fmtTime(cur[2])}`}>
      <div className="vz-race-head">
        <span>{race.name}</span>
        <span className="vz-count num">
          <b>{weeks}</b> weeks
        </span>
      </div>
      <div className="vz-race-big num" key={pick}>
        {fmtTime(cur[2])}
      </div>
      <div className="vz-race-sub">
        {pick === "day" && gap != null ? (gap <= 0 ? "On course for your goal" : `${fmtTime(gap)} off your goal`) : pick === "now" ? "If you raced today" : pick === "goal" ? `Goal · ${day(race.date!)}` : "Race day, on plan"}
      </div>
      <div className="vz-track" aria-hidden="true">
        <i className="vz-lane" />
        {r.range && <i className="vz-band" style={{ left: `${at(r.range[1])}%`, width: `${Math.max(1, at(r.range[0]) - at(r.range[1]))}%` }} />}
        {marks.map(([k, , t]) => (
          <i key={k} className={`vz-pin vz-pin-${k}` + (k === pick ? " on" : "")} style={{ left: `${at(t)}%` }} />
        ))}
      </div>
      <div className="vz-seg" role="tablist">
        {marks.map(([k, label, t]) => (
          <button key={k} type="button" role="tab" aria-selected={k === pick} className={`vz-seg-${k}` + (k === pick ? " on" : "")} onClick={() => setPick(k)}>
            <small>{label}</small>
            <b className="num">{fmtTime(t)}</b>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---- Readiness: rings, one per part --------------------------------------------------------------------------

const PART_COLOUR: Record<string, string> = { volume: "var(--z-long)", long: "var(--z-easy)", specific: "var(--z-race)", taper: "var(--z-threshold)", ramp: "var(--z-vo2)" };

/** How ready the plan gets you, as rings: tap one to read it. */
export function ReadinessRings({ r }: { r: Readiness }) {
  const parts = r.parts.filter((p) => p.key === "volume" || p.key === "long" || p.key === "specific");
  const [on, setOn] = useState<string | null>(null);
  const sel = parts.find((p) => p.key === on) ?? null;
  const S = 168;
  const c = S / 2;
  const sw = 14;
  return (
    <section className="vz vz-rings" aria-label={`Race readiness ${r.score}%`}>
      <h2 className="vz-h">Race readiness</h2>
      <div className="vz-rings-body">
        <svg viewBox={`0 0 ${S} ${S}`} className="vz-ring-svg" role="img" aria-label={parts.map((p) => `${p.label} ${Math.round(p.pct)}%`).join(", ")}>
          {parts.map((p, k) => {
            const rad = c - sw / 2 - 2 - k * (sw + 5);
            const len = 2 * Math.PI * rad;
            const f = Math.max(0, Math.min(1, p.pct / 100));
            return (
              <g key={p.key} className={"vz-ring" + (on && on !== p.key ? " dim" : "")} onClick={() => setOn(on === p.key ? null : p.key)} style={{ ["--c" as string]: PART_COLOUR[p.key] }}>
                <circle cx={c} cy={c} r={rad} className="vz-ring-bg" strokeWidth={sw} />
                <circle cx={c} cy={c} r={rad} className="vz-ring-fg" strokeWidth={sw} strokeDasharray={`${len}`} style={{ ["--len" as string]: len, ["--off" as string]: len * (1 - f) }} transform={`rotate(-90 ${c} ${c})`} />
              </g>
            );
          })}
          <text x={c} y={c + 2} textAnchor="middle" className="vz-ring-n">
            {Math.round(sel ? sel.pct : r.score)}%
          </text>
          <text x={c} y={c + 20} textAnchor="middle" className="vz-ring-l">
            {sel ? sel.label.toLowerCase() : "on race day"}
          </text>
        </svg>
        <div className="vz-keys">
          {parts.map((p) => (
            <button key={p.key} type="button" className={"vz-key" + (on === p.key ? " on" : "")} style={{ ["--c" as string]: PART_COLOUR[p.key] }} onClick={() => setOn(on === p.key ? null : p.key)}>
              <i />
              <span>{p.label}</span>
              <b className="num">{Math.round(p.pct)}%</b>
            </button>
          ))}
        </div>
      </div>
      {sel && <p className="vz-cap">{sel.note}</p>}
    </section>
  );
}

// ---- You vs the ghost, scrubbable -------------------------------------------------------------------------------

/** You and your plan's ghost as race times; drag along it to compare any week. */
export function GhostRace({ g, today }: { g: Ghost; today: string }) {
  const [ref, W] = useChartWidth();
  const H = 150;
  const t0 = parseKey(g.from).getTime();
  const t1 = parseKey(g.race.date!).getTime();
  const x = (d: string) => 8 + ((parseKey(d).getTime() - t0) / Math.max(1, t1 - t0)) * (W - 16);
  const all = [...g.you, ...g.ghost].map((p) => p.t).concat(g.goalTime != null ? [g.goalTime] : []);
  const pad = Math.max(30, (Math.max(...all) - Math.min(...all)) * 0.1);
  const lo = Math.min(...all) - pad;
  const hi = Math.max(...all) + pad;
  // Faster is higher.
  const y = (t: number) => 10 + ((t - lo) / (hi - lo)) * (H - 20);
  const line = (ps: { date: string; t: number }[]) => ps.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)} ${y(p.t).toFixed(1)}`).join("");
  const xs = useMemo(() => g.ghost.map((p) => x(p.date)), [g, W]);
  const sc = useScrub(xs);
  const gp = sc.i != null ? g.ghost[sc.i] : null;
  const yp = gp ? g.you.reduce((a, p) => (Math.abs(diffDays(p.date, gp.date)) < Math.abs(diffDays(a.date, gp.date)) ? p : a), g.you[0]) : null;
  const youThere = yp && Math.abs(diffDays(yp.date, gp!.date)) <= 7 ? yp : null;
  const me = g.you[g.you.length - 1];
  const near = Math.abs(g.ahead) < 15;
  const area = `${line(g.ghost)} L${x(g.race.date!).toFixed(1)} ${H} L${x(g.ghost[0].date).toFixed(1)} ${H} Z`;
  return (
    <section className="vz vz-ghost">
      <div className="vz-row">
        <h2 className="vz-h">You vs your plan</h2>
        <span className={"vz-chip " + (near ? "ok" : g.ahead > 0 ? "good" : "warn")}>{near ? "On plan" : `${fmtGap(g.ahead)} ${g.ahead > 0 ? "ahead" : "behind"}`}</span>
      </div>
      <div className="vz-read num" aria-live="polite">
        {gp ? (
          <>
            <span>{day(gp.date)}</span>
            <span>
              <i className="ghost" /> {hm(gp.t)}
            </span>
            {youThere && (
              <span>
                <i className="you" /> {hm(youThere.t)}
              </span>
            )}
          </>
        ) : (
          <>
            <span>Race day ≈ {hm(g.atThisRate)}</span>
            <span className="muted">drag to compare</span>
          </>
        )}
      </div>
      <div ref={ref}>
        <svg {...sc.props} className="vz-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`You ${fmtGap(g.ahead)} ${g.ahead >= 0 ? "ahead of" : "behind"} your plan`} onPointerLeave={sc.clear}>
          <defs>
            <linearGradient id="vzg" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--z-race)" stopOpacity="0.28" />
              <stop offset="1" stopColor="var(--z-race)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill="url(#vzg)" />
          <line x1={x(today)} x2={x(today)} y1={4} y2={H - 4} className="vz-today" />
          <path d={line(g.ghost)} className="vz-ghostline" />
          <path d={line(g.you)} className="vz-youline" />
          <circle cx={x(me.date)} cy={y(me.t)} r={6} className="vz-me" />
          <text x={x(g.race.date!) - 4} y={y(g.goal) - 10} textAnchor="end" className="vz-ax">
            {hm(g.goal)}
          </text>
          <circle cx={x(g.race.date!)} cy={y(g.goal)} r={5} className="vz-flag" />
          {gp && (
            <>
              <line x1={x(gp.date)} x2={x(gp.date)} y1={0} y2={H} className="vz-cursor" />
              <circle cx={x(gp.date)} cy={y(gp.t)} r={5} className="vz-ghostdot" />
              {youThere && <circle cx={x(youThere.date)} cy={y(youThere.t)} r={5} className="vz-me" />}
            </>
          )}
        </svg>
      </div>
      <div className="vz-legend">
        <span>
          <i className="you" /> You
        </span>
        <span>
          <i className="ghost" /> Plan
        </span>
      </div>
    </section>
  );
}

// ---- Fitness, scrubbable ----------------------------------------------------------------------------------------

/** Your fitness over the last year: drag along it to read any week; races are the diamonds. */
export function FitnessLine({ f, today }: { f: Fitness; today: string }) {
  const [ref, W] = useChartWidth();
  const yearAgo = addDays(today, -364);
  const pts = useMemo(() => {
    const p = f.weekly.filter((w) => w.week >= yearAgo && w.smooth != null).map((w) => ({ d: w.week, v: w.smooth! }));
    if (f.current != null && p.length && p[p.length - 1].d < today) p.push({ d: today, v: f.current });
    return p;
  }, [f, yearAgo, today]);
  const H = 130;
  const from = pts[0]?.d ?? yearAgo;
  const span = Math.max(1, diffDays(from, today));
  const x = (d: string) => 8 + (diffDays(from, d) / span) * (W - 16);
  const races = f.races.filter((r) => r.date >= from);
  const vals = [...pts.map((p) => p.v), ...races.map((r) => r.vdot)];
  const lo = Math.floor(Math.min(...vals, 99) - 1);
  const hi = Math.ceil(Math.max(...vals, 0) + 1);
  const y = (v: number) => 8 + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - 16);
  const xs = useMemo(() => pts.map((p) => x(p.d)), [pts, W]);
  const sc = useScrub(xs);
  if (pts.length < 2) return null;
  const now = f.current ?? pts[pts.length - 1].v;
  const then = pts.find((p) => p.d >= addDays(today, -91))?.v ?? pts[0].v;
  const p = sc.i != null ? pts[sc.i] : null;
  const race = p ? races.find((r) => Math.abs(diffDays(r.date, p.d)) <= 4) : null;
  const line = pts.map((q, i) => `${i ? "L" : "M"}${x(q.d).toFixed(1)} ${y(q.v).toFixed(1)}`).join("");
  const area = `${line} L${x(pts[pts.length - 1].d).toFixed(1)} ${H} L${x(pts[0].d).toFixed(1)} ${H} Z`;
  const months: string[] = [];
  for (let d = addDays(from, 1); d <= today; d = addDays(d, 1)) if (parseKey(d).getDate() === 1 && parseKey(d).getMonth() % 3 === 0) months.push(d);
  return (
    <section className="vz vz-fit">
      <div className="vz-row">
        <h2 className="vz-h">Fitness</h2>
        <span className={"vz-chip " + (now - then >= 0.05 ? "good" : now - then <= -0.05 ? "warn" : "ok")}>
          {now - then >= 0 ? "+" : "−"}
          {Math.abs(now - then).toFixed(1)} in 3 months
        </span>
      </div>
      <div className="vz-fit-big num">
        <b>{(p ? p.v : now).toFixed(1)}</b>
        <span>{p ? (race ? `${race.name}, ${day(p.d)}` : day(p.d)) : "VDOT now"}</span>
      </div>
      <div ref={ref}>
        <svg {...sc.props} className="vz-chart" viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label={`Fitness ${now.toFixed(1)}`} onPointerLeave={sc.clear}>
          <defs>
            <linearGradient id="vzf" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity="0.3" />
              <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill="url(#vzf)" />
          <path d={line} className="vz-fitline" />
          {races.map((r) => (
            <rect key={r.date + r.name} x={x(r.date) - 4} y={y(r.vdot) - 4} width={8} height={8} transform={`rotate(45 ${x(r.date)} ${y(r.vdot)})`} className="vz-race-d" />
          ))}
          <circle cx={x(pts[pts.length - 1].d)} cy={y(pts[pts.length - 1].v)} r={5} className="vz-now" />
          {p && (
            <>
              <line x1={x(p.d)} x2={x(p.d)} y1={0} y2={H} className="vz-cursor" />
              <circle cx={x(p.d)} cy={y(p.v)} r={6} className="vz-now" />
            </>
          )}
          {months.map((d) => (
            <text key={d} x={x(d)} y={H + 12} textAnchor="middle" className="vz-ax">
              {MON[parseKey(d).getMonth()]}
            </text>
          ))}
        </svg>
      </div>
    </section>
  );
}

// ---- Weekly km: done against planned, tap a week ---------------------------------------------------------------

/** The last twelve weeks: each bar what you ran, its outline what the plan asked; tap a bar for its numbers. */
export function VolumeBars({ plan, runs, overrides, today }: { plan: Plan; runs: Run[]; overrides?: Map<string, string>; today: string }) {
  const weeks = useMemo(() => {
    const out: { m: string; done: number; planned: number }[] = [];
    const m0 = mondayOf(today);
    for (let k = 11; k >= 0; k--) {
      const m = addDays(m0, -7 * k);
      const fw = forecastWeek(plan, m, runs, overrides);
      out.push({ m, done: fw.actualKm, planned: fw.plannedKm ?? 0 });
    }
    return out;
  }, [plan, runs, overrides, today]);
  const [on, setOn] = useState<number>(weeks.length - 1);
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.done, w.planned)));
  const w = weeks[on];
  const avg = weeks.slice(-5, -1).reduce((a, x) => a + x.done, 0) / 4;
  return (
    <section className="vz vz-vol">
      <div className="vz-row">
        <h2 className="vz-h">Weekly km</h2>
        <span className="vz-chip ok num">{Math.round(avg)} km a week, last 4</span>
      </div>
      <div className="vz-fit-big num">
        <b>{w.done.toFixed(0)}</b>
        <span>
          {w.planned ? `of ${Math.round(w.planned)} km · ` : "km · "}
          {on === weeks.length - 1 ? "this week" : `week of ${day(w.m)}`}
        </span>
      </div>
      <div className="vz-bars" data-noswipe>
        {weeks.map((x, k) => (
          <button key={x.m} type="button" className={"vz-bar" + (k === on ? " on" : "") + (x.planned && x.done >= x.planned * 0.9 ? " hit" : "")} onClick={() => setOn(k)} aria-label={`Week of ${day(x.m)}: ${x.done.toFixed(0)} km${x.planned ? ` of ${Math.round(x.planned)}` : ""}`}>
            {x.planned > 0 && <i className="vz-bar-plan" style={{ height: `${(x.planned / max) * 100}%` }} />}
            <i className="vz-bar-done" style={{ height: `${Math.max(2, (x.done / max) * 100)}%` }} />
          </button>
        ))}
      </div>
    </section>
  );
}
