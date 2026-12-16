// Plain data model shared by the validator, the solver, the server and the web app.
// Times: a shift belongs to the calendar day it starts on (`date`, YYYY-MM-DD) and
// runs from `start` to `end`, in minutes after local midnight of that day. `end`
// may go past 1440 for shifts that cross midnight (e.g. 22:00-06:00 is 1320-1800).
// Wall-clock arithmetic only: daylight-saving changes are not modelled yet.

export interface Rules {
  /** Minimum gap between the end of one shift and the start of the next, per employee. */
  minRestMinutes: number;
  /** Longest run of calendar days in a row an employee may work. */
  maxConsecutiveDays: number;
  weights: Weights;
}

export interface Weights {
  /** Per hour an employee falls short of their weekly contract minimum (prorated for partial weeks). */
  underContractHour: number;
  /** Per shift that hits a time the employee asked to avoid. */
  avoidHit: number;
  /** Per shift that does not overlap any time the employee prefers, when they listed preferences for that weekday. */
  preferMiss: number;
  /** Multiplied by the sum of squared deviations of weekend shift counts from the mean. */
  weekendFairness: number;
}

export const DEFAULT_RULES: Rules = {
  minRestMinutes: 11 * 60,
  maxConsecutiveDays: 6,
  weights: { underContractHour: 10, avoidHit: 30, preferMiss: 5, weekendFairness: 8 },
};

export interface Employee {
  id: number;
  name: string;
  skills: number[];
  /** Contracted minimum and maximum paid minutes per Monday-Sunday week. */
  minWeekMinutes: number;
  maxWeekMinutes: number;
}

export interface Shift {
  id: number;
  date: string;
  start: number;
  end: number;
  skillId: number;
  headcount: number;
}

/** A time an employee cannot work. A whole day is start 0, end 1440. */
export interface Unavailability {
  employeeId: number;
  date: string;
  start: number;
  end: number;
}

/** Recurring weekly wish: weekday 0 = Monday ... 6 = Sunday. */
export interface Preference {
  employeeId: number;
  weekday: number;
  start: number;
  end: number;
  kind: "prefer" | "avoid";
}

export interface Instance {
  startDate: string;
  days: number;
  employees: Employee[];
  shifts: Shift[];
  unavailability: Unavailability[];
  preferences: Preference[];
  rules: Rules;
}

export interface Assignment {
  shiftId: number;
  employeeId: number;
  /** Locked assignments are never moved by the solver. */
  locked?: boolean;
}

export type HardRule = "skill" | "overlap" | "unavailable" | "rest" | "max_week" | "consecutive" | "overstaffed" | "unknown";

export interface Violation {
  rule: HardRule;
  employeeId?: number;
  shiftIds: number[];
  message: string;
}

export interface Score {
  /** Hard rule violations. A publishable schedule has 0. */
  hard: number;
  /** Required positions with nobody assigned. */
  uncovered: number;
  /** Weighted soft penalty (lower is better). */
  soft: number;
  breakdown: { underContract: number; avoid: number; preferMiss: number; weekendFairness: number };
}

/** Lexicographic order: fewer hard violations, then fewer uncovered positions, then lower soft penalty. */
export function compareScores(a: Score, b: Score): number {
  return a.hard - b.hard || a.uncovered - b.uncovered || a.soft - b.soft;
}
