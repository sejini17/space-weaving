import { createPool, migrate } from "../src/db/pool.ts";

const pool = createPool();
console.log("applied:", await migrate(pool));
await pool.end();
