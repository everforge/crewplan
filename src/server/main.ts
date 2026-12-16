import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool, migrate } from "./db.js";

const config = loadConfig();
const db = createPool(config.databaseUrl);
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/web");
const app = await buildApp({ db, webDir, logger: process.env.LOG_REQUESTS === "1" });
await app.listen({ port: config.port, host: config.host });
console.log(`crewplan listening on http://${config.host}:${config.port}/`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
}
