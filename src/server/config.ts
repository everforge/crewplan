import { existsSync, readFileSync } from "node:fs";

export interface Config {
  databaseUrl: string;
  port: number;
  host: string;
}

/** Read .env (KEY=VALUE lines) if present; real environment variables win. */
function loadDotEnv(file = ".env"): Record<string, string> {
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}

export function loadConfig(): Config {
  const env = { ...loadDotEnv(), ...process.env };
  return {
    databaseUrl: env.DATABASE_URL ?? "postgres://crewplan@127.0.0.1:5433/crewplan",
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "127.0.0.1",
  };
}
