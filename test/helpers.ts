import { inject } from "vitest";
import { randomBytes } from "node:crypto";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/server/app.js";
import { createPool, migrate, type Db } from "../src/server/db.js";

/** A fresh, migrated database and an app instance on it. */
export async function freshApp(): Promise<{ app: FastifyInstance; db: Db; close: () => Promise<void> }> {
  const adminUrl = inject("adminUrl");
  const name = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = createPool(url.toString());
  await migrate(db);
  const app = await buildApp({ db });
  return {
    app,
    db,
    close: async () => {
      await app.close();
      await db.end();
    },
  };
}

export interface TestUser {
  id: number;
  cookie: string;
}

export async function signup(app: FastifyInstance, email: string, name = email.split("@")[0]): Promise<TestUser> {
  const res = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { email, name, password: "correct horse battery" } });
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.body}`);
  const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return { id: res.json().id, cookie };
}

/** Small authenticated request helper: call(user, "GET", url, body?) -> { status, body } */
export function client(app: FastifyInstance) {
  return async (user: TestUser | null, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url,
      payload: payload as object | undefined,
      headers: user ? { cookie: user.cookie } : {},
    });
    return { status: res.statusCode, body: res.body ? res.json() : undefined };
  };
}

/** A team with skills General (+ Supervisor), five employees and a simple weekday/weekend demand template. */
export async function newTeam(call: ReturnType<typeof client>, user: TestUser, name = "Harbor Street Market") {
  const t = (await call(user, "POST", "/api/teams", { name })).body as { id: number };
  const base = `/api/teams/${t.id}`;
  const skills = (await call(user, "GET", `${base}/skills`)).body as Array<{ id: number; name: string }>;
  const general = skills.find((s) => s.name === "General")!.id;
  const supervisor = skills.find((s) => s.name === "Supervisor")!.id;
  const emp: Record<string, number> = {};
  for (const [n, sup] of [["Ada", true], ["Bram", false], ["Cleo", false], ["Dario", true], ["Edda", false]] as const) {
    const r = await call(user, "POST", `${base}/employees`, { name: n, minWeekMinutes: 0, maxWeekMinutes: 40 * 60, skillIds: sup ? [general, supervisor] : [general] });
    emp[n] = r.body.id;
  }
  await call(user, "POST", `${base}/demand`, { weekdays: [0, 1, 2, 3, 4], start: 8 * 60, end: 16 * 60, skillId: general, headcount: 2 });
  await call(user, "POST", `${base}/demand`, { weekdays: [0, 1, 2, 3, 4, 5, 6], start: 12 * 60, end: 20 * 60, skillId: supervisor, headcount: 1 });
  return { teamId: t.id, base, general, supervisor, emp };
}
