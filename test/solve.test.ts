import { describe, expect, it } from "vitest";
import { generateInstance } from "../src/core/generate.js";
import { solve, UNCOVERED_WEIGHT } from "../src/core/solve.js";
import { evaluate } from "../src/core/validate.js";
import { compareScores } from "../src/core/model.js";

describe("generateInstance", () => {
  it("is deterministic per seed", () => {
    expect(generateInstance({ seed: 3 })).toEqual(generateInstance({ seed: 3 }));
    expect(generateInstance({ seed: 3 })).not.toEqual(generateInstance({ seed: 4 }));
  });

  it("gives every skill at least two holders", () => {
    const inst = generateInstance({ seed: 5, employees: 10, skills: 5 });
    for (let k = 1; k <= 5; k++) expect(inst.employees.filter((e) => e.skills.includes(k)).length).toBeGreaterThanOrEqual(2);
  });
});

describe("solve", () => {
  const cases = [
    { seed: 1, employees: 12, days: 7 },
    { seed: 2, employees: 20, days: 14 },
    { seed: 3, employees: 30, days: 28, nights: true },
    { seed: 4, employees: 15, days: 14, load: 0.95 },
  ];

  for (const c of cases) {
    it(`never breaks a hard rule and covers everything it can (${JSON.stringify(c)})`, () => {
      const inst = generateInstance(c);
      const r = solve(inst, [], { seed: 1, iterations: 60_000 });
      expect(r.score.hard).toBe(0);
      expect(evaluate(inst, r.assignments).score).toEqual(r.score);
      expect(compareScores(r.score, r.stats.initial)).toBeLessThanOrEqual(0);
      // The incremental objective agrees with the full evaluation.
      expect(r.stats.objective).toBeCloseTo(r.score.uncovered * UNCOVERED_WEIGHT + r.score.soft, 1);
    });
  }

  it("respects a strict days-in-a-row limit and long rest", () => {
    const inst = generateInstance({ seed: 21, employees: 14, days: 14, load: 0.7 });
    inst.rules.maxConsecutiveDays = 2;
    inst.rules.minRestMinutes = 16 * 60;
    const r = solve(inst, [], { seed: 1, iterations: 40_000 });
    expect(r.score.hard).toBe(0);
    expect(r.assignments.length).toBeGreaterThan(50);
  });

  it("is reproducible for a seed", () => {
    const inst = generateInstance({ seed: 9 });
    const a = solve(inst, [], { seed: 5, iterations: 20_000 });
    const b = solve(inst, [], { seed: 5, iterations: 20_000 });
    expect(a.assignments).toEqual(b.assignments);
  });

  it("keeps locked assignments, even rule-breaking ones", () => {
    const inst = generateInstance({ seed: 11, employees: 10, days: 7 });
    const s0 = inst.shifts[0];
    // Lock someone without the skill onto a specialist shift if there is one, else any shift.
    const spec = inst.shifts.find((s) => s.skillId !== 1) ?? s0;
    const outsider = inst.employees.find((e) => !e.skills.includes(spec.skillId)) ?? inst.employees[0];
    const lockedA = { shiftId: spec.id, employeeId: outsider.id, locked: true };
    const r = solve(inst, [lockedA], { seed: 1, iterations: 20_000 });
    expect(r.assignments).toContainEqual(lockedA);
    expect(r.score.hard).toBe(spec.skillId !== 1 ? 1 : 0);
  });

  it("in improve mode starts from the current schedule and does not get worse", () => {
    const inst = generateInstance({ seed: 12 });
    const first = solve(inst, [], { seed: 1, iterations: 5_000 });
    const again = solve(inst, first.assignments, { seed: 2, iterations: 20_000, mode: "improve" });
    expect(compareScores(again.score, first.score)).toBeLessThanOrEqual(0);
  });

  it("leaves positions open rather than break rules when staff is short", () => {
    const inst = generateInstance({ seed: 13, employees: 6, days: 7 });
    inst.shifts.forEach((s) => (s.headcount += 3));
    const r = solve(inst, [], { seed: 1, iterations: 20_000 });
    expect(r.score.hard).toBe(0);
    expect(r.score.uncovered).toBeGreaterThan(0);
  });
});
