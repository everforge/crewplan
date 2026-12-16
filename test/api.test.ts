import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, freshApp, newTeam, signup, type TestUser } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof freshApp>>;
let call: ReturnType<typeof client>;
let owner: TestUser;
let other: TestUser;

beforeAll(async () => {
  ctx = await freshApp();
  call = client(ctx.app);
  owner = await signup(ctx.app, "owner@example.com");
  other = await signup(ctx.app, "other@example.com");
});
afterAll(() => ctx.close());

describe("auth and teams", () => {
  it("rejects anonymous requests and hides other teams", async () => {
    expect((await call(null, "GET", "/api/teams")).status).toBe(401);
    const { base } = await newTeam(call, owner);
    expect((await call(other, "GET", base)).status).toBe(404);
    expect((await call(other, "GET", `${base}/employees`)).status).toBe(404);
  });

  it("enforces roles: viewers read, managers edit, owners manage members", async () => {
    const { base, general } = await newTeam(call, owner);
    expect((await call(owner, "PUT", `${base}/members`, { email: "other@example.com", role: "viewer" })).status).toBe(200);
    const list = (await call(other, "GET", `${base}/employees`)).body;
    expect(list).toHaveLength(5);
    expect(list.find((e: { name: string }) => e.name === "Ada").skillIds).toEqual([expect.any(Number), expect.any(Number)]);
    expect((await call(other, "POST", `${base}/employees`, { name: "X", minWeekMinutes: 0, maxWeekMinutes: 60, skillIds: [general] })).status).toBe(403);
    await call(owner, "PUT", `${base}/members`, { email: "other@example.com", role: "manager" });
    expect((await call(other, "POST", `${base}/employees`, { name: "X", minWeekMinutes: 0, maxWeekMinutes: 60, skillIds: [general] })).status).toBe(201);
    expect((await call(other, "PUT", `${base}/members`, { email: "owner@example.com", role: "viewer" })).status).toBe(403);
    // The last owner cannot demote themselves.
    expect((await call(owner, "PUT", `${base}/members`, { email: "owner@example.com", role: "viewer" })).status).toBe(409);
  });

  it("validates input and keeps references inside the team", async () => {
    const a = await newTeam(call, owner, "A");
    const b = await newTeam(call, owner, "B");
    expect((await call(owner, "POST", `${a.base}/employees`, { name: "Y", minWeekMinutes: 600, maxWeekMinutes: 60, skillIds: [] })).status).toBe(400);
    // A skill id from team B cannot be given to an employee of team A.
    expect((await call(owner, "POST", `${a.base}/employees`, { name: "Y", minWeekMinutes: 0, maxWeekMinutes: 60, skillIds: [b.general] })).status).toBe(400);
    expect((await call(owner, "POST", `${a.base}/demand`, { weekdays: [0], start: 600, end: 500, skillId: a.general, headcount: 1 })).status).toBe(400);
  });
});

