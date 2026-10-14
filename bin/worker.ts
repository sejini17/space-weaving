import { createPool, migrate } from "../src/db/pool.ts";
import { pickGenerator, workerLoop } from "../src/pipeline/worker.ts";

const pool = createPool();
await migrate(pool);
const stop = new AbortController();
process.on("SIGTERM", () => stop.abort());
process.on("SIGINT", () => stop.abort());
console.log(`[worker] started, generator=${process.env.GENERATOR ?? "mock"}`);
await workerLoop(pool, pickGenerator(), stop.signal);
await pool.end();
