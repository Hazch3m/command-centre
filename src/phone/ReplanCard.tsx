import { useMemo, useState, type ReactNode } from "react";
import { addDays, useToday } from "../core/time";
import { useDataVersion } from "../core/events";
import { useQuery } from "../core/useQuery";
import { loadHealth } from "../modules/health/data";
import { useFitness } from "../modules/running/fitness";
import { firstChangeableMonday, mondayOf, savePlan, type Plan } from "../modules/running/plan";
import { summarizeHistory } from "../modules/running/planBuilder";
import { reasonsKey, replan, replanDiff, replanReasons } from "../modules/running/replan";
import { capCheck, DEFAULT_GAP, fatigueFlags, lighterNextWeek, paceText, racePaceCheck, withRacePace } from "../modules/running/replanChecks";
import { loadDetails } from "../modules/running/strava";
import { useOverrides, useRunningData } from "../modules/running/useRunning";
import { setFitness } from "../modules/running/currentFitness";
import { applyFitness, useCurrentFitness } from "../modules/running/useCurrentFitness";
import { currentGrowth, type Review } from "../modules/running/review";
import { usePhoneNav } from "./common";

/*
 * Monday re-plan, suggest and confirm (spec step 7). Each suggestion shows only when it applies: it says why,
 * shows what would change, and changes nothing until you confirm. "Not now" hides that suggestion until something
 * new comes up. Today and past days never change.
 */
const KEY = "pacelife.replan.dismissed.v2";
const readDismissed = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.slice(-40) : [];
  } catch {
    return [];
  }
};
const fmt = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const fmtP = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

interface Item {
  key: string;
  title: string;
  why: string[];
  action: string;
  /** Builds the new plan and what to show before confirming. */
  preview: () => { plan: Plan; show: ReactNode } | null;
  /** Instead of saving the previewed plan: do this (fitness changes save the fitness too). */
  onConfirm?: () => Promise<void>;
  /** The "not now" button's words. */
  later?: string;
}

