import { describe, expect, it } from "vitest";
import { fmtGap, freshGauge } from "./status";

describe("status", () => {
  it("writes gaps the way a runner reads them", () => {
    expect(fmtGap(12.4)).toBe("12 s");
    expect(fmtGap(-100)).toBe("1:40");
    expect(fmtGap(3730)).toBe("1:02:10");
  });

  it("calls you tired on two fatigue signs, whatever the load", () => {
    expect(freshGauge(["a", "b"], { acute: 1, chronic: 1, ratio: 1, status: "optimal" }, null).label).toBe("Tired");
  });

  it("goes by readiness when there are no signs", () => {
    expect(freshGauge([], null, { score: 80, level: "high" }).label).toBe("Fresh");
    expect(freshGauge([], null, { score: 50, level: "" }).label).toBe("OK");
  });

  it("flags a big week", () => {
    const g = freshGauge([], { acute: 1, chronic: 1, ratio: 1.4, status: "high" }, null);
    expect(g.label).toBe("Loaded");
    expect(g.why[0]).toMatch(/140%/);
  });
});
