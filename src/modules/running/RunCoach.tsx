import { useMemo } from "react";
import { useDataVersion } from "../../core/events";
import { addDays, parseKey } from "../../core/time";
import { useShared } from "../../core/useShared";
import { afterRun } from "./afterRun";
import { runVerdict } from "./coach";
import { useFitness } from "./fitness";
import { forecastWeek } from "./forecast";
import { checkRun, mainRun } from "./pace";
import { usePbData } from "./PbsTab";
import { typeOfRun } from "./runType";
import { loadDetails } from "./strava";
import { useOverrides, useRunningData } from "./useRunning";

/**
 * After-run feedback: the coach's few lines on one run (the plan, effort, efficiency, the route, the week, PBs).
 * Self-contained, so it sits in the run view and on Today alike.
 */
export function RunCoach({ id, compact, line, onOpen }: { id: string; compact?: boolean; line?: boolean; onOpen?: () => void }) {
  const { plan, runs } = useRunningData();
  const overrides = useOverrides();
  const f = useFitness(plan);
  const pb = usePbData();
  const run = runs?.find((r) => r.id === id);
  const v = useDataVersion("running");
  const details = useShared(run ? `details-from:${run.date}:${v}` : "details-none", () => (run ? loadDetails(addDays(run.date, -1)) : Promise.resolve(new Map()))).data;
  const fb = useMemo(() => {
    if (!run || !runs || !plan || !f) return null;
    const monday = addDays(run.date, -((parseKey(run.date).getDay() + 6) % 7));
    const fw = forecastWeek(plan, monday, runs.filter((r) => r.date >= monday && r.date <= addDays(monday, 6)), overrides);
    const day = fw.days.find((d) => d.date === run.date) ?? null;
    // A day run in parts: the session is judged against the plan; the warm-up, cool-down or extra run isn't.
    const main = day ? mainRun(day, details) : null;
    const inPlan = !!fw.week && !!day && (!main || main.id === run.id);
    const check = day && inPlan ? checkRun(day, run, details?.get(run.id) ?? null) : null;
    const verdict = runVerdict(inPlan ? day : null, check, run.distance / 1000);
    const kinds = new Map<string, ReturnType<typeof typeOfRun>>();
    const kindOf = (r: typeof run) => {
      let k = kinds.get(r.id);
      if (!k) kinds.set(r.id, (k = typeOfRun(r, null)));
      return k;
    };
    const pbs = (pb?.medals.get(run.id) ?? []).filter((m) => m.rank === 1).map((m) => m.name);
    return afterRun({ run, runs, cfg: f.config, kindOf, verdict, week: fw.week ? fw : null, pbs });
  }, [run, runs, plan, f, overrides, details, pb]);
  if (!fb || !fb.lines.length) return null;
  // One line (the dashboard): the coach's headline, a tap from the rest.
  if (line)
    return (
      <button type="button" className={`rc-line rc-${fb.tone}`} onClick={onOpen}>
        <small>Coach</small>
        <b>{fb.headline}</b>
        <span aria-hidden="true">›</span>
      </button>
    );
  // Short version (Today): a PB first, then the rest in order, three lines.
  const lines = compact ? [...fb.lines.filter((l) => l.tag === "PB"), ...fb.lines.filter((l) => l.tag !== "PB")].slice(0, 3) : fb.lines;
  return (
    <section className={`rc rc-${fb.tone}`} aria-label="Coach's feedback on this run">
      <div className="rc-head">
        <small>Coach</small>
        <h3>{fb.headline}</h3>
      </div>
      <ul>
        {lines.map((l) => (
          <li key={l.tag} className={`rc-${l.tone}`}>
            <b>{l.tag}</b>
            <span>{l.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
