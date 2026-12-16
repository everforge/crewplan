import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { z } from "zod";
import type { Db } from "./db.js";
import { HttpError, badRequest } from "./errors.js";
import * as auth from "./auth.js";
import * as teams from "./teams.js";
import * as staff from "./staff.js";
import * as schedules from "./schedules.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD").refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "not a calendar date");
const id = z.coerce.number().int().positive();
const minute = z.number().int().min(0).max(1439);
const SESSION_COOKIE = "cp_session";

const weights = z.object({
  underContractHour: z.number().min(0).max(1000),
  avoidHit: z.number().min(0).max(1000),
  preferMiss: z.number().min(0).max(1000),
  weekendFairness: z.number().min(0).max(1000),
});
type Span = { start: number; end: number };
const spanOk = (x: Span, maxLen: number) => x.end > x.start && x.end - x.start <= maxLen;
// A shift or window: start in [0, 1440), end after start, at most 24h long (end > 1440 crosses midnight).
const span = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ start: minute, end: z.number().int().min(1).max(2880), ...shape }).refine((x) => spanOk(x as Span, 1440), "end must be after start and within 24 hours");
const dayWindow = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ start: minute.default(0), end: z.number().int().min(1).max(1440).default(1440), ...shape }).refine((x) => spanOk(x as Span, 1440), "end must be after start");

const schemas = {
  signup: z.object({ email: z.string().trim().email(), name: z.string().trim().min(1).max(100), password: z.string().min(8).max(200) }),
  login: z.object({ email: z.string().trim(), password: z.string() }),
  team: z.object({ name: z.string().trim().min(1).max(100) }),
  teamPatch: z.object({
    name: z.string().trim().min(1).max(100).optional(),
    rules: z.object({ minRestMinutes: z.number().int().min(0).max(2880), maxConsecutiveDays: z.number().int().min(1).max(42), weights }).optional(),
  }),
  member: z.object({ email: z.string().trim().email(), role: z.enum(teams.ROLES) }),
  skill: z.object({ name: z.string().trim().min(1).max(60), color: z.string().regex(/^#[0-9a-f]{6}$/).optional() }),
  employee: z
    .object({
      name: z.string().trim().min(1).max(100),
      minWeekMinutes: z.number().int().min(0).max(10080),
      maxWeekMinutes: z.number().int().min(0).max(10080),
      skillIds: z.array(id).max(50),
      active: z.boolean().optional(),
    })
    .refine((e) => e.minWeekMinutes <= e.maxWeekMinutes, "minimum hours above maximum"),
  unavailability: dayWindow({ employeeId: id, date: isoDate, note: z.string().max(200).optional() }),
  preference: dayWindow({ employeeId: id, weekday: z.number().int().min(0).max(6), kind: z.enum(["prefer", "avoid"]) }),
  demand: span({ weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7), skillId: id, headcount: z.number().int().min(1).max(200) }),
  schedule: z.object({ name: z.string().trim().min(1).max(100), startDate: isoDate, days: z.number().int().min(1).max(42) }),
  versioned: z.object({ version: z.number().int().positive() }),
  shift: span({ version: z.number().int().positive(), date: isoDate, skillId: id, headcount: z.number().int().min(1).max(200) }),
  shiftPatch: z.object({ version: z.number().int().positive(), headcount: z.number().int().min(1).max(200) }),
  assignment: z.object({ version: z.number().int().positive(), shiftId: id, employeeId: id, locked: z.boolean().optional() }),
  lock: z.object({ version: z.number().int().positive(), shiftId: id, employeeId: id, locked: z.boolean() }),
  solve: z.object({
    version: z.number().int().positive(),
    seed: z.number().int().min(0).max(2 ** 31 - 1).optional(),
    iterations: z.number().int().min(0).max(5_000_000).optional(),
    mode: z.enum(["fresh", "improve"]).optional(),
  }),
  range: z.object({ from: isoDate.optional(), to: isoDate.optional() }),
};

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw badRequest(`${issue.path.join(".") || "body"}: ${issue.message}`, r.error.issues);
  }
  return r.data;
}

declare module "fastify" {
  interface FastifyRequest {
    user: auth.SessionUser | null;
  }
}

