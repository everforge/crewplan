// Schedules: shifts generated from the demand template, assignments, solving,
// publishing. Every change bumps schedules.version; callers pass the version
// they last saw and get 409 if someone else changed the schedule meanwhile.
import type { Client, Db } from "./db.js";
import { withTransaction } from "./db.js";
import { HttpError, badRequest, notFound } from "./errors.js";
import type { Assignment, Instance, Rules } from "../core/model.js";
import { evaluate } from "../core/validate.js";
import { solve, type SolveOptions } from "../core/solve.js";
import { addDays, hhmm, weekday } from "../core/time.js";

export interface ScheduleRow {
  id: number;
  team_id: number;
  name: string;
  start_date: string;
  days: number;
  status: "draft" | "published";
  version: number;
  published_at: string | null;
}

const conflict = (current: number) => new HttpError(409, "the schedule changed since you loaded it; reload and try again", { version: current });

export async function listSchedules(db: Db, teamId: number) {
  return (
    await db.query(
      `SELECT s.id, s.name, s.start_date AS "startDate", s.days, s.status, s.version, s.published_at AS "publishedAt",
              (SELECT COALESCE(sum(headcount), 0) FROM shifts WHERE schedule_id = s.id) AS positions,
              (SELECT count(*) FROM assignments WHERE schedule_id = s.id) AS filled
       FROM schedules s WHERE s.team_id = $1 ORDER BY s.start_date DESC, s.id DESC`,
      [teamId],
    )
  ).rows;
}

/** Create a draft schedule and generate its shifts from the team's weekly demand template. */
export async function createSchedule(db: Db, teamId: number, userId: number, input: { name: string; startDate: string; days: number }) {
  return withTransaction(db, async (c) => {
    const s = (
      await c.query<{ id: number }>(
        "INSERT INTO schedules (team_id, name, start_date, days, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [teamId, input.name, input.startDate, input.days, userId],
      )
    ).rows[0];
    const demand = (await c.query("SELECT weekday, start_min, end_min, skill_id, headcount FROM demand WHERE team_id = $1", [teamId])).rows;
    for (let d = 0; d < input.days; d++) {
      const date = addDays(input.startDate, d);
      for (const row of demand.filter((x) => x.weekday === weekday(date))) {
        await c.query(
          "INSERT INTO shifts (team_id, schedule_id, date, start_min, end_min, skill_id, headcount) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [teamId, s.id, date, row.start_min, row.end_min, row.skill_id, row.headcount],
        );
      }
    }
    return { id: s.id };
  });
}

async function lockSchedule(c: Client | Db, teamId: number, scheduleId: number, forUpdate: boolean): Promise<ScheduleRow> {
  const r = await c.query<ScheduleRow>(`SELECT * FROM schedules WHERE team_id = $1 AND id = $2 ${forUpdate ? "FOR UPDATE" : ""}`, [teamId, scheduleId]);
  if (!r.rows[0]) throw notFound("schedule not found");
  return r.rows[0];
}

/** Load a schedule as a solver/validator instance plus its current assignments. */
export async function loadInstance(c: Client | Db, teamId: number, scheduleId: number, forUpdate = false) {
  const sched = await lockSchedule(c, teamId, scheduleId, forUpdate);
  const end = addDays(sched.start_date, sched.days); // night shifts on the last day reach into this date
  // One query at a time: `c` may be a single transaction client.
  const team = await c.query<{ rules: Rules }>("SELECT rules FROM teams WHERE id = $1", [teamId]);
  const employees = await c.query(
    `SELECT e.id, e.name, e.min_week_minutes, e.max_week_minutes,
            COALESCE(array_agg(es.skill_id) FILTER (WHERE es.skill_id IS NOT NULL), '{}') AS skills
     FROM employees e LEFT JOIN employee_skills es ON es.employee_id = e.id
     WHERE e.team_id = $1 AND (e.active OR e.id IN (SELECT employee_id FROM assignments WHERE schedule_id = $2))
     GROUP BY e.id ORDER BY e.name, e.id`,
    [teamId, scheduleId],
  );
  const shifts = await c.query("SELECT id, date, start_min, end_min, skill_id, headcount FROM shifts WHERE schedule_id = $1 ORDER BY date, start_min, skill_id, id", [scheduleId]);
  const unav = await c.query("SELECT employee_id, date, start_min, end_min FROM unavailability WHERE team_id = $1 AND date BETWEEN $2::date - 1 AND $3", [teamId, sched.start_date, end]);
  const prefs = await c.query("SELECT employee_id, weekday, start_min, end_min, kind FROM preferences WHERE team_id = $1", [teamId]);
  const assigns = await c.query("SELECT shift_id, employee_id, locked, source FROM assignments WHERE schedule_id = $1 ORDER BY shift_id, employee_id", [scheduleId]);
  const instance: Instance = {
    startDate: sched.start_date,
    days: sched.days,
    rules: team.rows[0].rules,
    employees: employees.rows.map((e) => ({ id: e.id, name: e.name, skills: e.skills.map(Number), minWeekMinutes: e.min_week_minutes, maxWeekMinutes: e.max_week_minutes })),
    shifts: shifts.rows.map((s) => ({ id: s.id, date: s.date, start: s.start_min, end: s.end_min, skillId: s.skill_id, headcount: s.headcount })),
    unavailability: unav.rows.map((u) => ({ employeeId: u.employee_id, date: u.date, start: u.start_min, end: u.end_min })),
    preferences: prefs.rows.map((p) => ({ employeeId: p.employee_id, weekday: p.weekday, start: p.start_min, end: p.end_min, kind: p.kind })),
  };
  const assignments: Array<Assignment & { source: string }> = assigns.rows.map((a) => ({
    shiftId: a.shift_id,
    employeeId: a.employee_id,
    locked: a.locked,
    source: a.source,
  }));
  return { sched, instance, assignments };
}

