import { pacesFor, type Paces } from "./planBuilder";
import { scalePaces } from "./replan";
import { vdot as vdotOf } from "./vo2";

/*
 * Pace safety (spec v1.4 §4): every session's pace is checked against its zone at your current fitness. More than
 * 2% faster than the zone and it's blocked (put back on the zone's pace), flagged and logged. Marathon pace is
 * checked against your marathon fitness (fitness less the endurance gap); your goal's pace only counts inside a
 * marathon-specific block, once your marathon fitness is within 1.5 VDOT of the goal.
 */

export interface PaceIssue {
  /** Which zone the session is built on. */
  zone: string;
  /** The pace as written, and the fastest the zone allows (middle of range, s/km). */
  was: string;
  now: string;
  /** The session with its paces put back on the zone. */
  fixed: string;
  /** How much faster than the zone it was, as a fraction (0.04 = 4%). */
  faster: number;
}

const ZONES: { key: keyof Paces | "mp"; name: string; test: RegExp }[] = [
  { key: "mp", name: "marathon pace", test: /\bMP\b|marathon pace/i },
  { key: "interval", name: "VO2 max", test: /vo2|5k pace|interval/i },
  { key: "threshold", name: "threshold", test: /threshold|tempo|cruise/i },
  { key: "tenk", name: "10k", test: /10 ?k pace/i },
  { key: "hmp", name: "half marathon", test: /half[- ]marathon pace|\bHMP\b/i },
];
const PACE = /\b([2-7]):([0-5]\d)(?:[–-]([2-7]):([0-5]\d))?\b(?!\s*(?:min|jog|rest|recovery|walk|float|standing))/;
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

export function checkPace(
  text: string | null | undefined,
  o: { speed: number; marathon: number; inSpecific?: boolean; goalMarathonSec?: number | null },
): PaceIssue | null {
  if (!text) return null;
  const z = ZONES.find((x) => x.test.test(text));
  if (!z) return null;
  const at = text.search(z.test);
  const m = PACE.exec(text.slice(at));
  if (!m) return null;
  const lo = +m[1] * 60 + +m[2];
  const hi = m[3] ? +m[3] * 60 + +m[4] : lo;
  const mid = (lo + hi) / 2;
  let allowed: number;
  if (z.key === "mp") {
    allowed = pacesFor(o.marathon).mp;
    const g = o.goalMarathonSec ? o.goalMarathonSec / 42.195 : null;
    if (g && o.inSpecific && vdotOf(42195, o.goalMarathonSec!) - o.marathon <= 1.5) allowed = Math.min(allowed, g);
  } else allowed = pacesFor(o.speed)[z.key] as number;
  const faster = 1 - mid / allowed;
  if (faster <= 0.02) return null;
  // Put back so the range starts at the zone's pace (never faster than it).
  const f = allowed / lo;
  return { zone: z.name, was: m[0], now: scalePaces(m[0], f), fixed: scalePaces(text, f), faster: Math.round(faster * 1000) / 1000 };
}

export const fmtPace = fmt;
