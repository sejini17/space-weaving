// 실제 PostgreSQL이 필요하다: DATABASE_URL=postgres://... npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApi } from "../src/api/server.ts";
import { loadGrammar } from "../src/core/validate.ts";
import { createPool, migrate, type Pool } from "../src/db/pool.ts";
import { loadExample } from "../src/pipeline/example.ts";
import { mockGenerator } from "../src/pipeline/generators/mock.ts";
import { claimJob, enqueueSeed } from "../src/pipeline/jobs.ts";
import { runOnce, type Deps } from "../src/pipeline/run.ts";

const url = process.env.DATABASE_URL;
const skip = url ? false : "DATABASE_URL 이 없어 건너뜀";
let pool: Pool;
const grammar = loadGrammar();
const deps = (generator = mockGenerator): Deps => ({ generator, grammar, example: loadExample() });

before(async () => {
  if (!url) return;
  pool = createPool(url);
  await migrate(pool);
  await pool.query("truncate scenario_instance, scenario_version, generation_job, scenario_seed restart identity cascade");
});
after(async () => {
  if (pool) await pool.end();
});

async function drain(d: Deps, max = 30) {
  const results: string[] = [];
  for (let i = 0; i < max; i++) {
    await pool.query("update generation_job set available_at = now() where status = 'RETRY_WAIT'"); // 백오프 건너뛰기
    const r = await runOnce(pool, d);
    if (!r) break;
    results.push(r.result);
  }
  return results;
}
const job = async (id: number) => (await pool.query("select * from generation_job where id = $1", [id])).rows[0];

test("시드 하나가 네 단계를 거쳐 검증을 통과하고 게시된다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "pipeline basic" }, grammar.grammar_version);
  assert.deepEqual(await drain(deps()), ["QUEUED", "QUEUED", "QUEUED", "PUBLISHED"]);
  const j = await job(jobId);
  assert.equal(j.status, "PUBLISHED");
  assert.equal(j.attempt_count, 4);
  const v = (await pool.query("select * from scenario_version where id = $1", [j.result_reference])).rows[0];
  assert.equal(v.status, "PUBLISHED");
  assert.equal(v.version, 1);
  assert.equal(v.job_id, String(jobId));
  assert.equal(v.validation_report.simulation.deadEnds.length, 0);
});

test("검증 실패는 오류 목록과 함께 routes 단계부터 다시 만들고 통과한다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "retry path", mock_fail_first: true }, grammar.grammar_version);
  const results = await drain(deps());
  assert.deepEqual(results, ["QUEUED", "QUEUED", "QUEUED", "QUEUED", "QUEUED", "PUBLISHED"]);
  const j = await job(jobId);
  assert.equal(j.status, "PUBLISHED");
  assert.equal(j.validation_attempts, 1);
});

test("검증을 계속 통과하지 못하면 3번째에 REJECTED", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "always bad" }, grammar.grammar_version);
  const bad = { stage: async (n: string, c: any) => ({ ...(await mockGenerator.stage(n as any, c)), ...(n === "routes" ? { routes: [] } : {}) }) };
  await drain(deps(bad as any), 40);
  const j = await job(jobId);
  assert.equal(j.status, "REJECTED");
  assert.equal(j.error_code, "VALIDATION_FAILED");
  assert.equal(j.validation_attempts, 3);
  assert.ok(j.validation_report.issues.length > 0);
});

test("생성기 오류는 RETRY_WAIT 후 3번째에 FAILED", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "generator down" }, grammar.grammar_version);
  const down = { stage: async () => { throw new Error("model overloaded"); } };
  assert.deepEqual(await drain(deps(down as any)), ["RETRY_WAIT", "RETRY_WAIT", "FAILED"]);
  const j = await job(jobId);
  assert.equal(j.status, "FAILED");
  assert.equal(j.error_code, "GENERATOR_ERROR");
  assert.match(j.error_message, /overloaded/);
});

test("워커 여러 개가 동시에 가져가도 같은 작업을 두 번 가져가지 않는다", { skip }, async () => {
  await pool.query("update generation_job set status = 'FAILED' where status in ('QUEUED', 'RETRY_WAIT')");
  const ids = await Promise.all([1, 2, 3].map((i) => enqueueSeed(pool, { theme: `concurrent ${i}` }, grammar.grammar_version)));
  const claimed = await Promise.all(Array.from({ length: 6 }, () => claimJob(pool)));
  const got = claimed.filter(Boolean).map((j) => j!.id);
  assert.equal(got.length, 3);
  assert.equal(new Set(got).size, 3);
  assert.deepEqual([...got].sort(), ids.map((i) => i.jobId).sort());
  await pool.query("update generation_job set status = 'FAILED' where status = 'GENERATING'");
});

test("API: 시드 등록 → 생성 → 시나리오 조회 → 세션 플레이 → 회의 확정", { skip }, async () => {
  const server = createApi(pool, grammar).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    assert.deepEqual((await call("GET", "/health")).body, { ok: true });
    assert.equal((await call("POST", "/seeds", {})).status, 400);

    const seeded = await call("POST", "/seeds", { theme: "api flow" });
    assert.equal(seeded.status, 202);
    await drain(deps());
    const j = await call("GET", `/jobs/${seeded.body.job_id}`);
    assert.equal(j.body.status, "PUBLISHED");

    const list = await call("GET", "/scenarios");
    assert.ok(list.body.some((s: any) => s.scenario_id === j.body.scenario_id));
    const sc = await call("GET", `/scenarios/${j.body.scenario_id}`);
    assert.equal(sc.body.scenario.npcs.length, 5);

    const sess = await call("POST", `/scenarios/${j.body.scenario_id}/sessions`, { players: ["p1", "p2"] });
    assert.equal(sess.status, 201);
    const id = sess.body.session_id;
    const gte = (npc: string) => sc.body.scenario.routes.flatMap((r: any) => r.requires).find((c: any) => c.kind === "trust" && c.npc === npc).gte;

    // 신뢰도가 모자라면 대체 결말
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "trust", player: "p1", npc: "nobody", delta: 5 })).status, 400);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "trust", player: "p1", npc: "vex", delta: gte("vex") })).status, 200);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "clue", player: "p1", clue: "heart_log" })).body.granted, true);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "clue", player: "p1", clue: "heart_log" })).body.granted, false);

    const meeting = await call("POST", `/sessions/${id}/events`, { type: "meeting", choices: { p1: "C", p2: "A" } });
    assert.equal(meeting.status, 200);
    assert.equal(meeting.body.route, "C");
    assert.match(meeting.body.epilogue, /벡스/);
    assert.equal(meeting.body.state.shared.crystal_owner, "vex");

    // 재조회해도 확정된 상태가 유지되고, 두 번째 회의는 거절된다
    assert.equal((await call("GET", `/sessions/${id}`)).body.state.route, "C");
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "meeting", choices: { p1: "A" } })).status, 409);
    assert.equal((await call("GET", "/sessions/not-a-uuid")).status, 400);
    assert.equal((await call("GET", "/nope")).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
