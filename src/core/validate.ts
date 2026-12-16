// Full, from-scratch evaluation of a schedule. This is the source of truth for
// rule checks and scores: the API, the UI and the tests all use it, and the
// solver's own incremental bookkeeping is checked against it.
import type { Assignment, Instance, Score, Shift, Violation } from "./model.js";
import { absMinute, addDays, daysBetween, hhmm, isWeekend, weekday } from "./time.js";

export interface Evaluation {
  score: Score;
  violations: Violation[];
  /** Assigned count per shift id. */
  filled: Map<number, number>;
  /** Paid minutes per employee per week (key: Monday's date). */
  weekMinutes: Map<number, Map<string, number>>;
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

/** Monday on or before `date`. */
export const weekStart = (date: string) => addDays(date, -weekday(date));

/** Fraction of the Monday-Sunday week starting at `monday` that lies inside the schedule horizon. */
export function weekFraction(inst: Instance, monday: string): number {
  let n = 0;
  for (let i = 0; i < 7; i++) {
    const d = daysBetween(inst.startDate, addDays(monday, i));
    if (d >= 0 && d < inst.days) n++;
  }
  return n / 7;
}

export function evaluate(inst: Instance, assignments: Assignment[]): Evaluation {
  const shifts = new Map(inst.shifts.map((s) => [s.id, s]));
  const employees = new Map(inst.employees.map((e) => [e.id, e]));
  const violations: Violation[] = [];
  const filled = new Map<number, number>(inst.shifts.map((s) => [s.id, 0]));
  const byEmployee = new Map<number, Shift[]>(inst.employees.map((e) => [e.id, []]));
  const seen = new Set<string>();

  for (const a of assignments) {
    const s = shifts.get(a.shiftId);
    const e = employees.get(a.employeeId);
    if (!s || !e) {
      violations.push({ rule: "unknown", employeeId: a.employeeId, shiftIds: [a.shiftId], message: "assignment refers to a missing shift or employee" });
      continue;
    }
    const key = `${a.shiftId}:${a.employeeId}`;
    if (seen.has(key)) {
      violations.push({ rule: "overlap", employeeId: e.id, shiftIds: [s.id, s.id], message: `${e.name} is assigned twice to the same shift` });
      continue;
    }
    seen.add(key);
    filled.set(s.id, (filled.get(s.id) ?? 0) + 1);
    byEmployee.get(e.id)!.push(s);
    if (!e.skills.includes(s.skillId)) {
      violations.push({ rule: "skill", employeeId: e.id, shiftIds: [s.id], message: `${e.name} lacks the skill for the ${describe(s)} shift` });
    }
  }

  let uncovered = 0;
  for (const s of inst.shifts) {
    const n = filled.get(s.id) ?? 0;
    if (n > s.headcount) {
      violations.push({ rule: "overstaffed", shiftIds: [s.id], message: `${describe(s)} needs ${s.headcount} but has ${n}` });
    } else uncovered += s.headcount - n;
  }

  const unavailable = new Map<number, Array<[number, number]>>();
  for (const u of inst.unavailability) {
    const list = unavailable.get(u.employeeId) ?? [];
    list.push([absMinute(inst.startDate, u.date, u.start), absMinute(inst.startDate, u.date, u.end)]);
    unavailable.set(u.employeeId, list);
  }

  const { weights } = inst.rules;
  const breakdown = { underContract: 0, avoid: 0, preferMiss: 0, weekendFairness: 0 };
  const weekMinutes = new Map<number, Map<string, number>>();
  const weekendCounts: number[] = [];

  for (const e of inst.employees) {
    const list = byEmployee.get(e.id)!;
    const iv = list
      .map((s) => ({ s, a: absMinute(inst.startDate, s.date, s.start), b: absMinute(inst.startDate, s.date, s.end) }))
      .sort((x, y) => x.a - y.a || x.s.id - y.s.id);

    // Overlap with any earlier shift (shifts are at most 24h long), rest after the previous one.
    for (let i = 1; i < iv.length; i++) {
      for (let j = i - 1; j >= 0 && iv[i].a - iv[j].a < 1440; j--) {
        if (iv[j].b > iv[i].a)
          violations.push({ rule: "overlap", employeeId: e.id, shiftIds: [iv[j].s.id, iv[i].s.id], message: `${e.name} has overlapping shifts ${describe(iv[j].s)} and ${describe(iv[i].s)}` });
      }
      const gap = iv[i].a - iv[i - 1].b;
      if (gap >= 0 && gap < inst.rules.minRestMinutes)
        violations.push({ rule: "rest", employeeId: e.id, shiftIds: [iv[i - 1].s.id, iv[i].s.id], message: `${e.name} gets only ${fmtGap(gap)} rest between ${describe(iv[i - 1].s)} and ${describe(iv[i].s)}` });
    }

    // Unavailability.
    for (const x of iv) {
      for (const [u0, u1] of unavailable.get(e.id) ?? []) {
        if (overlaps(x.a, x.b, u0, u1)) {
          violations.push({ rule: "unavailable", employeeId: e.id, shiftIds: [x.s.id], message: `${e.name} is unavailable during ${describe(x.s)}` });
          break;
        }
      }
    }

    // Weekly hours.
    const weeks = new Map<string, number>();
    for (const x of iv) weeks.set(weekStart(x.s.date), (weeks.get(weekStart(x.s.date)) ?? 0) + (x.b - x.a));
    weekMinutes.set(e.id, weeks);
    for (const [monday, minutes] of weeks) {
      if (minutes > e.maxWeekMinutes) {
        violations.push({ rule: "max_week", employeeId: e.id, shiftIds: iv.filter((x) => weekStart(x.s.date) === monday).map((x) => x.s.id), message: `${e.name} works ${fmtGap(minutes)} in the week of ${monday}, over the ${fmtGap(e.maxWeekMinutes)} maximum` });
      }
    }
    for (let d = 0; d < inst.days; d += 1) {
      const date = addDays(inst.startDate, d);
      if (d > 0 && weekday(date) !== 0) continue;
      const monday = weekStart(date);
      const target = e.minWeekMinutes * weekFraction(inst, monday);
      const short = Math.max(0, target - (weeks.get(monday) ?? 0));
      breakdown.underContract += (short / 60) * weights.underContractHour;
    }

    // Consecutive working days.
    const workDays = [...new Set(iv.map((x) => daysBetween(inst.startDate, x.s.date)))].sort((a, b) => a - b);
    let runStart = 0;
    for (let i = 1; i <= workDays.length; i++) {
      if (i < workDays.length && workDays[i] === workDays[i - 1] + 1) continue;
      const len = i - runStart;
      if (len > inst.rules.maxConsecutiveDays) {
        const days = new Set(workDays.slice(runStart, i));
        violations.push({ rule: "consecutive", employeeId: e.id, shiftIds: iv.filter((x) => days.has(daysBetween(inst.startDate, x.s.date))).map((x) => x.s.id), message: `${e.name} works ${len} days in a row from ${addDays(inst.startDate, workDays[runStart])} (max ${inst.rules.maxConsecutiveDays})` });
      }
      runStart = i;
    }

    // Preferences.
    const prefs = inst.preferences.filter((p) => p.employeeId === e.id);
    for (const x of iv) {
      const wd = weekday(x.s.date);
      const today = prefs.filter((p) => p.weekday === wd);
      if (today.some((p) => p.kind === "avoid" && overlaps(x.s.start, x.s.end, p.start, p.end))) breakdown.avoid += weights.avoidHit;
      const wants = today.filter((p) => p.kind === "prefer");
      if (wants.length && !wants.some((p) => overlaps(x.s.start, x.s.end, p.start, p.end))) breakdown.preferMiss += weights.preferMiss;
    }

    weekendCounts.push(iv.filter((x) => isWeekend(x.s.date)).length);
  }

  if (weekendCounts.length) {
    const mean = weekendCounts.reduce((a, b) => a + b, 0) / weekendCounts.length;
    breakdown.weekendFairness = weekendCounts.reduce((acc, c) => acc + (c - mean) ** 2, 0) * weights.weekendFairness;
  }

  const soft = round2(breakdown.underContract + breakdown.avoid + breakdown.preferMiss + breakdown.weekendFairness);
  for (const k of Object.keys(breakdown) as Array<keyof typeof breakdown>) breakdown[k] = round2(breakdown[k]);
  return { score: { hard: violations.length, uncovered, soft, breakdown }, violations, filled, weekMinutes };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

function describe(s: Shift): string {
  return `${s.date} ${hhmm(s.start)}-${hhmm(s.end)}${s.end > 1440 ? "+1" : ""}`;
}

function fmtGap(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
}

