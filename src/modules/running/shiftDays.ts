import { addDays } from "../../core/time";

/** A day as the shift sees it: what's planned, whether it can be moved onto, and whether it's a rest day. */
export interface ShiftDay {
  date: string;
  text: string;
  kind: string;
  /** Run already (or a race): left alone, the shift steps over it. */
  fixed: boolean;
}

export interface Shift {
  /** Day → its new session text ("Rest" for the day you missed). */
  changes: Map<string, string>;
  /** Where the push stopped: the rest day that took the last session. */
  stopAt: string | null;
  /** A session with nowhere to go (no rest day within reach): dropped. */
  dropped: string | null;
}

const isRest = (d: ShiftDay) => d.kind === "rest" || d.kind === "optional" || /^rest\b/i.test(d.text) || !d.text.trim();

/**
 * Push a day's session (and the ones after it) back by a day: the session goes to the next day you can still run
 * (today at the earliest), that day's session to the next, and so on until a rest day takes the last one. Days
 * already run, and races, are stepped over. The day you start from becomes a rest day. Within `reach` days; if no
 * rest day comes, the last session is dropped (and said so).
 */
export function pushBack(days: ShiftDay[], from: string, today: string, reach = 10): Shift {
  const changes = new Map<string, string>();
  const src = days.find((d) => d.date === from);
  if (!src || src.fixed || isRest(src)) return { changes, stopAt: null, dropped: null };
  let carry = src.text;
  changes.set(from, "Rest");
  const start = addDays(from, 1) > today ? addDays(from, 1) : today;
  const end = addDays(start, reach - 1);
  for (const d of days) {
    if (d.date < start || d.date > end || d.fixed) continue;
    if (isRest(d)) {
      changes.set(d.date, carry);
      return { changes, stopAt: d.date, dropped: null };
    }
    changes.set(d.date, carry);
    carry = d.text;
  }
  return { changes, stopAt: null, dropped: carry };
}
