import { Note } from "./common";
import { useEffect, useMemo, useRef, useState } from "react";
import { kvGet, kvSet } from "../core/db";
import { notifyChanged, useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { addDays, useToday } from "../core/time";
import { loadHealth } from "../modules/health/data";
import { forecastWeek } from "../modules/running/forecast";
import { loadFitnessConfig } from "../modules/running/fitness";
import { projectRace } from "../modules/running/currentNow";
import { raceKmFor } from "../modules/running/forecast";
import { loadPlanFile, mondayOf, savePlanChanges, type Plan } from "../modules/running/plan";
import { loadDetails, loadOtherActivities, type Run } from "../modules/running/strava";
import { msDefaults } from "../modules/running/msMethod";
import { nextMonday, updateMs, type FitnessNow } from "../modules/running/msSwitch";
import { dueReviews, fmtPace, fmtTime, measureBaseline, methodCheck, whatChanged, type Action, type Baseline, type BlockReview, type Inputs, type Light, type Niggle, type Point, type Signal, type WeeklyLights } from "../modules/running/methodCheck";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { useHistory } from "./PlanHistory";
import type { PlanHistory } from "../modules/running/planHistory";

const BASELINE = "method.baseline.v1";
const WEEKLY = "method.weekly.v1";
const BLOCKS = "method.reviews.v1";
const NIGGLES = "method.niggles.v1";

interface Stored {
  baseline: Baseline | null;
  weekly: WeeklyLights[];
  blocks: BlockReview[];
  niggles: Niggle[];
}
async function loadStored(): Promise<Stored> {
  const [baseline, weekly, blocks, niggles] = await Promise.all([kvGet<Baseline | null>(BASELINE, null), kvGet<WeeklyLights[]>(WEEKLY, []), kvGet<BlockReview[]>(BLOCKS, []), kvGet<Niggle[]>(NIGGLES, [])]);
  return { baseline, weekly, blocks, niggles };
}
function useStored() {
  const v = useDataVersion("method");
  return useShared(`method:${v}`, loadStored).data;
}

/** What the method check reads, gathered once per data change. */
function useInputs(plan: Plan | undefined, runs: Run[] | undefined, h: PlanHistory | undefined, st: Stored | undefined): Inputs | null {
  const today = useToday();
  const overrides = useOverrides();
  const rv = useDataVersion("running");
  const extra = useShared(`method-inputs:${rv}:${today}`, async () => {
    const from = addDays(today, -200);
    const [details, health, others, cfg] = await Promise.all([loadDetails(from), loadHealth(400).catch(() => []), loadOtherActivities(addDays(today, -60)), loadFitnessConfig().catch(() => null)]);
    return { details, health, others, hr: { hrMax: cfg?.hrMax ?? 190, hrRest: cfg?.hrRest ?? 50 } };
  }).data;
  return useMemo(() => {
    if (!plan || !runs || !extra || !st) return null;
    const cache = new Map<string, string | null>();
    const plannedOn = (date: string) => {
      if (cache.has(date)) return cache.get(date)!;
      const fw = h?.weeks[mondayOf(date)];
      let t: string | null = fw?.days.find((d) => d.date === date)?.text ?? null;
      if (!fw) {
        const w = forecastWeek(plan, mondayOf(date), [], overrides);
        for (const d of w.days) cache.set(d.date, d.text || null);
        t = cache.get(date) ?? null;
      }
      cache.set(date, t);
      return t;
    };
    return { runs: runs.filter((r) => r.date >= addDays(today, -200)), details: extra.details, plannedOn, health: extra.health, others: extra.others, history: h ?? null, niggles: st.niggles, hr: extra.hr, races: plan.races, today };
  }, [plan, runs, extra, st, h, overrides, today]);
}

/** The marathon-pace reference: the plan's MP at its start (the spec's 4:03). */
function refPaceOf(plan: Plan): number {
  const m = /(\d):(\d\d)/.exec(plan.paces.find((p) => /^Marathon/i.test(p.zone))?.now ?? "");
  return m ? +m[1] * 60 + +m[2] : 243;
}

/**
 * Runs on opening the app with the MS method: stores the baseline once, the Monday lights, and the 4-weekly block
 * review (spec v1.6 §1, §3).
 */
export function MethodAuto() {
  const { plan, runs } = useRunningData();
  const h = useHistory();
  const st = useStored();
  const cf = useCurrentFitness();
  const x = useInputs(plan, runs, h, st);
  const busy = useRef<string | null>(null);
  useEffect(() => {
    if (!plan || plan.built?.method !== "ms" || !x || !st || !cf) return;
    const key = `${x.today}|${st.baseline?.setOn}|${st.weekly.length}|${st.blocks.length}`;
    if (busy.current === key) return;
    busy.current = key;
    void (async () => {
      let b = st.baseline;
      if (!b) {
        b = measureBaseline(x, {
          speedVdot: cf.speed,
          gap: cf.gapNow,
          refPace: refPaceOf(plan),
          methodStart: plan.built!.start,
          predict: (r) => (r.date ? projectRace(plan, cf.speed, cf.gapNow, (raceKmFor(r) ?? 10) * 1000, r.date, x.today).day : null),
        });
        await kvSet(BASELINE, b);
      }
      const due = dueReviews(b, x.today, st.weekly, st.blocks);
      if (!due.week && !due.block) return void (b !== st.baseline && (await notifyChanged("method")));
      const mc = methodCheck(x, b);
      if (due.week) {
        const ids = Object.keys(mc.signals) as Signal["id"][];
        const w: WeeklyLights = { monday: due.week, lights: Object.fromEntries(ids.map((i) => [i, mc.signals[i].light])) as WeeklyLights["lights"], lines: Object.fromEntries(ids.map((i) => [i, mc.signals[i].line])) as WeeklyLights["lines"] };
        await kvSet(WEEKLY, [...st.weekly, w].slice(-104));
      }
      if (due.block) await kvSet(BLOCKS, [...st.blocks, { from: due.block, on: x.today, verdict: mc.review.verdict, line: mc.review.line, actions: mc.review.actions.map((a) => a.id) }]);
      await notifyChanged("method");
    })().catch(() => (busy.current = null));
  }, [plan, x, st, cf]);
  return null;
}

const LIGHT_WORD: Record<Light, string> = { green: "On track", amber: "Adjust", red: "Step back", none: "Waiting" };

/** Progress › Method: is the method working? */
export function MethodPage() {
  const today = useToday();
  const { plan, runs } = useRunningData();
  const h = useHistory();
  const st = useStored();
  const cf = useCurrentFitness();
  const x = useInputs(plan, runs, h, st);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showReview, setShowReview] = useState(false);
  const b = st?.baseline ?? null;
  const mc = useMemo(() => (x && b ? methodCheck(x, b) : null), [x, b]);
  if (!plan || !st) return <div className="mk" aria-busy="true" />;
  if (plan.built?.method !== "ms" && !b)
    return (
      <div className="mk">
        <section className="vz">
          <h2 className="vz-h">Method check</h2>
          <p className="mk-lede">Once your plan is on the volume + marathon-specific method (Plan › Plan › Method), this tracks whether it's working: marathon-pace heart rate, long-run durability, easy-run efficiency, threshold and speed checks, your races, and recovery.</p>
        </section>
      </div>
    );
  if (!b || !mc || !x)
    return (
      <div className="mk">
        <section className="vz">
          <h2 className="vz-h">Method check</h2>
          <p className="mk-lede">Measuring your baseline from the last weeks of training…</p>
        </section>
      </div>
    );
  const fit: FitnessNow | null = cf ? { speed: cf.speed, gap: cf.gapNow, lthr: cf.lthr, hrMax: cf.hrMax } : null;
  const act = (a: Action) => {
    if (a.id === "method-review") return setShowReview(true);
    if (!fit || !runs) return;
    setBusy(a.id);
    setErr(null);
    const from = nextMonday(today);
    const p =
      a.id === "mp-cut"
        ? updateMs({ mpCut: { from, weeks: 2 } }, fit, runs, today)
        : a.id === "add-vo2"
          ? updateMs({ vo2: "2w", vo2Until: null }, fit, runs, today)
          : loadPlanFile().then(({ plan: f }) => savePlanChanges({ weeks: { ...(f.changes?.weeks ?? {}), [from]: "easier" } }));
    void p
      .then(async () => {
        const last = st.blocks[st.blocks.length - 1];
        if (last) await kvSet(BLOCKS, [...st.blocks.slice(0, -1), { ...last, done: [...(last.done ?? []), a.id] }]);
        await notifyChanged("running");
        await notifyChanged("method");
      })
      .catch((e) => setErr(String((e as Error)?.message ?? e)))
      .finally(() => setBusy(null));
  };
  const lastBlock = st.blocks[st.blocks.length - 1];
  const started = today >= b.methodStart;
  const sigs = (["A", "B", "C", "D", "E", "F", "G"] as const).map((i) => mc.signals[i]);
  const lightCount = (l: Light) => sigs.filter((s) => s.light === l).length;
  const verdict = mc.review.verdict;
  const doneIds = new Set(lastBlock?.done ?? []);
  const ms = plan.built?.ms ?? (plan.built ? msDefaults(plan.built.start) : null);
  return (
    <div className="mk">
      <section className={`vz mk-verdict v-${started ? (verdict ?? "none") : "none"}`}>
        <div className="vz-row">
          <h2 className="vz-h">Is it working?</h2>
          <span className="mk-dots" aria-label={`${lightCount("green")} green, ${lightCount("amber")} amber, ${lightCount("red")} red`}>
            {sigs.map((s) => (
              <i key={s.id} className={`l-${s.light}`} title={`${s.id}: ${s.name}`}>
                {s.id}
              </i>
            ))}
          </span>
        </div>
        <p className="mk-big">{!started ? `Starts ${dm(b.methodStart)}` : verdict ? LIGHT_WORD[verdict] : "Too early to say"}</p>
        <p className="mk-lede">{started ? mc.review.line : `The baseline is stored (${dm(b.setOn)}). Signals below compare your training against it; the first block review is 4 weeks after ${dm(b.methodStart)}.`}</p>
        {started && mc.review.actions.length > 0 && (
          <div className="mk-acts">
            {mc.review.actions.map((a) => (
              <div key={a.id} className="mk-act">
                <p>{a.why}</p>
                <button type="button" className="mk-go" disabled={!!busy || doneIds.has(a.id) || (a.id === "add-vo2" && ms?.vo2 === "2w" && ms.vo2Until == null)} onClick={() => act(a)}>
                  {doneIds.has(a.id) ? "Done" : busy === a.id ? "Changing…" : a.label}
                </button>
              </div>
            ))}
          </div>
        )}
        {err && <p className="mc-err">{err}</p>}
      </section>

      {showReview && <MethodReview x={x} b={b} onClose={() => setShowReview(false)} />}

      <section className="vz">
        <h2 className="vz-h">Signals</h2>
        <ul className="mk-sigs">
          {sigs.map((s) => (
            <li key={s.id} className={`l-${s.light}`}>
              <span className="mk-sig-dot">{s.id}</span>
              <div>
                <b>{s.name}</b>
                <p>{s.line}</p>
              </div>
              {s.points.length >= 2 && s.unit && <Spark points={s.points} base={s.baseline} lowerBetter={s.lowerBetter} />}
            </li>
          ))}
        </ul>
      </section>

      {mc.checkpoints.length > 0 && (
        <section className="vz">
          <h2 className="vz-h">Checkpoint races</h2>
          <table className="hs-table mk-cp">
            <thead>
              <tr>
                <th>Race</th>
                <th>Expected</th>
                <th>Flag</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {mc.checkpoints.map((c) => (
                <tr key={c.date + c.name} className={c.flagged ? "flag" : c.time ? "ok" : ""}>
                  <th>
                    {c.name}
                    <small>{dm(c.date)}</small>
                  </th>
                  <td>{fmtTime(c.expected)}</td>
                  <td>{fmtTime(c.flag)}</td>
                  <td>{c.time ? fmtTime(c.time) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Note>Expected: the predictions on the day the baseline was stored. Two races slower than their flags in a row open a method review.</Note>
        </section>
      )}

      <Niggles niggles={st.niggles} today={today} />

      {st.weekly.length > 0 && (
        <section className="vz">
          <h2 className="vz-h">Mondays</h2>
          <div className="mk-weeks">
            {st.weekly.slice(-10).map((w) => (
              <div key={w.monday}>
                <small>{dm(w.monday)}</small>
                {(Object.keys(w.lights) as Signal["id"][]).map((i) => (
                  <i key={i} className={`l-${w.lights[i]}`} title={`${i}: ${w.lines[i]}`} />
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      <details className="vz mk-base">
        <summary className="vz-h">Baseline</summary>
        <dl>
          <dt>Speed fitness</dt>
          <dd>{b.speedVdot.toFixed(1)}</dd>
          <dt>Marathon fitness</dt>
          <dd>
            {b.marathonVdot.toFixed(1)} (gap {b.gap.toFixed(1)})
          </dd>
          <dt>Marathon-pace HR at {fmtPace(b.refPace)}</dt>
          <dd>{b.mpHrAtRef != null ? Math.round(b.mpHrAtRef) : "–"}</dd>
          <dt>Threshold at HR 183–185</dt>
          <dd>{b.thresholdPace ? `${fmtPace(b.thresholdPace)}/km` : "–"}</dd>
          <dt>Pace at HR 145</dt>
          <dd>{b.easyPaceAt145 ? `${fmtPace(b.easyPaceAt145)}/km` : "–"}</dd>
          <dt>Long-run drift</dt>
          <dd>{b.longDrift != null ? `${b.longDrift}%` : "–"}</dd>
          <dt>5 × 1 km</dt>
          <dd>{b.speedPace ? `${fmtPace(b.speedPace)}/km${b.speedHr ? ` at ${b.speedHr}` : ""}` : "–"}</dd>
          <dt>4-week volume</dt>
          <dd>{b.vol4} km a week</dd>
          <dt>HRV, resting HR</dt>
          <dd>
            {b.hrv7 ?? "–"}, {b.rhr30 ?? "–"}
          </dd>
        </dl>
        <Note>Stored {dm(b.setOn)}; heart rate is normalised with {b.k} bpm per m/s from your own runs.</Note>
        {today < b.methodStart && (
          <button type="button" className="mc-cancel" onClick={() => void kvSet(BASELINE, null).then(() => notifyChanged("method"))}>
            Measure again
          </button>
        )}
      </details>
    </div>
  );
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;

function Spark({ points, base, lowerBetter }: { points: Point[]; base: number | null; lowerBetter: boolean }) {
  const vs = points.map((p) => p.value).concat(base != null ? [base] : []);
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  const W = 72;
  const H = 28;
  const y = (v: number) => (hi === lo ? H / 2 : 3 + ((lowerBetter ? v - lo : hi - v) / (hi - lo)) * (H - 6));
  const x = (i: number) => (points.length === 1 ? W / 2 : 3 + (i / (points.length - 1)) * (W - 6));
  return (
    <svg className="mk-spark" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {base != null && <line x1="0" x2={W} y1={y(base)} y2={y(base)} className="mk-spark-base" />}
      <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} />
      <circle cx={x(points.length - 1)} cy={y(points[points.length - 1].value)} r="2.5" />
    </svg>
  );
}

function Niggles({ niggles, today }: { niggles: Niggle[]; today: string }) {
  const todays = niggles.find((n) => n.date === today)?.level ?? null;
  const set = async (level: Niggle["level"]) => {
    await kvSet(NIGGLES, [...niggles.filter((n) => n.date !== today), { date: today, level }].slice(-400));
    await notifyChanged("method");
  };
  const opts: { id: Niggle["level"]; label: string }[] = [
    { id: "none", label: "None" },
    { id: "mild", label: "Mild" },
    { id: "affects", label: "Affects running" },
  ];
  return (
    <section className="vz">
      <h2 className="vz-h">Niggles today</h2>
      <div className="mc-seg" role="radiogroup" aria-label="Niggles today">
        {opts.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={todays === o.id} className={todays === o.id ? "on" : ""} onClick={() => void set(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function MethodReview({ x, b, onClose }: { x: Inputs; b: Baseline; onClose: () => void }) {
  const c = whatChanged(x, b);
  const row = (label: string, v: { before: number | null; since: number | null }, unit: string) => (
    <tr>
      <th>{label}</th>
      <td>{v.before ?? "–"}{unit}</td>
      <td>{v.since ?? "–"}{unit}</td>
    </tr>
  );
  return (
    <section className="vz mk-review">
      <div className="vz-row">
        <h2 className="vz-h">Method review</h2>
        <button type="button" className="mc-cancel" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="mk-lede">Two checkpoint races in a row came in slower than their flags. What changed since the method started:</p>
      <table className="hs-table">
        <thead>
          <tr>
            <th />
            <th>12 weeks before</th>
            <th>Since</th>
          </tr>
        </thead>
        <tbody>
          {row("Volume", c.kmPerWeek, " km/wk")}
          {row("Marathon pace", c.mpKmPerWeek, " km/wk")}
          {row("Sleep", c.sleepH, " h")}
          {row("Breaks (3+ days off)", c.breaks, "")}
        </tbody>
      </table>
      <p className="mk-lede">The suggestion: go back to the standard structure from your v1.2 plan, with more VO2 max and threshold. Build it from the gear (top left) › Your plan and races › Build a plan; your history keeps both versions.</p>
    </section>
  );
}
