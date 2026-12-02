import { decodePolyline } from "./route";
import type { Run } from "./strava";

/*
 * Matched runs, like Strava's: runs on the same route. Two runs match when they start and finish within
 * 250 m of each other, their distances are within 6%, and the routes, sampled at 24 evenly spaced points
 * along each, are within 250 m of each other on average (a route run the other way round is a different
 * route). Ranked by pace, so a slightly longer or shorter version of the route compares fairly.
 */

interface Sig {
  km: number;
  pts: [number, number][]; // [x, y] in metres, local projection
}
const sigs = new Map<string, Sig | null>();

const R = 6371000;
function project(lat: number, lng: number, lat0: number): [number, number] {
  return [((lng * Math.PI) / 180) * R * Math.cos((lat0 * Math.PI) / 180), ((lat * Math.PI) / 180) * R];
}
const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function signature(r: Run): Sig | null {
  const key = `${r.polyline ?? r.id}|${Math.round(r.distance)}`;
  if (sigs.has(key)) return sigs.get(key)!;
  let sig: Sig | null = null;
  if (r.polyline && r.distance > 1500) {
    const ll = decodePolyline(r.polyline);
    if (ll.length >= 4) {
      // One shared projection latitude (46°: fine anywhere a person runs from home; errors cancel out).
      const xy = ll.map(([lat, lng]) => project(lat, lng, 46));
      const cum = [0];
      for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + dist(xy[i - 1], xy[i]));
      const total = cum[cum.length - 1];
      if (total > 500) {
        const pts: [number, number][] = [];
        let j = 0;
        for (let k = 0; k < 24; k++) {
          const at = (total * k) / 23;
          while (j < cum.length - 2 && cum[j + 1] < at) j++;
          const seg = cum[j + 1] - cum[j] || 1;
          const t = Math.min(1, Math.max(0, (at - cum[j]) / seg));
          pts.push([xy[j][0] + (xy[j + 1][0] - xy[j][0]) * t, xy[j][1] + (xy[j + 1][1] - xy[j][1]) * t]);
        }
        sig = { km: r.distance / 1000, pts };
      }
    }
  }
  sigs.set(key, sig);
  return sig;
}

export function sameRoute(a: Run, b: Run): boolean {
  const x = signature(a);
  const y = signature(b);
  if (!x || !y) return false;
  if (Math.abs(x.km - y.km) > Math.max(x.km, y.km) * 0.06) return false;
  if (dist(x.pts[0], y.pts[0]) > 250 || dist(x.pts[23], y.pts[23]) > 250) return false;
  let sum = 0;
  for (let k = 0; k < 24; k++) sum += dist(x.pts[k], y.pts[k]);
  return sum / 24 <= 250;
}

export interface Matched {
  /** Every run on this route, oldest first, this one included. */
  runs: Run[];
  /** This run's place by pace (1 = fastest). */
  rank: number;
  /** The run on the route before this one. */
  previous: Run | null;
  best: Run;
}

/** Runs on the same route as `run` (needs two or more, this one included). */
export function matchedRuns(run: Run, all: Run[]): Matched | null {
  if (!signature(run)) return null;
  const same = all.filter((r) => r.id === run.id || (/run/i.test(r.sport) && sameRoute(run, r))).sort((a, b) => a.start_local.localeCompare(b.start_local));
  if (same.length < 2) return null;
  const byTime = [...same].sort((a, b) => a.moving_time / a.distance - b.moving_time / b.distance);
  const i = same.findIndex((r) => r.id === run.id);
  return { runs: same, rank: byTime.findIndex((r) => r.id === run.id) + 1, previous: i > 0 ? same[i - 1] : null, best: byTime[0] };
}
