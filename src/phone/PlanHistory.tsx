import { useEffect, useMemo, useRef, useState } from "react";
import { backend } from "@backend";
import { notifyChanged, useDataVersion } from "../core/events";
import { useShared } from "../core/useShared";
import { addDays, useToday } from "../core/time";
import { loadHealth } from "../modules/health/data";
import { firstChangeableMonday, loadPlanFile, mondayOf, type Plan } from "../modules/running/plan";
import { loadDetails } from "../modules/running/strava";
import { archiveFile, loadHistory, saveHistory, updateHistory, versionKey, versionLabel, type PlanHistory, type RecoveryDay } from "../modules/running/planHistory";
import { adherenceByBlock, adherenceByVersion, currentBuild, daysCsv, finished, longestBuild, rolling, streaks, weeklyHistory, weeksCsv, type HistWeek } from "../modules/running/historyStats";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { useCurrentFitness } from "../modules/running/useCurrentFitness";
import { useFitness } from "../modules/running/fitness";

/** Fitness on a date: the stored value then, else the weekly trend. */
export function useFitnessAt(plan: Plan | undefined): (d: string) => number | null {
  const cf = useCurrentFitness();
  const f = useFitness(plan);
  return useMemo(() => {
    const hist = cf?.state.history ?? [];
    const weekly = f?.weekly ?? [];
    return (d: string) => {
      const s = [...hist].reverse().find((h) => h.date <= d);
      if (s && hist[0] && d >= hist[0].date) return Math.round(s.vdot * 10) / 10;
      const w = [...weekly].reverse().find((p) => p.week <= d && p.smooth != null);
      return w?.smooth != null ? Math.round((w.smooth + (f?.shift ?? 0)) * 10) / 10 : null;
    };
  }, [cf, f]);
}

/**
 * Runs on opening the app: keeps plan versions in step, freezes finished weeks and stores finished blocks
 * (spec v1.6 §0b). Never changes the plan itself.
 */
export function PlanHistoryAuto() {
  const { plan, runs } = useRunningData();
  const overrides = useOverrides();
  const today = useToday();
  const fitnessAt = useFitnessAt(plan);
  const busy = useRef<string | null>(null);
  useEffect(() => {
    if (!plan || !runs || !overrides || !plan.weeks.length) return;
    console.info("[plan history] check", versionKey(plan), busy.current);
    const key = `${today}|${versionKey(plan)}|${plan.editedInApp ?? plan.exported}|${runs.length}|${overrides.size}`;
    if (busy.current === key) return;
    busy.current = key;
    void (async () => {
      const [h, health, details] = await Promise.all([loadHistory(), loadHealth(400).catch(() => []), loadDetails(addDays(today, -60)).catch(() => new Map())]);
      const recovery: RecoveryDay[] = health.map((x) => ({ date: x.date, hrv: x.hrv, rhr: x.rhr, sleep_secs: x.sleep_secs }));
      const r = updateHistory(h, plan, runs, overrides, today, { changeFrom: firstChangeableMonday(today), fitnessAt, recovery, details });
      if (!r.changed) return void console.info("[plan history] up to date", r.history.versions.map((v) => v.key).join(", "), "plan", versionKey(plan));
      // A plan built anew: the one before it is kept as it was (the app's undo copy).
      if (r.closed) {
        const { plan: file } = await loadPlanFile();
        if (file.previous) await backend.writeDataFile(archiveFile(r.closed.n), JSON.stringify(file.previous));
      }
      await saveHistory(r.history);
      console.info("[plan history] saved", r.history.versions.map((v) => `v${v.n} ${v.start}`).join(", "), Object.keys(r.history.weeks).length, "frozen weeks");
      await notifyChanged("history");
    })().catch((e) => {
      console.warn("[plan history]", e);
      busy.current = null;
    });
  }, [plan, runs, overrides, today, fitnessAt]);
  return null;
}

export function useHistory(): PlanHistory | undefined {
  const v = useDataVersion("history");
  return useShared(`plan-history:${v}`, loadHistory).data;
}

