import { hrTargets, pacesFor } from "./planBuilder";
import { fmtPace } from "./pace";

export type Driver = "fitness" | "marathon";
export interface ZoneRow {
  key: string;
  name: string;
  pace: string;
  hr: string;
  by: Driver;
}

const range = (a: number, b: number) => `${fmtPace(a)}–${fmtPace(b)}`;
const around = (s: number, d = 2) => range(s - d, s + d);

/**
 * Your paces as the plan builds them, and what sets each: your fitness (VDOT) the speed zones and easy running,
 * your marathon fitness (fitness less the endurance gap) marathon pace and the long run. Heart rate from your max
 * and threshold heart rate.
 */
export function zoneRows(vdot: number, gap: number, hr?: { max?: number; lthr?: number | null } | null): ZoneRow[] {
  const p = pacesFor(vdot);
  const m = pacesFor(vdot - gap);
  const H = hrTargets(hr?.max ? { max: hr.max, lthr: hr.lthr ?? null } : undefined);
  return [
    { key: "vo2", name: "5k / VO2 max", pace: around(p.interval), hr: H.vo2, by: "fitness" },
    { key: "tenk", name: "10k", pace: around(p.tenk), hr: "", by: "fitness" },
    { key: "threshold", name: "Threshold", pace: around(p.threshold), hr: H.threshold, by: "fitness" },
    { key: "hmp", name: "Half marathon", pace: around(p.hmp), hr: H.hmp, by: "fitness" },
    { key: "easy", name: "Easy", pace: range(...p.easy), hr: H.easy, by: "fitness" },
    { key: "recovery", name: "Recovery", pace: range(...p.recovery), hr: H.recovery, by: "fitness" },
    { key: "mp", name: "Marathon pace", pace: around(m.mp), hr: H.mp, by: "marathon" },
    { key: "long", name: "Long run", pace: range(...m.long), hr: H.long, by: "marathon" },
  ];
}
