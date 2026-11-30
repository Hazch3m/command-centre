import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The width a chart is drawn at, in CSS pixels, so its viewBox matches the space it has: text and lines stay the
 * same size on a phone and on a wide screen instead of the whole drawing scaling up. Attach `ref` to the chart's
 * wrapper (or the svg itself, if it is `width: 100%`).
 */
export function useChartWidth(fallback = 320, min = 260, max = 1100): [(el: Element | null) => void, number] {
  const [w, setW] = useState(fallback);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback(
    (el: Element | null) => {
      ro.current?.disconnect();
      ro.current = null;
      if (!el || typeof ResizeObserver === "undefined") return;
      const set = (px: number) => {
        if (!px) return;
        const next = Math.max(min, Math.min(max, Math.round(px / 4) * 4));
        setW((cur) => (Math.abs(cur - next) >= 4 ? next : cur));
      };
      set(el.getBoundingClientRect().width);
      ro.current = new ResizeObserver(([e]) => set(e.contentRect.width));
      ro.current.observe(el);
    },
    [min, max],
  );
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, w];
}
