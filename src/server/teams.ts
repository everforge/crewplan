import type { Db } from "./db.js";
import { withTransaction } from "./db.js";
import { HttpError, badRequest, forbidden, notFound } from "./errors.js";
import { DEFAULT_RULES, type Rules } from "../core/model.js";

export const ROLES = ["owner", "manager", "viewer"] as const;
export type Role = (typeof ROLES)[number];
const rank: Record<Role, number> = { viewer: 0, manager: 1, owner: 2 };

/** Resolve the caller's role in a team. Non-members get 404 so team ids don't leak. */
export async function requireRole(db: Db, teamId: number, userId: number, min: Role = "viewer"): Promise<Role> {
  const r = await db.query<{ role: Role }>("SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2", [teamId, userId]);
  const role = r.rows[0]?.role;
  if (!role) throw notFound("team not found");
  if (rank[role] < rank[min]) throw forbidden(`needs the ${min} role`);
  return role;
}

const STARTER_SKILLS: Array<[string, string]> = [
  ["General", "#2459d6"],
  ["Supervisor", "#b54708"],
];

export async function createTeam(db: Db, userId: number, name: string) {
  return withTransaction(db, async (c) => {
    const team = (await c.query<{ id: number; name: string }>("INSERT INTO teams (name, rules) VALUES ($1, $2) RETURNING id, name", [name, DEFAULT_RULES])).rows[0];
    await c.query("INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'owner')", [team.id, userId]);
    for (const [skill, color] of STARTER_SKILLS) await c.query("INSERT INTO skills (team_id, name, color) VALUES ($1, $2, $3)", [team.id, skill, color]);
    return { ...team, role: "owner" as Role };
  });
}

export async function listTeams(db: Db, userId: number) {
  return (
    await db.query(
      `SELECT t.id, t.name, m.role,
              (SELECT count(*) FROM employees e WHERE e.team_id = t.id AND e.active) AS employees
       FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1 ORDER BY t.name, t.id`,
      [userId],
    )
  ).rows;
}

export async function getTeam(db: Db, teamId: number, userId: number) {
  const role = await requireRole(db, teamId, userId);
  const team = (await db.query<{ id: number; name: string; rules: Rules }>("SELECT id, name, rules FROM teams WHERE id = $1", [teamId])).rows[0];
  const members = (
    await db.query("SELECT u.id, u.name, u.email, m.role FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 ORDER BY u.name", [teamId])
  ).rows;
  return { ...team, role, members };
}

export async function updateTeam(db: Db, teamId: number, patch: { name?: string; rules?: Rules }) {
  const r = await db.query(
    "UPDATE teams SET name = COALESCE($2, name), rules = COALESCE($3, rules) WHERE id = $1 RETURNING id, name, rules",
    [teamId, patch.name ?? null, patch.rules ?? null],
  );
  return r.rows[0];
}

export async function setMember(db: Db, teamId: number, email: string, role: Role) {
  const u = (await db.query<{ id: number }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email])).rows[0];
  if (!u) throw badRequest("no user with that email; they need to sign up first");
  const owners = await db.query("SELECT user_id FROM team_members WHERE team_id = $1 AND role = 'owner'", [teamId]);
  if (role !== "owner" && owners.rowCount === 1 && owners.rows[0].user_id === u.id) throw new HttpError(409, "a team needs at least one owner");
  await db.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [teamId, u.id, role],
  );
}
