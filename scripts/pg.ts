// Start a private PostgreSQL cluster for development and tests, with no Docker.
// Order of preference: PostgreSQL binaries on this machine (PG_BIN, PATH, or
// /usr/lib/postgresql/*/bin, /usr/local/pgsql/bin), then the optional
// `embedded-postgres` npm package. PG_EMBEDDED=1 forces the npm package.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

export interface RunningPostgres {
  url: (database: string) => string;
  port: number;
  stop: () => Promise<void>;
  kind: "system" | "embedded";
}

const USER = "crewplan";

export function findPgBin(): string | null {
  const candidates: string[] = [];
  if (process.env.PG_BIN) candidates.push(process.env.PG_BIN);
  const onPath = spawnSync("sh", ["-c", "command -v pg_ctl"], { encoding: "utf8" }).stdout.trim();
  if (onPath) candidates.push(path.dirname(onPath));
  for (const root of ["/usr/lib/postgresql", "/usr/pgsql"]) {
    if (existsSync(root)) {
      for (const v of readdirSync(root).sort((a, b) => Number(b) - Number(a))) candidates.push(path.join(root, v, "bin"));
    }
  }
  candidates.push("/usr/local/pgsql/bin", "/usr/local/bin", "/opt/homebrew/bin");
  return candidates.find((d) => existsSync(path.join(d, "pg_ctl")) && existsSync(path.join(d, "initdb"))) ?? null;
}

async function startSystem(bin: string, dataDir: string, port: number): Promise<RunningPostgres> {
  if (!existsSync(path.join(dataDir, "PG_VERSION"))) {
    mkdirSync(dataDir, { recursive: true });
    execFileSync(path.join(bin, "initdb"), ["-D", dataDir, "-U", USER, "--auth=trust", "-E", "UTF8", "--locale=C"], {
      stdio: "ignore",
    });
  }
  execFileSync(
    path.join(bin, "pg_ctl"),
    ["-D", dataDir, "-l", path.join(dataDir, "server.log"), "-w", "-o", `-p ${port} -k ${dataDir} -c listen_addresses=127.0.0.1`, "start"],
    { stdio: "ignore" },
  );
  return {
    kind: "system",
    port,
    url: (db) => `postgres://${USER}@127.0.0.1:${port}/${db}`,
    stop: async () => {
      execFileSync(path.join(bin, "pg_ctl"), ["-D", dataDir, "-m", "fast", "-w", "stop"], { stdio: "ignore" });
    },
  };
}

async function startEmbedded(dataDir: string, port: number): Promise<RunningPostgres> {
  // Optional dependency: imported by name at runtime so the project still
  // type-checks when it is not installed.
  const moduleName = "embedded-postgres";
  let EmbeddedPostgres;
  try {
    EmbeddedPostgres = (await import(moduleName)).default;
  } catch {
    throw new Error(
      "No PostgreSQL found. Install PostgreSQL (or set PG_BIN to its bin directory), " +
        "install the optional npm package embedded-postgres, or set DATABASE_URL to an existing server.",
    );
  }
  const fresh = !existsSync(path.join(dataDir, "PG_VERSION"));
  // Local-only cluster bound to 127.0.0.1 with trust auth, like the system path: no password to store.
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: USER, password: "unused", authMethod: "trust", port, persistent: true, onLog: () => {} });
  if (fresh) await pg.initialise();
  await pg.start();
  return {
    kind: "embedded",
    port,
    url: (db) => `postgres://${USER}@127.0.0.1:${port}/${db}`,
    stop: () => pg.stop(),
  };
}

export async function startPostgres(dataDir: string, port: number): Promise<RunningPostgres> {
  const bin = process.env.PG_EMBEDDED === "1" ? null : findPgBin();
  return bin ? startSystem(bin, dataDir, port) : startEmbedded(dataDir, port);
}

export async function ensureDatabase(adminUrl: string, name: string): Promise<void> {
  const pg = (await import("pg")).default;
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
  } finally {
    await client.end();
  }
}
