import { createApi } from "../src/api/server.ts";
import { createPool, migrate } from "../src/db/pool.ts";

const pool = createPool();
await migrate(pool);
const port = Number(process.env.PORT ?? 8080);
const server = createApi(pool, undefined, { reviewToken: process.env.REVIEW_TOKEN || undefined }).listen(port, () => console.log(`[api] listening on :${port}`));
process.on("SIGTERM", () => server.close(() => pool.end()));
