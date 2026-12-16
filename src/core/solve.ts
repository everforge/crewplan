// Schedule solver: greedy construction followed by simulated annealing over
// moves that never break a hard rule. Objective, lexicographic in practice:
// uncovered positions * UNCOVERED_WEIGHT + soft penalty (same terms as validate.ts).
// Deterministic for a given seed and iteration budget; `timeLimitMs` is only a
// safety net and makes runs non-reproducible when it triggers.
import type { Assignment, Instance, Score } from "./model.js";
import { evaluate, weekFraction, weekStart } from "./validate.js";
import { absMinute, addDays, daysBetween, isWeekend, weekday } from "./time.js";
import { rng } from "./rng.js";

export interface SolveOptions {
  seed?: number;
  iterations?: number;
  timeLimitMs?: number;
  /** "fresh": keep only locked assignments. "improve": also start from the other existing ones (dropping any that break a rule). */
  mode?: "fresh" | "improve";
}

export interface SolveResult {
  assignments: Assignment[];
  score: Score;
  stats: {
    iterations: number;
    ms: number;
    stoppedBy: "iterations" | "time";
    initial: Score;
    seed: number;
    accepted: number;
    /** The solver's own incremental objective for the returned schedule; equals uncovered * 10000 + soft from evaluate(). */
    objective: number;
  };
}

export const UNCOVERED_WEIGHT = 10_000;

interface ShiftInfo {
  id: number;
  a: number;
  b: number;
  day: number;
  week: number;
  weekend: boolean;
  skillId: number;
  headcount: number;
  wd: number;
  start: number;
  end: number;
}

