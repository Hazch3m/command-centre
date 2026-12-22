import { describe, expect, it } from "vitest";
import { pushBack, type ShiftDay } from "./shiftDays";

const D = (date: string, text: string, kind: string, fixed = false): ShiftDay => ({ date, text, kind, fixed });
const week = [
  D("2026-12-21", "9 km recovery", "easy"),
  D("2026-12-22", "15 km Threshold: 4 × 8 min", "key"),
  D("2026-12-23", "12 km easy + strides", "easy"),
  D("2026-12-24", "16 km with 10 km steady", "key"),
  D("2026-12-25", "Rest", "rest"),
  D("2026-12-26", "11 km easy", "easy"),
  D("2026-12-27", "27 km long run", "long"),
];

describe("push the week back a day", () => {
  it("a missed Monday moves to today and pushes the rest up to the rest day", () => {
    const s = pushBack(week, "2026-12-21", "2026-12-22");
    expect(Object.fromEntries(s.changes)).toEqual({
      "2026-12-21": "Rest",
      "2026-12-22": "9 km recovery",
      "2026-12-23": "15 km Threshold: 4 × 8 min",
      "2026-12-24": "12 km easy + strides",
      "2026-12-25": "16 km with 10 km steady",
    });
    expect(s.stopAt).toBe("2026-12-25");
    expect(s.dropped).toBeNull();
  });
  it("steps over a day already run", () => {
    const w = week.map((d) => (d.date === "2026-12-23" ? { ...d, fixed: true } : d));
    const s = pushBack(w, "2026-12-22", "2026-12-22");
    expect(s.changes.get("2026-12-24")).toBe("15 km Threshold: 4 × 8 min");
    expect(s.changes.has("2026-12-23")).toBe(false);
    expect(s.changes.get("2026-12-25")).toBe("16 km with 10 km steady");
  });
  it("drops the last session when no rest day comes", () => {
    const s = pushBack(week.slice(5), "2026-12-26", "2026-12-26");
    expect(s.changes.get("2026-12-27")).toBe("11 km easy");
    expect(s.dropped).toBe("27 km long run");
  });
  it("leaves rest days and runs alone", () => {
    expect(pushBack(week, "2026-12-25", "2026-12-22").changes.size).toBe(0);
  });
});
