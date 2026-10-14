import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";

export type Pool = pg.Pool;

export function createPool(url = process.env.DATABASE_URL): Pool {
  if (!url) throw new Error("DATABASE_URL is required");
  return new pg.Pool({ connectionString: url, max: 5 });
}

const dir = new URL("../../db/migrations/", import.meta.url);
const LOCK = 727001;

/** 마이그레이션을 이름순으로 한 번씩 적용한다. API와 워커가 동시에 떠도 advisory lock으로 순서를 맞춘다. */
export async function migrate(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK]);
    await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await client.query("begin");
      try {
        await client.query(readFileSync(new URL(name, dir), "utf8"));
        await client.query("insert into schema_migrations (name) values ($1)", [name]);
        await client.query("commit");
        applied.push(name);
      } catch (e) {
        await client.query("rollback");
        throw e;
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock($1)", [LOCK]);
    client.release();
  }
  return applied;
}
