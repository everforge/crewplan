// `npm run db`: run a local PostgreSQL for development in ./.pgdata on port 5433
// (override with PGPORT). Prints the DATABASE_URL to use and keeps running until Ctrl+C.
import path from "node:path";
import { ensureDatabase, startPostgres } from "./pg.js";

const port = Number(process.env.PGPORT ?? 5433);
const dataDir = path.resolve(process.env.PGDATA_DIR ?? ".pgdata");
const pg = await startPostgres(dataDir, port);
await ensureDatabase(pg.url("postgres"), "crewplan");
console.log(`PostgreSQL (${pg.kind}) running, data in ${dataDir}`);
console.log(`DATABASE_URL=${pg.url("crewplan")}`);
console.log("Press Ctrl+C to stop.");

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
