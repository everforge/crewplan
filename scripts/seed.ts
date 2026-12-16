// `npm run seed`: demo users and a fictional grocery team with 26 staff, a weekly
// demand template and an empty two-week schedule to auto-fill. Everything is made up.
// Demo logins (local only):
//   demo@example.com / demo-password-1   (owner)
//   sam@example.com  / demo-password-2   (viewer)
import { hashPassword } from "../src/server/auth.js";
import { loadConfig } from "../src/server/config.js";
import { createPool, migrate } from "../src/server/db.js";
import * as teams from "../src/server/teams.js";
import * as staff from "../src/server/staff.js";
import * as schedules from "../src/server/schedules.js";
import { generateInstance } from "../src/core/generate.js";
import { addDays, daysBetween } from "../src/core/time.js";

const TEAM = "Harbor Street Market";
const START = "2027-01-04"; // a Monday

const db = createPool(loadConfig().databaseUrl);
await migrate(db);

async function user(email: string, name: string, password: string): Promise<number> {
  const existing = await db.query<{ id: number }>("SELECT id FROM users WHERE email = $1", [email]);
  if (existing.rows[0]) return existing.rows[0].id;
  return (
    await db.query<{ id: number }>("INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id", [email, name, await hashPassword(password)])
  ).rows[0].id;
}

const demo = await user("demo@example.com", "Demo User", "demo-password-1");
await user("sam@example.com", "Sam Example", "demo-password-2");

const already = await db.query("SELECT 1 FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1 AND t.name = $2", [demo, TEAM]);
if (already.rowCount) {
  console.log("Demo data already present.");
  await db.end();
  process.exit(0);
}

const team = await teams.createTeam(db, demo, TEAM);
await teams.setMember(db, team.id, "sam@example.com", "viewer");
await db.query("DELETE FROM skills WHERE team_id = $1", [team.id]);
const skillDefs: Array<[string, string]> = [["Floor", "#2459d6"], ["Till", "#067647"], ["Stock", "#6941c6"], ["Deli", "#c11574"], ["Supervisor", "#b54708"]];
const skill: Record<string, number> = {};
for (const [name, color] of skillDefs) skill[name] = (await staff.createSkill(db, team.id, name, color)).id;

// Staff, time off and wishes come from the seeded generator; its skill k maps to skillDefs[k-1].
const gen = generateInstance({ seed: 2027, employees: 26, days: 14, startDate: START, skills: 5 });
const idMap = new Map<number, number>();
for (const e of gen.employees) {
  const created = await staff.createEmployee(db, team.id, {
    name: e.name,
    minWeekMinutes: e.minWeekMinutes,
    maxWeekMinutes: e.maxWeekMinutes,
    skillIds: e.skills.map((k) => skill[skillDefs[k - 1][0]]),
  });
  idMap.set(e.id, created.id);
}
for (const u of gen.unavailability) {
  if (daysBetween(START, u.date) < 14) await staff.addUnavailability(db, team.id, { employeeId: idMap.get(u.employeeId)!, date: u.date, start: u.start, end: u.end, note: "day off" });
}
for (const p of gen.preferences) await staff.addPreference(db, team.id, { ...p, employeeId: idMap.get(p.employeeId)! });

// Weekly demand.
const h = (x: number) => x * 60;
const WEEK = [0, 1, 2, 3, 4];
const WEEKEND = [5, 6];
const ALL = [...WEEK, ...WEEKEND];
const demand: Array<[number[], number, number, string, number]> = [
  [WEEK, h(6), h(14), "Floor", 2],
  [WEEK, h(10), h(18), "Floor", 1],
  [WEEK, h(14), h(22), "Floor", 2],
  [WEEKEND, h(6), h(14), "Floor", 3],
  [WEEKEND, h(10), h(18), "Floor", 2],
  [WEEKEND, h(14), h(22), "Floor", 3],
  [ALL, h(8), h(16), "Till", 1],
  [ALL, h(14), h(22), "Till", 1],
  [WEEKEND, h(10), h(18), "Till", 1],
  [[0, 1, 2, 3, 4, 5], h(22), h(30), "Stock", 1],
  [ALL, h(9), h(17), "Deli", 1],
  [ALL, h(6), h(14), "Supervisor", 1],
  [ALL, h(14), h(22), "Supervisor", 1],
];
for (const [weekdays, start, end, name, headcount] of demand) await staff.addDemand(db, team.id, { weekdays, start, end, skillId: skill[name], headcount });

await schedules.createSchedule(db, team.id, demo, { name: "January, weeks 1-2", startDate: START, days: 14 });
console.log(`Seeded "${TEAM}": ${gen.employees.length} staff, schedule ${START} to ${addDays(START, 13)}.`);
console.log("Log in as demo@example.com / demo-password-1");
await db.end();