export function ReplanCard({ review, compact }: { review?: Review | null; compact?: boolean } = {}) {
  const nav = usePhoneNav();
  const today = useToday();
  const { plan, runs = [] } = useRunningData();
  const f = useFitness(plan);
  const hv = useDataVersion("health");
  const rv = useDataVersion("running");
  const details = useQuery(() => loadDetails(addDays(today, -14)), [rv, today]).data;
  const health = useQuery(() => loadHealth(40), [hv]).data;
  const [dismissed, setDismissed] = useState(readDismissed);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cf = useCurrentFitness();
  const overrides = useOverrides();
  // Paces come from your current fitness (spec v1.3), once it's known; the model's estimate before that.
  const vNow = cf ? cf.state.vdot : f ? (f.predictionBasis?.vdot ?? f.current ?? null) : null;

  const weekKm = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of runs) if (/run/i.test(r.sport)) m.set(mondayOf(r.date), (m.get(mondayOf(r.date)) ?? 0) + r.distance / 1000);
    return m;
  }, [runs]);
  const raw: Plan | null = useMemo(() => (plan ? { ...plan, weeks: plan.baseWeeks ?? plan.weeks, baseWeeks: undefined } : null), [plan]);

  const items = useMemo((): Item[] => {
    if (!raw?.built) return [];
    const x = { today, vdotNow: vNow, weekKm, history: summarizeHistory(runs, today, vNow) };
    // Marathon pace and long runs from your marathon fitness (your fitness less the measured endurance gap).
    const gp = cf ? { enduranceGap: cf.gapNow } : {};
    const from = firstChangeableMonday(today);
    const diffTable = (next: Plan) => <DiffTable rows={replanDiff(raw, next, today)} />;
    const out: Item[] = [];

    // Current fitness (spec v1.3): a rise your sessions suggest, or a drop two hard-going threshold sessions do.
    const a = cf?.assessment;
    if (cf && a?.mode === "ask" && a.proposed != null) {
      const to = a.proposed;
      const was = cf.state.vdot;
      const next = setFitness(cf.state, to, today, a.kind ?? "threshold", a.why ?? "", a.sources);
      out.push({
        key: `fit|${to}|${a.sources.map((e) => e.runId).join(",")}`,
        title: `Update your paces? Fitness ${to.toFixed(1)} (was ${was.toFixed(1)})`,
        why: [
          `Your recent sessions suggest fitness ${to.toFixed(1)} (was ${was.toFixed(1)}), ${a.why?.replace(/^From /, "from ").replace(/\.$/, "")}.`,
          "These sessions show you're at least this fit (a lower bound): the next race will tell more.",
        ],
        action: "Accept",
        later: "Not yet",
        preview: () => {
          const re = replan(raw, [], { ...x, vdotNow: to }, gp);
          return { plan: re, show: diffTable(re) };
        },
        onConfirm: () => applyFitness({ plan: raw, runs, today, from: was, next, gap: cf.gapNow, overrides, weekKm }),
      });
    }
    if (cf && a?.down) {
      const to = a.down.to;
      const was = cf.state.vdot;
      out.push({
        key: `fitdown|${to}|${today}`,
        title: `Ease your paces? Fitness ${to.toFixed(1)} (was ${was.toFixed(1)})`,
        why: [a.down.why, "Half a VDOT point easier: about 2 s/km on threshold."],
        action: "Ease paces",
        later: "Not yet",
        preview: () => {
          const re = replan(raw, [], { ...x, vdotNow: to }, gp);
          return { plan: re, show: diffTable(re) };
        },
        onConfirm: () => applyFitness({ plan: raw, runs, today, from: was, next: setFitness(cf.state, to, today, "threshold", a.down!.why), gap: cf.gapNow, overrides, weekKm }),
      });
    }

    const reasons = replanReasons(raw, x).filter((r) => !cf || r.kind !== "fitness");
    if (reasons.length)
      out.push({
        key: "replan|" + reasonsKey(reasons, today),
        title: `Re-plan from ${fmt(from)}?`,
        why: reasons.map((r) => r.text),
        action: "Re-plan",
        preview: () => {
          const next = replan(raw, reasons, x, gp);
          return { plan: next, show: diffTable(next) };
        },
      });

    for (const s of racePaceCheck(raw, today, vNow, cf?.gapNow ?? raw.built.enduranceGap ?? DEFAULT_GAP))
      out.push({
        key: `pace|${s.race}|${s.to}`,
        title: `${s.race}: plan at ${fmtP(s.to)}/km?`,
        why: [paceText(s)],
        action: `Use ${fmtP(s.to)}/km`,
        preview: () => {
          const next = replan(withRacePace(raw, s), [], x, gp);
          return { plan: next, show: <p className="p-start-note">Marathon-pace sessions and long runs from {fmt(s.blockStart)} use {fmtP(s.to)}/km. Your goal time stays as it is.</p> };
        },
      });

    const flags = fatigueFlags({ plan: raw, today, runs, details, health: health ?? [] });
    if (flags.length >= 2)
      out.push({
        key: `fatigue|${mondayOf(today)}|${flags.length}`,
        title: "Ease off next week?",
        why: flags,
        action: "Make next week lighter",
        preview: () => {
          const l = lighterNextWeek(raw, today);
          return {
            plan: l.plan,
            show: (
              <p className="p-start-note">
                {l.week ? `Week of ${fmt(l.week.start)}: ${l.week.from} → ${l.week.to} km (easy runs and the long run shorter). ` : ""}
                {l.dropped ? `${fmt(l.dropped.date)}'s VO2 max session becomes an easy run.` : ""}
              </p>
            ),
          };
        },
      });

    // From the weekly review: absorbing the load (build faster), and session paces off their targets.
    if (review?.rampUp) {
      const g = currentGrowth(raw, today);
      const to = Math.min(0.12, Math.round((g + (review.rampUp === "over" ? 0.035 : 0.025)) * 1000) / 1000);
      const pct = review.share != null ? Math.round(review.share * 100) : null;
      out.push({
        key: `ramp|${mondayOf(today)}|${to}`,
        title: "Build up faster?",
        why: [
          review.rampUp === "over"
            ? `You've run well over the plan's km for two weeks running, with the key sessions done and no fatigue signs.`
            : `All of the last three weeks were at 95% of the plan or more (${pct}% overall), with the key sessions done and no fatigue signs: you're absorbing the load.`,
          `The weekly rise goes from about ${Math.round(g * 100)}% to ${Math.round(to * 100)}%: you reach your peak sooner and hold it longer. Easier weeks stay where they are.`,
        ],
        action: "Build faster",
        preview: () => {
          const next = replan(raw, [], x, { ...gp, tune: { ...(raw.built!.tune ?? {}), growth: to } });
          return { plan: next, show: diffTable(next) };
        },
      });
    }
    const cap = capCheck(raw, today, weekKm, flags.length);
    if (cap)
      out.push({
        key: `cap|${cap.to}`,
        title: `Raise your volume cap to ${cap.to} km?`,
        why: [`You've held 90% of your ${cap.from} km cap or more for 6 weeks, with no fatigue flags.`],
        action: `Raise to ${cap.to} km`,
        preview: () => {
          const next = replan(raw, [], x, { ...gp, tune: { ...(raw.built!.tune ?? {}), peakKm: cap.to } });
          return { plan: next, show: diffTable(next) };
        },
      });
    return out;
  }, [raw, today, vNow, weekKm, runs, details, health, review, cf, overrides]);

  const shown = items.filter((i) => !dismissed.includes(i.key));
  const openItem = shown.find((i) => i.key === open) ?? null;
  const pv = useMemo(() => {
    if (!openItem) return null;
    try {
      return openItem.preview();
    } catch {
      return null;
    }
  }, [openItem]);
  if (!shown.length) return null;
  if (compact)
    return (
      <button type="button" className="p-replan-pointer" onClick={() => nav.setTab("training")}>
        <b>
          {shown.length} suggestion{shown.length === 1 ? "" : "s"} for your plan
        </b>
        <span>{shown[0].title}</span>
        <i aria-hidden="true">›</i>
      </button>
    );

  const dismiss = (key: string) => {
    const next = [...dismissed, key];
    try {
      localStorage.setItem(KEY, JSON.stringify(next.slice(-40)));
    } catch {
      /* it just comes back next time */
    }
    setDismissed(next);
    setOpen(null);
  };
  const confirm = async (item: Item) => {
    if (!pv) return;
    setBusy(true);
    setErr(null);
    try {
      if (item.onConfirm) await item.onConfirm();
      else await savePlan(pv.plan);
      dismiss(item.key);
    } catch (e) {
      setErr(`Couldn't save the plan: ${e instanceof Error ? e.message : String(e)}. Nothing has changed.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {shown.map((item) => (
        <section key={item.key} className="p-start p-replan" aria-label="Plan suggestion">
          <h2>{item.title}</h2>
          <ul className="p-replan-why">
            {item.why.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          {open === item.key && (
            <>
              {pv ? pv.show : <p className="p-start-note">Couldn't work out the change. Your plan hasn't changed.</p>}
              <p className="p-start-note">Today and the weeks you've done stay as they are. Undo brings the old plan back.</p>
            </>
          )}
          {err && open === item.key && <p className="p-start-note">{err}</p>}
          <div className="p-start-pills">
            {open === item.key ? (
              <button className="p-pill" disabled={busy || !pv} onClick={() => void confirm(item)}>
                {busy ? "Saving…" : item.action}
              </button>
            ) : (
              <button className="p-pill" onClick={() => setOpen(item.key)}>
                See the changes
              </button>
            )}
            <button className="p-pill p-pill-quiet" onClick={() => dismiss(item.key)}>
              {item.later ?? "Not now"}
            </button>
          </div>
        </section>
      ))}
    </>
  );
}

function DiffTable({ rows }: { rows: ReturnType<typeof replanDiff> }) {
  return (
    <table className="p-replan-diff num">
      <thead>
        <tr>
          <th>Week of</th>
          <th>Now</th>
          <th>New</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((d) => (
          <tr key={d.start}>
            <td>{fmt(d.start)}</td>
            <td>{d.from ?? "–"} km</td>
            <td>
              {d.to ?? "–"} km{d.changed ? <span className="muted"> · {d.changed} {d.changed === 1 ? "day" : "days"} change</span> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