/** Everything the schedule screen needs: shifts, assignments, rule violations and score. */
export async function getSchedule(db: Db, teamId: number, scheduleId: number) {
  const { sched, instance, assignments } = await loadInstance(db, teamId, scheduleId);
  const ev = evaluate(instance, assignments);
  const lastRun = (
    await db.query(`SELECT seed, iterations, ms, before, after, created_at AS "createdAt" FROM solver_runs WHERE schedule_id = $1 ORDER BY id DESC LIMIT 1`, [scheduleId])
  ).rows[0];
  return {
    id: sched.id,
    name: sched.name,
    startDate: sched.start_date,
    days: sched.days,
    status: sched.status,
    version: sched.version,
    publishedAt: sched.published_at,
    rules: instance.rules,
    employees: instance.employees,
    shifts: instance.shifts,
    unavailability: instance.unavailability,
    preferences: instance.preferences,
    assignments,
    score: ev.score,
    violations: ev.violations,
    weekMinutes: Object.fromEntries([...ev.weekMinutes].map(([e, m]) => [e, Object.fromEntries(m)])),
    lastRun: lastRun ?? null,
  };
}

async function bump(c: Client, sched: ScheduleRow, expected: number) {
  if (sched.version !== expected) throw conflict(sched.version);
  if (sched.status === "published") throw new HttpError(409, "schedule is published; reopen it before changing it");
  await c.query("UPDATE schedules SET version = version + 1 WHERE id = $1", [sched.id]);
  return sched.version + 1;
}

export async function addShift(db: Db, teamId: number, scheduleId: number, version: number, s: { date: string; start: number; end: number; skillId: number; headcount: number }) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    if (s.date < sched.start_date || s.date >= addDays(sched.start_date, sched.days)) throw badRequest("date is outside the schedule");
    const v = await bump(c, sched, version);
    const r = await c.query<{ id: number }>(
      "INSERT INTO shifts (team_id, schedule_id, date, start_min, end_min, skill_id, headcount) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [teamId, scheduleId, s.date, s.start, s.end, s.skillId, s.headcount],
    );
    return { id: r.rows[0].id, version: v };
  });
}

export async function updateShift(db: Db, teamId: number, scheduleId: number, shiftId: number, version: number, headcount: number) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    const v = await bump(c, sched, version);
    const filled = (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM assignments WHERE shift_id = $1", [shiftId])).rows[0].n;
    if (headcount < filled) throw badRequest(`${filled} people are assigned; unassign some first`);
    const r = await c.query("UPDATE shifts SET headcount = $3 WHERE schedule_id = $1 AND id = $2", [scheduleId, shiftId, headcount]);
    if (!r.rowCount) throw notFound("shift not found");
    return { version: v };
  });
}

export async function deleteShift(db: Db, teamId: number, scheduleId: number, shiftId: number, version: number) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    const v = await bump(c, sched, version);
    const r = await c.query("DELETE FROM shifts WHERE schedule_id = $1 AND id = $2", [scheduleId, shiftId]);
    if (!r.rowCount) throw notFound("shift not found");
    return { version: v };
  });
}

export async function assign(db: Db, teamId: number, scheduleId: number, version: number, a: { shiftId: number; employeeId: number; locked?: boolean }) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    const v = await bump(c, sched, version);
    await c.query(
      `INSERT INTO assignments (schedule_id, shift_id, team_id, employee_id, locked, source) VALUES ($1, $2, $3, $4, $5, 'manual')
       ON CONFLICT (shift_id, employee_id) DO UPDATE SET locked = EXCLUDED.locked`,
      [scheduleId, a.shiftId, teamId, a.employeeId, a.locked ?? true],
    );
    return { version: v };
  });
}

