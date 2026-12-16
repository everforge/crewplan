import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, type Instance } from "../src/core/model.js";
import { evaluate } from "../src/core/validate.js";
import { addDays, hhmm, parseHhmm, weekday } from "../src/core/time.js";

// 2027-01-04 is a Monday.
function base(): Instance {
  return {
    startDate: "2027-01-04",
    days: 14,
    employees: [
      { id: 1, name: "Ada", skills: [1, 2], minWeekMinutes: 0, maxWeekMinutes: 40 * 60 },
      { id: 2, name: "Bram", skills: [1], minWeekMinutes: 0, maxWeekMinutes: 40 * 60 },
    ],
    shifts: [],
    unavailability: [],
    preferences: [],
    rules: structuredClone(DEFAULT_RULES),
  };
}
const shift = (id: number, day: number, start: string, end: string, skillId = 1, headcount = 1) => {
  const s = parseHhmm(start)!;
  let e = parseHhmm(end)!;
  if (e <= s) e += 1440;
  return { id, date: addDays("2027-01-04", day), start: s, end: e, skillId, headcount };
};
const rules = (inst: Instance, as: Array<[number, number]>) => evaluate(inst, as.map(([shiftId, employeeId]) => ({ shiftId, employeeId }))).violations.map((v) => v.rule);

describe("time helpers", () => {
  it("weekday and formatting", () => {
    expect(weekday("2027-01-04")).toBe(0);
    expect(weekday("2027-01-10")).toBe(6);
    expect(hhmm(1800)).toBe("06:00");
    expect(parseHhmm("24:00")).toBe(1440);
    expect(parseHhmm("24:30")).toBeNull();
    expect(addDays("2027-02-27", 2)).toBe("2027-03-01");
  });
});

describe("evaluate", () => {
  it("counts uncovered positions and flags overstaffing", () => {
    const inst = base();
    inst.shifts = [shift(1, 0, "06:00", "14:00", 1, 2), shift(2, 1, "06:00", "14:00")];
    const ev = evaluate(inst, [{ shiftId: 1, employeeId: 1 }]);
    expect(ev.score.uncovered).toBe(2);
    expect(rules(inst, [[2, 1], [2, 2]])).toEqual(["overstaffed"]);
  });

  it("checks skills", () => {
    const inst = base();
    inst.shifts = [shift(1, 0, "06:00", "14:00", 2)];
    expect(rules(inst, [[1, 1]])).toEqual([]);
    expect(rules(inst, [[1, 2]])).toEqual(["skill"]);
  });

  it("finds overlaps, including across midnight", () => {
    const inst = base();
    inst.shifts = [shift(1, 0, "22:00", "06:00"), shift(2, 1, "05:00", "09:00"), shift(3, 0, "10:00", "18:00")];
    expect(rules(inst, [[1, 1], [2, 1]])).toEqual(["overlap"]);
    expect(rules(inst, [[1, 1], [1, 1]])).toContain("overlap");
  });

  it("requires the minimum rest between shifts", () => {
    const inst = base();
    inst.shifts = [shift(1, 0, "14:00", "22:00"), shift(2, 1, "06:00", "14:00"), shift(3, 1, "09:00", "17:00")];
    expect(rules(inst, [[1, 1], [2, 1]])).toEqual(["rest"]); // 8h rest
    expect(rules(inst, [[1, 1], [3, 1]])).toEqual([]); // exactly 11h
    inst.rules.minRestMinutes = 12 * 60;
    expect(rules(inst, [[1, 1], [3, 1]])).toEqual(["rest"]);
  });

  it("honours unavailability windows", () => {
    const inst = base();
    inst.shifts = [shift(1, 2, "06:00", "14:00"), shift(2, 2, "14:00", "22:00")];
    inst.unavailability = [{ employeeId: 1, date: addDays("2027-01-04", 2), start: 0, end: 12 * 60 }];
    expect(rules(inst, [[1, 1]])).toEqual(["unavailable"]);
    expect(rules(inst, [[2, 1]])).toEqual([]);
    // A night shift from the day before runs into a whole-day absence.
    inst.shifts.push(shift(3, 1, "22:00", "06:00"));
    inst.unavailability.push({ employeeId: 2, date: addDays("2027-01-04", 2), start: 0, end: 1440 });
    expect(rules(inst, [[3, 2]])).toEqual(["unavailable"]);
  });

  it("caps weekly minutes per Monday-Sunday week", () => {
    const inst = base();
    inst.employees[0].maxWeekMinutes = 16 * 60;
    inst.shifts = [shift(1, 0, "06:00", "14:00"), shift(2, 1, "06:00", "14:00"), shift(3, 7, "06:00", "14:00")];
    expect(rules(inst, [[1, 1], [2, 1], [3, 1]])).toEqual([]);
    inst.shifts.push(shift(4, 6, "06:00", "14:00"));
    expect(rules(inst, [[1, 1], [2, 1], [3, 1], [4, 1]])).toEqual(["max_week"]);
  });

  it("limits consecutive working days", () => {
    const inst = base();
    inst.rules.maxConsecutiveDays = 3;
    inst.shifts = [0, 1, 2, 3, 5].map((d) => shift(d + 1, d, "09:00", "17:00"));
    expect(rules(inst, [[1, 1], [2, 1], [3, 1], [6, 1]])).toEqual([]);
    expect(rules(inst, [[1, 1], [2, 1], [3, 1], [4, 1]])).toEqual(["consecutive"]);
  });

  it("scores contract shortfall, preferences and weekend fairness", () => {
    const inst = base();
    inst.days = 7;
    inst.employees[0].minWeekMinutes = 16 * 60;
    inst.shifts = [shift(1, 0, "06:00", "14:00"), shift(2, 5, "06:00", "14:00"), shift(3, 6, "06:00", "14:00")];
    inst.preferences = [
      { employeeId: 1, weekday: 0, start: 0, end: 12 * 60, kind: "avoid" },
      { employeeId: 2, weekday: 5, start: 14 * 60, end: 22 * 60, kind: "prefer" },
    ];
    const ev = evaluate(inst, [{ shiftId: 1, employeeId: 1 }, { shiftId: 2, employeeId: 2 }, { shiftId: 3, employeeId: 2 }]);
    // Ada: 8h short of 16h -> 80; avoid hit on Monday morning -> 30.
    expect(ev.score.breakdown.underContract).toBe(80);
    expect(ev.score.breakdown.avoid).toBe(30);
    // Bram wanted Saturday late and got Saturday early.
    expect(ev.score.breakdown.preferMiss).toBe(5);
    // Weekend shifts 0 and 2 -> mean 1 -> squared deviations 2 -> 2 * 8.
    expect(ev.score.breakdown.weekendFairness).toBe(16);
    expect(ev.score.soft).toBe(131);
    expect(ev.score.hard).toBe(0);
  });

  it("prorates the contract minimum for weeks cut by the horizon", () => {
    const inst = base();
    inst.startDate = "2027-01-07"; // Thursday: first week has 4 days inside
    inst.days = 4;
    inst.employees[0].minWeekMinutes = 14 * 60;
    const ev = evaluate(inst, []);
    expect(ev.score.breakdown.underContract).toBe(80); // 14h * 4/7 = 8h short
  });
});