describe("schedules", () => {
  async function setup() {
    const t = await newTeam(call, owner, `T${Math.random()}`);
    // 2027-01-04 is a Monday: 7 days -> 5 general shifts (x2) + 7 supervisor shifts.
    const s = (await call(owner, "POST", `${t.base}/schedules`, { name: "Week 1", startDate: "2027-01-04", days: 7 })).body;
    const url = `${t.base}/schedules/${s.id}`;
    return { ...t, url, view: async () => (await call(owner, "GET", url)).body };
  }

  it("generates shifts from the demand template", async () => {
    const { view } = await setup();
    const v = await view();
    expect(v.shifts).toHaveLength(12);
    expect(v.score.uncovered).toBe(17);
    expect(v.version).toBe(1);
  });

  it("solves, keeps locked assignments, and publishes only without violations", async () => {
    const { url, view, emp, general } = await setup();
    let v = await view();
    const monGeneral = v.shifts.find((s: { skillId: number }) => s.skillId === general);
    let r = await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: monGeneral.id, employeeId: emp.Edda, locked: true });
    expect(r.status).toBe(201);
    r = await call(owner, "POST", `${url}/solve`, { version: r.body.version, seed: 3, iterations: 20000 });
    expect(r.status).toBe(200);
    expect(r.body.after.hard).toBe(0);
    v = await view();
    expect(v.assignments).toContainEqual({ shiftId: monGeneral.id, employeeId: emp.Edda, locked: true, source: "manual" });
    expect(v.score.hard).toBe(0);
    expect(v.lastRun.seed).toBe(3);
    r = await call(owner, "POST", `${url}/publish`, { version: v.version });
    expect(r.status).toBe(200);
    // Frozen once published, at the API and in the database.
    v = await view();
    expect(v.status).toBe("published");
    expect((await call(owner, "POST", `${url}/solve`, { version: v.version })).status).toBe(409);
    await expect(ctx.db.query("DELETE FROM assignments WHERE schedule_id = $1", [v.id])).rejects.toThrow(/published/);
    r = await call(owner, "POST", `${url}/reopen`, { version: v.version });
    expect(r.status).toBe(200);
    const csv = await ctx.app.inject({ method: "GET", url: `${url}/export.csv`, headers: { cookie: owner.cookie } });
    expect(csv.body.split("\n")[0]).toBe("date,start,end,employee,skill,locked");
    expect(csv.body.trim().split("\n")).toHaveLength(1 + v.assignments.length);
  });

  it("rejects stale versions with 409", async () => {
    const { url, view, emp, general } = await setup();
    const v = await view();
    const sh = v.shifts.find((s: { skillId: number }) => s.skillId === general);
    expect((await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: sh.id, employeeId: emp.Ada })).status).toBe(201);
    const stale = await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: sh.id, employeeId: emp.Bram });
    expect(stale.status).toBe(409);
    expect(stale.body.details.version).toBe(v.version + 1);
  });

  it("lets the database refuse skill mismatches, double booking and overstaffing", async () => {
    const { url, view, emp, general, supervisor } = await setup();
    let v = await view();
    const gen = v.shifts.find((s: { skillId: number }) => s.skillId === general); // Mon 08-16
    const sup = v.shifts.find((s: { skillId: number; date: string }) => s.skillId === supervisor && s.date === gen.date); // Mon 12-20
    let r = await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: sup.id, employeeId: emp.Bram });
    expect(r.status).toBe(400); // Bram is not a supervisor
    r = await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: gen.id, employeeId: emp.Ada });
    r = await call(owner, "POST", `${url}/assignments`, { version: r.body.version, shiftId: sup.id, employeeId: emp.Ada });
    expect(r.status).toBe(409); // overlaps 08-16
    v = await view();
    r = await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: gen.id, employeeId: emp.Bram });
    r = await call(owner, "POST", `${url}/assignments`, { version: r.body.version, shiftId: gen.id, employeeId: emp.Cleo });
    expect(r.status).toBe(400); // headcount 2
    expect(r.body.error).toMatch(/fully staffed/);
  });

  it("reports softer rule breaks in a draft and blocks publishing", async () => {
    const { url, view, emp, base, teamId } = await setup();
    void teamId;
    let v = await view();
    const sh = v.shifts[0];
    await call(owner, "POST", `${base}/unavailability`, { employeeId: emp.Ada, date: sh.date });
    const r = await call(owner, "POST", `${url}/assignments`, { version: v.version, shiftId: sh.id, employeeId: emp.Ada });
    expect(r.status).toBe(201);
    v = await view();
    expect(v.violations.map((x: { rule: string }) => x.rule)).toEqual(["unavailable"]);
    const p = await call(owner, "POST", `${url}/publish`, { version: v.version });
    expect(p.status).toBe(422);
  });

  it("serializes concurrent assignment of one employee to overlapping shifts", async () => {
    const { url, view, emp, general, supervisor } = await setup();
    const v = await view();
    const gen = v.shifts.find((s: { skillId: number }) => s.skillId === general);
    const sup = v.shifts.find((s: { skillId: number; date: string }) => s.skillId === supervisor && s.date === gen.date);
    // Bypass the version check to race two writers straight into the database.
    const insert = (shiftId: number) =>
      ctx.db.query("INSERT INTO assignments (schedule_id, shift_id, team_id, employee_id, source) SELECT schedule_id, id, team_id, $2, 'manual' FROM shifts WHERE id = $1", [shiftId, emp.Dario]);
    const results = await Promise.allSettled([insert(gen.id), insert(sup.id)]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
});
