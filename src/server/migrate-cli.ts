import { createPool, migrate } from "./db.js";
import { loadConfig } from "./config.js";

const db = createPool(loadConfig().databaseUrl);
const applied = await migrate(db);
console.log(applied.length ? `applied: ${applied.join(", ")}` : "schema is up to date");
await db.end();
