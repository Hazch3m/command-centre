import { describe, expect, it } from "vitest";
import { repaceText, repaceToFitness } from "./replan";

const VO2 = "12 km with 3 km warm-up, VO2 max: 5 × 4 min at 3:30–3:34, 2:30 jog, 2 km cool-down";

describe("re-pacing an edited day", () => {
  it("moves the reps' paces, not the recovery's length", () => {
    const t = repaceText(VO2, 56.3, 58.6);
    expect(t).toContain("2:30 jog");
    expect(t).not.toContain("3:30–3:34");
  });
  it("puts a VO2 max session on a higher fitness's (faster) paces", () => {
    const r = repaceToFitness(VO2, 60.2)!;
    expect(r.zone).toBe("VO2 max");
    expect(r.before).toBe("3:30–3:34");
    expect(r.after < r.before).toBe(true);
    expect(r.text).toContain("2:30 jog");
    expect(r.text).toContain(`at ${r.after},`);
  });
  it("leaves a session already on its fitness's paces alone", () => {
    const r = repaceToFitness(VO2, 60.2)!;
    expect(repaceToFitness(r.text, 60.2)).toBeNull();
  });
  it("doesn't touch marathon pace (that comes from marathon fitness)", () => {
    expect(repaceToFitness("24 km long run, last 4 at MP 3:49–3:53", 60)).toBeNull();
  });
});