export function solve(inst: Instance, existing: Assignment[], opts: SolveOptions = {}): SolveResult {
  const t0 = Date.now();
  const seed = opts.seed ?? 1;
  const iterations = opts.iterations ?? 100_000;
  const timeLimit = opts.timeLimitMs ?? 20_000;
  const rand = rng(seed);
  const { rules } = inst;
  const W = rules.weights;

  // ---- Static data -------------------------------------------------------
  const mondays: string[] = [];
  const weekOf = (date: string) => {
    const m = weekStart(date);
    let i = mondays.indexOf(m);
    if (i < 0) i = mondays.push(m) - 1;
    return i;
  };
  for (let d = 0; d < inst.days; d++) weekOf(addDays(inst.startDate, d));

  const S: ShiftInfo[] = inst.shifts.map((s) => ({
    id: s.id,
    a: absMinute(inst.startDate, s.date, s.start),
    b: absMinute(inst.startDate, s.date, s.end),
    day: daysBetween(inst.startDate, s.date),
    week: weekOf(s.date),
    weekend: isWeekend(s.date),
    skillId: s.skillId,
    headcount: s.headcount,
    wd: weekday(s.date),
    start: s.start,
    end: s.end,
  }));
  const shiftIndex = new Map(S.map((s, i) => [s.id, i]));
  const E = inst.employees;
  const empIndex = new Map(E.map((e, i) => [e.id, i]));
  const nE = E.length;

  const unavail: Array<Array<[number, number]>> = E.map(() => []);
  for (const u of inst.unavailability) {
    const i = empIndex.get(u.employeeId);
    if (i !== undefined) unavail[i].push([absMinute(inst.startDate, u.date, u.start), absMinute(inst.startDate, u.date, u.end)]);
  }
  const weekTarget = E.map((e) => mondays.map((m) => e.minWeekMinutes * weekFraction(inst, m)));

  // Static per (employee, shift) eligibility and preference cost.
  const eligible: number[][] = S.map(() => []);
  const prefCost = E.map(() => new Float64Array(S.length));
  E.forEach((e, ei) => {
    const prefs = inst.preferences.filter((p) => p.employeeId === e.id);
    S.forEach((s, si) => {
      const today = prefs.filter((p) => p.weekday === s.wd);
      let c = 0;
      if (today.some((p) => p.kind === "avoid" && s.start < p.end && p.start < s.end)) c += W.avoidHit;
      const wants = today.filter((p) => p.kind === "prefer");
      if (wants.length && !wants.some((p) => s.start < p.end && p.start < s.end)) c += W.preferMiss;
      prefCost[ei][si] = c;
      if (e.skills.includes(s.skillId) && !unavail[ei].some(([u0, u1]) => s.a < u1 && u0 < s.b)) eligible[si].push(ei);
    });
  });

  // ---- Mutable state ----------------------------------------------------
  const crew: number[][] = S.map(() => []); // employee indexes per shift
  const locked = S.map(() => new Set<number>());
  const work: number[][] = E.map(() => []); // shift indexes per employee, sorted by start
  const weekMin = E.map(() => new Float64Array(mondays.length));
  const dayCount = E.map(() => new Int32Array(inst.days + 2));
  const weekendCount = new Int32Array(nE);
  let weekendSum = 0;
  let weekendSq = 0;

  const insertSorted = (list: number[], si: number) => {
    let k = list.length;
    while (k > 0 && S[list[k - 1]].a > S[si].a) k--;
    list.splice(k, 0, si);
  };

  function add(ei: number, si: number) {
    crew[si].push(ei);
    insertSorted(work[ei], si);
    weekMin[ei][S[si].week] += S[si].b - S[si].a;
    dayCount[ei][S[si].day]++;
    if (S[si].weekend) {
      weekendSum++;
      weekendSq += 2 * weekendCount[ei] + 1;
      weekendCount[ei]++;
    }
  }

  function remove(ei: number, si: number) {
    crew[si].splice(crew[si].indexOf(ei), 1);
    work[ei].splice(work[ei].indexOf(si), 1);
    weekMin[ei][S[si].week] -= S[si].b - S[si].a;
    dayCount[ei][S[si].day]--;
    if (S[si].weekend) {
      weekendSum--;
      weekendSq -= 2 * weekendCount[ei] - 1;
      weekendCount[ei]--;
    }
  }

  /** Can employee ei take shift si on top of what they have now, ignoring shift `except` (being swapped out)? */
  function canTake(ei: number, si: number, except = -1): boolean {
    const s = S[si];
    if (crew[si].includes(ei)) return false;
    const minutes = s.b - s.a;
    const exceptMinutes = except >= 0 && S[except].week === s.week ? S[except].b - S[except].a : 0;
    if (weekMin[ei][s.week] - exceptMinutes + minutes > E[ei].maxWeekMinutes) return false;
    for (const oi of work[ei]) {
      if (oi === except) continue;
      const o = S[oi];
      if (o.a >= s.b) {
        if (o.a - s.b < rules.minRestMinutes) return false;
      } else if (o.b <= s.a) {
        if (s.a - o.b < rules.minRestMinutes) return false;
      } else return false; // overlap
    }
    // Consecutive days if this day becomes a working day.
    const has = (d: number) => d >= 0 && d < inst.days && dayCount[ei][d] - (except >= 0 && S[except].day === d ? 1 : 0) > 0;
    if (!has(s.day)) {
      let run = 1;
      for (let d = s.day - 1; has(d); d--) run++;
      for (let d = s.day + 1; has(d); d++) run++;
      if (run > rules.maxConsecutiveDays) return false;
    }
    return true;
  }

  function employeeCost(ei: number): number {
    let c = 0;
    for (let w = 0; w < mondays.length; w++) c += (Math.max(0, weekTarget[ei][w] - weekMin[ei][w]) / 60) * W.underContractHour;
    for (const si of work[ei]) c += prefCost[ei][si];
    return c;
  }
  const fairness = () => (nE ? (weekendSq - (weekendSum * weekendSum) / nE) * W.weekendFairness : 0);
  let uncovered = 0;
  const empCost = new Float64Array(nE);
  const objective = () => uncovered * UNCOVERED_WEIGHT + empCost.reduce((a, b) => a + b, 0) + fairness();

  // ---- Initial assignment ------------------------------------------------
  const keep = opts.mode === "improve" ? existing : existing.filter((a) => a.locked);
  for (const a of keep.filter((x) => x.locked).concat(keep.filter((x) => !x.locked))) {
    const si = shiftIndex.get(a.shiftId);
    const ei = empIndex.get(a.employeeId);
    if (si === undefined || ei === undefined) continue;
    if (a.locked) {
      if (crew[si].includes(ei)) continue;
      add(ei, si); // locked assignments stay even if they break a rule
      locked[si].add(ei);
    } else if (crew[si].length < S[si].headcount && eligible[si].includes(ei) && canTake(ei, si)) {
      add(ei, si);
    }
  }

  // Greedy fill: hardest shifts first (fewest eligible people per open position).
  const order = S.map((_, i) => i).sort((x, y) => eligible[x].length / S[x].headcount - eligible[y].length / S[y].headcount || S[x].a - S[y].a);
  for (const si of order) {
    while (crew[si].length < S[si].headcount) {
      let best = -1;
      let bestDelta = Infinity;
      for (const ei of eligible[si]) {
        if (!canTake(ei, si)) continue;
        const before = employeeCost(ei) + fairness();
        add(ei, si);
        const delta = employeeCost(ei) + fairness() - before + rand() * 1e-6;
        remove(ei, si);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = ei;
        }
      }
      if (best < 0) break;
      add(best, si);
    }
  }
  for (let si = 0; si < S.length; si++) uncovered += Math.max(0, S[si].headcount - crew[si].length);
  for (let ei = 0; ei < nE; ei++) empCost[ei] = employeeCost(ei);

  const snapshot = (): Assignment[] => {
    const out: Assignment[] = [];
    crew.forEach((list, si) => list.forEach((ei) => out.push({ shiftId: S[si].id, employeeId: E[ei].id, locked: locked[si].has(ei) || undefined })));
    return out;
  };
  const initial = evaluate(inst, snapshot()).score;

  // ---- Simulated annealing -------------------------------------------------
  let current = objective();
  let best = current;
  let bestAssign = snapshot();
  let accepted = 0;
  const T0 = 2 * Math.max(W.avoidHit, W.underContractHour * 4, W.weekendFairness * 2);
  const T1 = 0.05;
  let it = 0;
  let stoppedBy: "iterations" | "time" = "iterations";

  for (; it < iterations; it++) {
    if ((it & 1023) === 0 && Date.now() - t0 > timeLimit) {
      stoppedBy = "time";
      break;
    }
    const T = T0 * Math.pow(T1 / T0, it / iterations);
    const si = Math.floor(rand() * S.length);
    const s = S[si];
    const r = rand();
    // Undo log for this move: [employee, shift, wasAdded]
    const log: Array<[number, number, boolean]> = [];
    const touched = new Set<number>();
    const doAdd = (ei: number, x: number) => {
      add(ei, x);
      log.push([ei, x, true]);
      touched.add(ei);
    };
    const doRemove = (ei: number, x: number) => {
      remove(ei, x);
      log.push([ei, x, false]);
      touched.add(ei);
    };

    let uncDelta = 0;
    if (crew[si].length < s.headcount && (r < 0.5 || crew[si].length === 0)) {
      // Fill an open position.
      if (!eligible[si].length) continue;
      const ei = eligible[si][Math.floor(rand() * eligible[si].length)];
      if (!canTake(ei, si)) continue;
      doAdd(ei, si);
      uncDelta = -1;
    } else if (crew[si].length) {
      const free = crew[si].filter((ei) => !locked[si].has(ei));
      if (!free.length) continue;
      const ei = free[Math.floor(rand() * free.length)];
      if (r < 0.75) {
        // Hand the shift to someone else.
        const cand = eligible[si][Math.floor(rand() * eligible[si].length)];
        if (cand === ei || !canTake(cand, si)) continue;
        doRemove(ei, si);
        doAdd(cand, si);
      } else {
        // Swap with another employee's shift.
        const sj = Math.floor(rand() * S.length);
        if (sj === si || !crew[sj].length) continue;
        const free2 = crew[sj].filter((x) => !locked[sj].has(x) && x !== ei);
        if (!free2.length) continue;
        const ej = free2[Math.floor(rand() * free2.length)];
        if (crew[si].includes(ej) || crew[sj].includes(ei)) continue;
        if (!eligible[sj].includes(ei) || !eligible[si].includes(ej)) continue;
        if (!canTake(ei, sj, si) || !canTake(ej, si, sj)) continue;
        doRemove(ei, si);
        doRemove(ej, sj);
        // Re-check with the real state: rest/overlap between the two new shifts themselves.
        if (!canTake(ei, sj) || !canTake(ej, si)) {
          undo(log);
          continue;
        }
        doAdd(ei, sj);
        doAdd(ej, si);
      }
    } else continue;

    const oldCosts = [...touched].map((ei) => [ei, empCost[ei]] as const);
    for (const ei of touched) empCost[ei] = employeeCost(ei);
    uncovered += uncDelta;
    const next = objective();
    const delta = next - current;
    if (delta <= 0 || rand() < Math.exp(-delta / T)) {
      current = next;
      accepted++;
      if (current < best - 1e-9) {
        best = current;
        bestAssign = snapshot();
      }
    } else {
      undo(log);
      uncovered -= uncDelta;
      for (const [ei, c] of oldCosts) empCost[ei] = c;
    }
  }

  function undo(log: Array<[number, number, boolean]>) {
    for (let k = log.length - 1; k >= 0; k--) {
      const [ei, x, added] = log[k];
      if (added) remove(ei, x);
      else add(ei, x);
    }
    log.length = 0;
  }

  const final = evaluate(inst, bestAssign);
  return {
    assignments: bestAssign,
    score: final.score,
    stats: { iterations: it, ms: Date.now() - t0, stoppedBy, initial, seed, accepted, objective: Math.round(best * 100) / 100 },
  };
}
