// Starts one throwaway PostgreSQL cluster for the whole test run (or uses
// TEST_DATABASE_URL if set). Each test file then creates its own database.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import type { TestProject } from "vitest/node";
import { startPostgres } from "../scripts/pg.js";

declare module "vitest" {
  export interface ProvidedContext {
    adminUrl: string;
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

export default async function setup(project: TestProject) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide("adminUrl", process.env.TEST_DATABASE_URL);
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "crewplan-test-pg-"));
  // A fresh subdirectory: some embedded-postgres versions refuse an existing one.
  const pg = await startPostgres(path.join(dir, "data"), await freePort());
  project.provide("adminUrl", pg.url("postgres"));
  return async () => {
    await pg.stop();
    rmSync(dir, { recursive: true, force: true });
  };
}