export async function unassign(db: Db, teamId: number, scheduleId: number, version: number, a: { shiftId: number; employeeId: number }) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    const v = await bump(c, sched, version);
    const r = await c.query("DELETE FROM assignments WHERE schedule_id = $1 AND shift_id = $2 AND employee_id = $3", [scheduleId, a.shiftId, a.employeeId]);
    if (!r.rowCount) throw notFound("assignment not found");
    return { version: v };
  });
}

export async function setLocked(db: Db, teamId: number, scheduleId: number, version: number, a: { shiftId: number; employeeId: number; locked: boolean }) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    const v = await bump(c, sched, version);
    const r = await c.query("UPDATE assignments SET locked = $4 WHERE schedule_id = $1 AND shift_id = $2 AND employee_id = $3", [scheduleId, a.shiftId, a.employeeId, a.locked]);
    if (!r.rowCount) throw notFound("assignment not found");
    return { version: v };
  });
}

/** Run the solver and replace every unlocked assignment with its result, atomically. */
export async function solveSchedule(db: Db, teamId: number, scheduleId: number, userId: number, version: number, opts: SolveOptions) {
  return withTransaction(db, async (c) => {
    const { sched, instance, assignments } = await loadInstance(c, teamId, scheduleId, true);
    const v = await bump(c, sched, version);
    const before = evaluate(instance, assignments).score;
    const seed = opts.seed ?? 1;
    const result = solve(instance, assignments, { ...opts, seed });
    await c.query("DELETE FROM assignments WHERE schedule_id = $1 AND NOT locked", [scheduleId]);
    const fresh = result.assignments.filter((a) => !a.locked);
    if (fresh.length) {
      await c.query(
        `INSERT INTO assignments (schedule_id, shift_id, team_id, employee_id, locked, source)
         SELECT $1, s, $2, e, false, 'solver' FROM unnest($3::bigint[], $4::bigint[]) AS x(s, e)`,
        [scheduleId, teamId, fresh.map((a) => a.shiftId), fresh.map((a) => a.employeeId)],
      );
    }
    await c.query("INSERT INTO solver_runs (schedule_id, started_by, seed, iterations, ms, before, after) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      scheduleId,
      userId,
      seed,
      result.stats.iterations,
      result.stats.ms,
      before,
      result.score,
    ]);
    return { version: v, before, after: result.score, stats: result.stats };
  });
}

export async function publish(db: Db, teamId: number, scheduleId: number, version: number) {
  return withTransaction(db, async (c) => {
    const { sched, instance, assignments } = await loadInstance(c, teamId, scheduleId, true);
    if (sched.version !== version) throw conflict(sched.version);
    if (sched.status === "published") throw new HttpError(409, "already published");
    const ev = evaluate(instance, assignments);
    if (ev.score.hard > 0) throw new HttpError(422, `fix ${ev.score.hard} rule violation(s) before publishing`, ev.violations);
    await c.query("UPDATE schedules SET status = 'published', published_at = now(), version = version + 1 WHERE id = $1", [scheduleId]);
    return { version: version + 1, uncovered: ev.score.uncovered };
  });
}

export async function reopen(db: Db, teamId: number, scheduleId: number, version: number) {
  return withTransaction(db, async (c) => {
    const sched = await lockSchedule(c, teamId, scheduleId, true);
    if (sched.version !== version) throw conflict(sched.version);
    if (sched.status !== "published") throw new HttpError(409, "schedule is not published");
    await c.query("UPDATE schedules SET status = 'draft', published_at = NULL, version = version + 1 WHERE id = $1", [scheduleId]);
    return { version: version + 1 };
  });
}

export async function deleteSchedule(db: Db, teamId: number, scheduleId: number) {
  const sched = await lockSchedule(db, teamId, scheduleId, false);
  if (sched.status === "published") throw new HttpError(409, "reopen the schedule before deleting it");
  await db.query("DELETE FROM schedules WHERE id = $1", [scheduleId]);
}

/** One row per assignment: date, start, end, employee, skill. */
export async function exportCsv(db: Db, teamId: number, scheduleId: number): Promise<string> {
  await lockSchedule(db, teamId, scheduleId, false);
  const rows = (
    await db.query(
      `SELECT s.date, s.start_min, s.end_min, e.name AS employee, k.name AS skill, a.locked
       FROM assignments a JOIN shifts s ON s.id = a.shift_id JOIN employees e ON e.id = a.employee_id JOIN skills k ON k.id = s.skill_id
       WHERE a.schedule_id = $1 ORDER BY s.date, s.start_min, k.name, e.name`,
      [scheduleId],
    )
  ).rows;
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ["date,start,end,employee,skill,locked"];
  for (const r of rows) {
    const end = r.end_min === 1440 ? "24:00" : r.end_min > 1440 ? `${hhmm(r.end_min)}+1` : hhmm(r.end_min);
    lines.push([r.date, hhmm(r.start_min), end, q(r.employee), q(r.skill), String(r.locked)].join(","));
  }
  return lines.join("\n") + "\n";
}
