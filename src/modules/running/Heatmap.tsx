import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as MlMap } from "maplibre-gl";
import { addDays, useToday } from "../../core/time";
import { decodePolyline } from "./route";
import { styleUrl } from "./RunMap";
import { km } from "./stats";
import type { Run } from "./strava";
import { useRunningData } from "./useRunning";

/*
 * A personal heatmap, like Strava's: every run's route on one dark map, drawn faint, so the streets you run
 * most glow brightest. Opens on where most of your runs start; pinch and drag to explore.
 */

const RANGES = [
  { id: "all", label: "All time", days: null },
  { id: "year", label: "12 months", days: 365 },
  { id: "90", label: "90 days", days: 90 },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

/** Where most runs start: the median start, then the box around starts within 40 km of it. */
function homeBounds(lines: [number, number][][]): [[number, number], [number, number]] | null {
  if (!lines.length) return null;
  const starts = lines.map((l) => l[0]);
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const c: [number, number] = [med(starts.map((s) => s[0])), med(starts.map((s) => s[1]))];
  const near = lines.filter((l) => Math.abs(l[0][0] - c[0]) < 0.36 && Math.abs(l[0][1] - c[1]) < 0.5).flat();
  const pts = near.length ? near : lines.flat();
  const lats = pts.map((p) => p[0]).sort((a, b) => a - b);
  const lngs = pts.map((p) => p[1]).sort((a, b) => a - b);
  // The middle 96%, so one long trip away doesn't zoom the map out to a country.
  const q = (xs: number[], f: number) => xs[Math.min(xs.length - 1, Math.max(0, Math.round((xs.length - 1) * f)))];
  return [
    [q(lngs, 0.02), q(lats, 0.02)],
    [q(lngs, 0.98), q(lats, 0.98)],
  ];
}

export function Heatmap() {
  const today = useToday();
  const { runs = [] } = useRunningData();
  const [range, setRange] = useState<RangeId>("all");
  const el = useRef<HTMLDivElement | null>(null);
  const map = useRef<MlMap | null>(null);
  const picked = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)!.days;
    const from = days ? addDays(today, -days) : "0000";
    return runs.filter((r: Run) => r.polyline && r.date >= from && /run/i.test(r.sport));
  }, [runs, range, today]);
  const lines = useMemo(() => picked.map((r) => decodePolyline(r.polyline!)).filter((l) => l.length > 1), [picked]);
  const totalKm = picked.reduce((a, r) => a + km(r.distance), 0);
  const data = useMemo(
    () => ({ type: "FeatureCollection" as const, features: lines.map((l) => ({ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: l.map(([la, ln]) => [ln, la]) } })) }),
    [lines],
  );

  // The map, once.
  useEffect(() => {
    if (!el.current) return;
    let gone = false;
    (async () => {
      const ml = (await import("maplibre-gl")).default;
      if (gone || !el.current) return;
      const b = homeBounds(lines);
      const m = new ml.Map({
        container: el.current,
        style: styleUrl("dark"),
        ...(b ? { bounds: b, fitBoundsOptions: { padding: 24, maxZoom: 14 } } : { center: [6.14, 46.2], zoom: 10 }),
        attributionControl: { compact: true },
        pitchWithRotate: false,
        dragRotate: false,
      });
      m.touchZoomRotate.disableRotation();
      m.on("style.load", () => {
        m.addSource("heat", { type: "geojson", data });
        // A soft glow under a thin bright line: where routes overlap, they add up.
        m.addLayer({ id: "heat-glow", type: "line", source: "heat", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ff4f1f", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 15, 8], "line-opacity": 0.08, "line-blur": 2 } });
        m.addLayer({ id: "heat-line", type: "line", source: "heat", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffb36b", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.8, 15, 2.2], "line-opacity": 0.22 } });
      });
      map.current = m;
    })();
    return () => {
      gone = true;
      map.current?.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // New range: new lines, and fit to them.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const src = m.getSource("heat") as { setData?: (d: unknown) => void } | undefined;
    src?.setData?.(data);
    const b = homeBounds(lines);
    if (b) m.fitBounds(b, { padding: 24, maxZoom: 14, duration: 500 });
  }, [data, lines]);

  return (
    <div className="hm">
      <div className="hm-bar">
        <div className="p-seg" role="tablist" aria-label="Which runs">
          {RANGES.map((r) => (
            <button key={r.id} type="button" role="tab" aria-selected={range === r.id} className={range === r.id ? "on" : ""} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        <span className="hm-sum num">
          {picked.length} runs · {Math.round(totalKm).toLocaleString("en-GB")} km
        </span>
      </div>
      <div ref={el} className="hm-map" data-noswipe />
    </div>
  );
}