export interface AppOptions {
  db: Db;
  webDir?: string; // built SPA to serve at /
  logger?: boolean;
  secureCookies?: boolean;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const { db } = opts;
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 6 * 1024 * 1024 });
  await app.register(cookie);
  app.decorateRequest("user", null);

  app.addHook("preHandler", async (req) => {
    req.user = await auth.userForSession(db, req.cookies[SESSION_COOKIE]);
  });

  app.setErrorHandler((error, _req, reply) => {
    const err = error as Error & { code?: string; statusCode?: number };
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    const pgCode = err.code;
    if (pgCode === "23514" || pgCode === "23503" || pgCode === "22P02") return reply.status(400).send({ error: err.message });
    if (pgCode === "23P01" || pgCode === "55000" || pgCode === "40001") return reply.status(409).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    app.log.error(err);
    return reply.status(500).send({ error: "internal error" });
  });

  const user = (req: FastifyRequest) => {
    if (!req.user) throw new HttpError(401, "sign in first");
    return req.user;
  };
  /** The caller, the team from the URL and their role, checked against the minimum role. */
  const team = async (req: FastifyRequest, min: teams.Role = "viewer") => {
    const u = user(req);
    const teamId = parse(id, (req.params as { teamId: string }).teamId);
    const role = await teams.requireRole(db, teamId, u.id, min);
    return { u, teamId, role };
  };
  const param = (req: FastifyRequest, name: string) => parse(id, (req.params as Record<string, string>)[name]);
  const setSession = (reply: import("fastify").FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: opts.secureCookies ?? false,
      maxAge: auth.SESSION_DAYS * 86400,
    });

  // ------------------------------------------------------------ auth
  app.get("/api/health", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });

  app.post("/api/auth/signup", async (req, reply) => {
    const body = parse(schemas.signup, req.body);
    let userId: number;
    try {
      userId = (
        await db.query<{ id: number }>("INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id", [
          body.email,
          body.name,
          await auth.hashPassword(body.password),
        ])
      ).rows[0].id;
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw badRequest("an account with this email already exists");
      throw e;
    }
    setSession(reply, await auth.createSession(db, userId));
    return reply.status(201).send({ id: userId, email: body.email, name: body.name });
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = parse(schemas.login, req.body);
    const row = (
      await db.query<{ id: number; email: string; name: string; password_hash: string }>(
        "SELECT id, email, name, password_hash FROM users WHERE lower(email) = lower($1)",
        [body.email],
      )
    ).rows[0];
    if (!row || !(await auth.verifyPassword(body.password, row.password_hash))) {
      throw new HttpError(401, "wrong email or password");
    }
    setSession(reply, await auth.createSession(db, row.id));
    return { id: row.id, email: row.email, name: row.name };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await auth.deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/me", async (req) => user(req));

  // ------------------------------------------------------------ teams
  app.get("/api/teams", async (req) => teams.listTeams(db, user(req).id));
  app.post("/api/teams", async (req, reply) => reply.status(201).send(await teams.createTeam(db, user(req).id, parse(schemas.team, req.body).name)));
  app.get("/api/teams/:teamId", async (req) => {
    const { u, teamId } = await team(req);
    return teams.getTeam(db, teamId, u.id);
  });
  app.patch("/api/teams/:teamId", async (req) => {
    const { teamId } = await team(req, "owner");
    return teams.updateTeam(db, teamId, parse(schemas.teamPatch, req.body));
  });
  app.put("/api/teams/:teamId/members", async (req) => {
    const { teamId } = await team(req, "owner");
    const body = parse(schemas.member, req.body);
    await teams.setMember(db, teamId, body.email, body.role);
    return { ok: true };
  });

  // ------------------------------------------------------------ staff
  app.get("/api/teams/:teamId/skills", async (req) => staff.listSkills(db, (await team(req)).teamId));
  app.post("/api/teams/:teamId/skills", async (req, reply) => {
    const { teamId } = await team(req, "manager");
    const body = parse(schemas.skill, req.body);
    return reply.status(201).send(await staff.createSkill(db, teamId, body.name, body.color));
  });
  app.delete("/api/teams/:teamId/skills/:skillId", async (req, reply) => {
    const { teamId } = await team(req, "manager");
    await staff.deleteSkill(db, teamId, param(req, "skillId"));
    return reply.status(204).send();
  });

  app.get("/api/teams/:teamId/employees", async (req) => staff.listEmployees(db, (await team(req)).teamId));
  app.post("/api/teams/:teamId/employees", async (req, reply) => {
    const { teamId } = await team(req, "manager");
    return reply.status(201).send(await staff.createEmployee(db, teamId, parse(schemas.employee, req.body)));
  });
  app.put("/api/teams/:teamId/employees/:employeeId", async (req) => {
    const { teamId } = await team(req, "manager");
    return staff.updateEmployee(db, teamId, param(req, "employeeId"), parse(schemas.employee, req.body));
  });

  app.get("/api/teams/:teamId/unavailability", async (req) => {
    const { teamId } = await team(req);
    const q = parse(schemas.range, req.query);
    return staff.listUnavailability(db, teamId, q.from, q.to);
  });
  app.post("/api/teams/:teamId/unavailability", async (req, reply) => {
    const { teamId } = await team(req, "manager");
    return reply.status(201).send(await staff.addUnavailability(db, teamId, parse(schemas.unavailability, req.body)));
  });
  app.get("/api/teams/:teamId/preferences", async (req) => staff.listPreferences(db, (await team(req)).teamId));
  app.post("/api/teams/:teamId/preferences", async (req, reply) => {
    const { teamId } = await team(req, "manager");
    return reply.status(201).send(await staff.addPreference(db, teamId, parse(schemas.preference, req.body)));
  });
  app.get("/api/teams/:teamId/demand", async (req) => staff.listDemand(db, (await team(req)).teamId));
  app.post("/api/teams/:teamId/demand", async (req, reply) => {
    const { teamId } = await team(req, "manager");
    return reply.status(201).send(await staff.addDemand(db, teamId, parse(schemas.demand, req.body)));
  });
  for (const table of ["unavailability", "preferences", "demand"] as const) {
    app.delete(`/api/teams/:teamId/${table}/:rowId`, async (req, reply) => {
      const { teamId } = await team(req, "manager");
      await staff.deleteRow(db, table, teamId, param(req, "rowId"));
      return reply.status(204).send();
    });
  }

  // ------------------------------------------------------------ schedules
  const S = "/api/teams/:teamId/schedules/:scheduleId";
  app.get("/api/teams/:teamId/schedules", async (req) => schedules.listSchedules(db, (await team(req)).teamId));
  app.post("/api/teams/:teamId/schedules", async (req, reply) => {
    const { u, teamId } = await team(req, "manager");
    return reply.status(201).send(await schedules.createSchedule(db, teamId, u.id, parse(schemas.schedule, req.body)));
  });
  app.get(S, async (req) => schedules.getSchedule(db, (await team(req)).teamId, param(req, "scheduleId")));
  app.delete(S, async (req, reply) => {
    const { teamId } = await team(req, "manager");
    await schedules.deleteSchedule(db, teamId, param(req, "scheduleId"));
    return reply.status(204).send();
  });
  app.get(`${S}/export.csv`, async (req, reply) => {
    const { teamId } = await team(req);
    const csv = await schedules.exportCsv(db, teamId, param(req, "scheduleId"));
    return reply.type("text/csv; charset=utf-8").header("content-disposition", "attachment; filename=schedule.csv").send(csv);
  });
  app.post(`${S}/shifts`, async (req, reply) => {
    const { teamId } = await team(req, "manager");
    const { version, ...shift } = parse(schemas.shift, req.body);
    return reply.status(201).send(await schedules.addShift(db, teamId, param(req, "scheduleId"), version, shift));
  });
  app.patch(`${S}/shifts/:shiftId`, async (req) => {
    const { teamId } = await team(req, "manager");
    const body = parse(schemas.shiftPatch, req.body);
    return schedules.updateShift(db, teamId, param(req, "scheduleId"), param(req, "shiftId"), body.version, body.headcount);
  });
  app.delete(`${S}/shifts/:shiftId`, async (req) => {
    const { teamId } = await team(req, "manager");
    const { version } = parse(z.object({ version: z.coerce.number().int().positive() }), req.query);
    return schedules.deleteShift(db, teamId, param(req, "scheduleId"), param(req, "shiftId"), version);
  });
  app.post(`${S}/assignments`, async (req, reply) => {
    const { teamId } = await team(req, "manager");
    const { version, ...a } = parse(schemas.assignment, req.body);
    return reply.status(201).send(await schedules.assign(db, teamId, param(req, "scheduleId"), version, a));
  });
  app.post(`${S}/assignments/remove`, async (req) => {
    const { teamId } = await team(req, "manager");
    const { version, ...a } = parse(schemas.assignment, req.body);
    return schedules.unassign(db, teamId, param(req, "scheduleId"), version, a);
  });
  app.post(`${S}/assignments/lock`, async (req) => {
    const { teamId } = await team(req, "manager");
    const { version, ...a } = parse(schemas.lock, req.body);
    return schedules.setLocked(db, teamId, param(req, "scheduleId"), version, a);
  });
  app.post(`${S}/solve`, async (req) => {
    const { u, teamId } = await team(req, "manager");
    const { version, ...opts } = parse(schemas.solve, req.body);
    return schedules.solveSchedule(db, teamId, param(req, "scheduleId"), u.id, version, { ...opts, timeLimitMs: 15_000 });
  });
  app.post(`${S}/publish`, async (req) => {
    const { teamId } = await team(req, "manager");
    return schedules.publish(db, teamId, param(req, "scheduleId"), parse(schemas.versioned, req.body).version);
  });
  app.post(`${S}/reopen`, async (req) => {
    const { teamId } = await team(req, "manager");
    return schedules.reopen(db, teamId, param(req, "scheduleId"), parse(schemas.versioned, req.body).version);
  });

  app.all("/api/*", async (_req, reply) => reply.status(404).send({ error: "no such endpoint" }));

  // ------------------------------------------------------------ web app
  if (opts.webDir && existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir });
    app.setNotFoundHandler((_req, reply) => reply.sendFile("index.html"));
  }
  return app;
}
