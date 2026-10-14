import { createApi } from "../src/api/server.ts";
import { createPool, migrate } from "../src/db/pool.ts";
import { importBundled } from "../src/pipeline/bundled.ts";

const pool = createPool();
await migrate(pool);
for (const id of await importBundled(pool, console.log)) console.log(`[api] 내장 시나리오 등록: ${id}`);
const port = Number(process.env.PORT ?? 8080);
const server = createApi(pool, undefined, { reviewToken: process.env.REVIEW_TOKEN || undefined }).listen(port, () => console.log(`[api] listening on :${port}`));
process.on("SIGTERM", () => server.close(() => pool.end()));