/** Hands a file over: the share sheet on a phone, a download elsewhere. */
async function saveText(name: string, text: string) {
  const file = new File([text], name, { type: "text/csv" });
  const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: name });
      return;
    } catch {
      /* cancelled, or not allowed: download instead */
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 1000);
}

/** "43 → 61 → 69 km", or its ends when it's long: "47 → 48 → 50 … 56 → 57 → 59 km". */
const kmTrail = (km: number[]) => (km.length <= 8 ? km.join(" → ") : `${km.slice(0, 3).join(" → ")} … ${km.slice(-3).join(" → ")}`) + " km";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
const dmy = (d: string) => `${dm(d)} ${d.slice(0, 4)}`;

/** Progress › History: everything you've run, across every plan. */
export function HistoryPage() {
  const today = useToday();
  const { runs } = useRunningData();
  const h = useHistory();
  const [sel, setSel] = useState<string | null>(null);
  const ws = useMemo(() => (runs && h ? finished(weeklyHistory(runs, h, mondayOf(today)), today) : []), [runs, h, today]);
  if (!h || !runs) return <div className="hs" aria-busy="true" />;
  if (!ws.length)
    return (
      <div className="hs">
        <p className="hs-empty">Your history starts with your first run.</p>
      </div>
    );
  const st = streaks(ws);
  const build = currentBuild(ws);
  const longest = longestBuild(ws);
  const byVersion = adherenceByVersion(h);
  const byBlock = adherenceByBlock(h);
  const pick = ws.find((w) => w.start === sel) ?? ws[ws.length - 1];
  return (
    <div className="hs">
      <section className="vz hs-card">
        <h2 className="vz-h">Every week</h2>
        <div className="hs-avgs">
          {([4, 12, 52] as const).map((n) => (
            <div key={n}>
              <b>{rolling(ws, n) ?? "–"}</b>
              <small>km a week, last {Math.min(n, ws.length)}</small>
            </div>
          ))}
        </div>
        <HistoryBars ws={ws} h={h} sel={pick.start} onPick={setSel} />
        <WeekLine w={pick} h={h} />
      </section>

      <section className="vz hs-card">
        <h2 className="vz-h">Streaks</h2>
        <div className="hs-streaks">
          <StreakTile label="weeks of 50 km+" s={st.km50} />
          <StreakTile label="weeks with every key session" s={st.allKeys} />
          <StreakTile label="weeks without a break" s={st.noGaps} />
        </div>
        <p className="hs-note">A break is three days or more in a row without a run. Streaks carry on across plan changes.</p>
      </section>

      {(build || longest) && (
        <section className="vz hs-card">
          <h2 className="vz-h">Unbroken build</h2>
          {build ? (
            <p className="hs-build">
              <span>
                {build.km.length} weeks from {dmy(build.start)}
              </span>
              <b>{kmTrail(build.km)}</b>
            </p>
          ) : (
            <p className="hs-note">No build running: last week dropped by more than 30% (or under 20 km) without the plan asking for it.</p>
          )}
          {longest && longest !== build && (longest.km.length > (build?.km.length ?? 0)) && (
            <p className="hs-build hs-build-old">
              <span>Longest: {longest.km.length} weeks from {dmy(longest.start)}</span>
              <b>{kmTrail(longest.km)}</b>
            </p>
          )}
        </section>
      )}

      {byVersion.length > 0 && (
        <section className="vz hs-card">
          <h2 className="vz-h">How closely you followed each plan</h2>
          <table className="hs-table">
            <thead>
              <tr>
                <th>Plan</th>
                <th>km</th>
                <th>Key</th>
                <th>Long</th>
              </tr>
            </thead>
            <tbody>
              {byVersion.map((a) => (
                <tr key={`v${a.version.n}`} className="hs-ver">
                  <th>{a.label}</th>
                  <td>{a.kmPct ?? "–"}%</td>
                  <td>{a.keyPct ?? "–"}%</td>
                  <td>{a.longPct ?? "–"}%</td>
                </tr>
              ))}
              {byBlock.map((a) => (
                <tr key={`${a.start}${a.label}`}>
                  <th>
                    {a.label}
                    <small>
                      {dm(a.start)} – {dm(a.end)}
                    </small>
                  </th>
                  <td>{a.kmPct ?? "–"}%</td>
                  <td>{a.keyPct ?? "–"}%</td>
                  <td>{a.longPct ?? "–"}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hs-note">Each week is scored against the plan you had that week, as it was then: km run (up to the plan), key sessions done, long runs done.</p>
        </section>
      )}

      {h.blocks.length > 0 && (
        <section className="vz hs-card">
          <h2 className="vz-h">Finished blocks</h2>
          <ul className="hs-blocks">
            {[...h.blocks].reverse().map((b) => (
              <li key={`${b.start}${b.name}`}>{b.text}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="vz hs-card hs-export">
        <h2 className="vz-h">Export</h2>
        <div className="hs-export-btns">
          <button type="button" className="btn" onClick={() => void saveText(`pacelife-weeks-${today}.csv`, weeksCsv(ws, h))}>
            Weeks (CSV)
          </button>
          <button type="button" className="btn" disabled={!Object.keys(h.weeks).length} onClick={() => void saveText(`pacelife-plan-days-${today}.csv`, daysCsv(h))}>
            Planned days (CSV)
          </button>
        </div>
      </section>
    </div>
  );
}

function StreakTile({ label, s }: { label: string; s: { now: number; best: number; since: string | null } }) {
  return (
    <div className="hs-streak">
      <b>{s.now}</b>
      <small>{label}</small>
      <span>{s.best > s.now ? `best ${s.best}` : s.now ? "your best" : " "}</span>
    </div>
  );
}

function HistoryBars({ ws, h, sel, onPick }: { ws: HistWeek[]; h: PlanHistory; sel: string; onPick: (s: string) => void }) {
  const max = Math.max(40, ...ws.map((w) => Math.max(w.km, w.plan?.plannedKm ?? 0)));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ left: ref.current.scrollWidth });
  }, [ws.length]);
  const starts = new Map(h.versions.map((v) => [mondayOf(v.start), v]));
  return (
    <div className="hs-scroll" ref={ref}>
      <div className="hs-bars" style={{ width: `${Math.max(100, ws.length * 14)}px` }}>
        {ws.map((w, i) => {
          const v = starts.get(w.start);
          const month = i === 0 || w.start.slice(5, 7) !== ws[i - 1].start.slice(5, 7);
          return (
            <button
              type="button"
              key={w.start}
              className={`hs-bar${w.plan ? " planned" : ""}${w.start === sel ? " on" : ""}`}
              onClick={() => onPick(w.start)}
              aria-label={`Week of ${dmy(w.start)}: ${w.km} km${w.plan ? `, planned ${w.plan.plannedKm}` : ""}`}
            >
              {w.plan && <i className="hs-plan" style={{ height: `${(w.plan.plannedKm / max) * 100}%` }} />}
              <i className="hs-ran" style={{ height: `${(w.km / max) * 100}%` }} />
              {v && <em className="hs-ver-mark">v{v.n}</em>}
              {month && w.start.slice(5, 7) === "01" ? <small className="hs-x">{w.start.slice(0, 4)}</small> : month && i % 1 === 0 ? <small className="hs-x hs-x-m">{MON[+w.start.slice(5, 7) - 1][0]}</small> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function WeekLine({ w, h }: { w: HistWeek; h: PlanHistory }) {
  const v = w.version != null ? h.versions.find((x) => x.n === w.version) : null;
  const p = w.plan;
  const keys = p?.keys.filter((k) => k.type !== "long") ?? [];
  return (
    <div className="hs-week">
      <b>Week of {dmy(w.start)}</b>
      <span>
        {w.km} km in {w.runs} run{w.runs === 1 ? "" : "s"}
        {p ? ` of ${p.plannedKm} planned · ${keys.filter((k) => k.status === "done").length}/${keys.length} key sessions` : " · before a plan"}
      </span>
      {v && p && <small>{versionLabel(v)} · {p.phase}</small>}
    </div>
  );
}
