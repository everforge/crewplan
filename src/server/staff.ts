// Skills, employees, availability, preferences and the weekly demand template.
import type { Db } from "./db.js";
import { withTransaction } from "./db.js";
import { badRequest, notFound } from "./errors.js";

export interface EmployeeInput {
  name: string;
  minWeekMinutes: number;
  maxWeekMinutes: number;
  skillIds: number[];
  active?: boolean;
}

// ---------------------------------------------------------------- skills
export async function listSkills(db: Db, teamId: number) {
  return (await db.query("SELECT id, name, color FROM skills WHERE team_id = $1 ORDER BY id", [teamId])).rows;
}

export async function createSkill(db: Db, teamId: number, name: string, color?: string) {
  try {
    return (await db.query("INSERT INTO skills (team_id, name, color) VALUES ($1, $2, COALESCE($3, '#2459d6')) RETURNING id, name, color", [teamId, name, color ?? null])).rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw badRequest("a skill with this name already exists");
    throw e;
  }
}

export async function deleteSkill(db: Db, teamId: number, skillId: number) {
  try {
    const r = await db.query("DELETE FROM skills WHERE team_id = $1 AND id = $2", [teamId, skillId]);
    if (!r.rowCount) throw notFound("skill not found");
  } catch (e) {
    if ((e as { code?: string }).code === "23503") throw badRequest("skill is used by shifts in a schedule");
    throw e;
  }
}

// ---------------------------------------------------------------- employees
export async function listEmployees(db: Db, teamId: number) {
  const r = (
    await db.query(
      `SELECT e.id, e.name, e.min_week_minutes AS "minWeekMinutes", e.max_week_minutes AS "maxWeekMinutes", e.active,
              COALESCE(array_agg(es.skill_id ORDER BY es.skill_id) FILTER (WHERE es.skill_id IS NOT NULL), '{}') AS "skillIds"
       FROM employees e LEFT JOIN employee_skills es ON es.employee_id = e.id
       WHERE e.team_id = $1 GROUP BY e.id ORDER BY e.active DESC, e.name, e.id`,
      [teamId],
    )
  ).rows;
  // bigint[] comes back as strings.
  return r.map((e) => ({ ...e, skillIds: e.skillIds.map(Number) }));
}

async function setSkills(c: import("./db.js").Client, teamId: number, employeeId: number, skillIds: number[]) {
  await c.query("DELETE FROM employee_skills WHERE employee_id = $1", [employeeId]);
  for (const s of new Set(skillIds)) {
    await c.query("INSERT INTO employee_skills (team_id, employee_id, skill_id) VALUES ($1, $2, $3)", [teamId, employeeId, s]);
  }
}

export async function createEmployee(db: Db, teamId: number, input: EmployeeInput) {
  return withTransaction(db, async (c) => {
    const e = (
      await c.query<{ id: number }>(
        "INSERT INTO employees (team_id, name, min_week_minutes, max_week_minutes, active) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [teamId, input.name, input.minWeekMinutes, input.maxWeekMinutes, input.active ?? true],
      )
    ).rows[0];
    await setSkills(c, teamId, e.id, input.skillIds);
    return { id: e.id, ...input, active: input.active ?? true };
  });
}

export async function updateEmployee(db: Db, teamId: number, employeeId: number, input: EmployeeInput) {
  return withTransaction(db, async (c) => {
    const r = await c.query(
      "UPDATE employees SET name = $3, min_week_minutes = $4, max_week_minutes = $5, active = COALESCE($6, active) WHERE team_id = $1 AND id = $2",
      [teamId, employeeId, input.name, input.minWeekMinutes, input.maxWeekMinutes, input.active ?? null],
    );
    if (!r.rowCount) throw notFound("employee not found");
    await setSkills(c, teamId, employeeId, input.skillIds);
    return { id: employeeId, ...input };
  });
}

// ---------------------------------------------------------------- availability and preferences
export async function listUnavailability(db: Db, teamId: number, from?: string, to?: string) {
  return (
    await db.query(
      `SELECT id, employee_id AS "employeeId", date, start_min AS start, end_min AS "end", note FROM unavailability
       WHERE team_id = $1 AND ($2::date IS NULL OR date >= $2) AND ($3::date IS NULL OR date <= $3) ORDER BY date, employee_id`,
      [teamId, from ?? null, to ?? null],
    )
  ).rows;
}

export async function addUnavailability(db: Db, teamId: number, u: { employeeId: number; date: string; start: number; end: number; note?: string }) {
  return (
    await db.query(
      `INSERT INTO unavailability (team_id, employee_id, date, start_min, end_min, note) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, employee_id AS "employeeId", date, start_min AS start, end_min AS "end", note`,
      [teamId, u.employeeId, u.date, u.start, u.end, u.note ?? ""],
    )
  ).rows[0];
}

export async function deleteRow(db: Db, table: "unavailability" | "preferences" | "demand", teamId: number, rowId: number) {
  const r = await db.query(`DELETE FROM ${table} WHERE team_id = $1 AND id = $2`, [teamId, rowId]);
  if (!r.rowCount) throw notFound();
}

export async function listPreferences(db: Db, teamId: number) {
  return (
    await db.query(
      `SELECT id, employee_id AS "employeeId", weekday, start_min AS start, end_min AS "end", kind FROM preferences
       WHERE team_id = $1 ORDER BY employee_id, weekday, start_min`,
      [teamId],
    )
  ).rows;
}

export async function addPreference(db: Db, teamId: number, p: { employeeId: number; weekday: number; start: number; end: number; kind: "prefer" | "avoid" }) {
  return (
    await db.query(
      `INSERT INTO preferences (team_id, employee_id, weekday, start_min, end_min, kind) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, employee_id AS "employeeId", weekday, start_min AS start, end_min AS "end", kind`,
      [teamId, p.employeeId, p.weekday, p.start, p.end, p.kind],
    )
  ).rows[0];
}

// ---------------------------------------------------------------- demand template
export async function listDemand(db: Db, teamId: number) {
  return (
    await db.query(
      `SELECT id, weekday, start_min AS start, end_min AS "end", skill_id AS "skillId", headcount FROM demand
       WHERE team_id = $1 ORDER BY weekday, start_min, skill_id`,
      [teamId],
    )
  ).rows;
}

export async function addDemand(db: Db, teamId: number, d: { weekdays: number[]; start: number; end: number; skillId: number; headcount: number }) {
  return withTransaction(db, async (c) => {
    const out = [];
    for (const wd of new Set(d.weekdays)) {
      out.push(
        (
          await c.query(
            `INSERT INTO demand (team_id, weekday, start_min, end_min, skill_id, headcount) VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id, weekday, start_min AS start, end_min AS "end", skill_id AS "skillId", headcount`,
            [teamId, wd, d.start, d.end, d.skillId, d.headcount],
          )
        ).rows[0],
      );
    }
    return out;
  });
}
