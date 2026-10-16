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
import { importBundled } from "../src/pipeline/bundled.ts";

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
    // 단서는 그 장소에 있어야 얻는다
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "clue", player: "p1", clue: "heart_log" })).status, 400);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "move", player: "p1", location: "nowhere" })).status, 400);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "move", player: "p1", location: "heart_room" })).status, 200);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "clue", player: "p1", clue: "heart_log" })).body.granted, true);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "clue", player: "p1", clue: "heart_log" })).body.granted, false);

    // 투표 없이 회의를 열 수 없고, 대체 결말에는 투표할 수 없다
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "meeting" })).status, 400);
    assert.equal((await call("POST", `/sessions/${id}/events`, { type: "vote", player: "p1", route: "A_bad" })).status, 400);
    await call("POST", `/sessions/${id}/events`, { type: "vote", player: "p1", route: "C" });
    const v2 = await call("POST", `/sessions/${id}/events`, { type: "vote", player: "p2", route: "A" });
    assert.deepEqual(v2.body.votes, { p1: "C", p2: "A" });
    const meeting = await call("POST", `/sessions/${id}/events`, { type: "meeting" });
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

test("본문 단계가 계속 실패하면 기본 문구로 채워 사람 검토로 보낸다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "texts down" }, grammar.grammar_version);
  const flaky = { name: "flaky", stage: async (n: string, c: any) => { if (n === "texts") throw new Error("chat/completions 503: busy"); return mockGenerator.stage(n as any, c); } };
  const results = await drain(deps(flaky as any), 60);
  assert.equal(results.at(-1), "READY");
  const j = await job(jobId);
  assert.equal(j.status, "READY");
  const v = await versionOf(jobId);
  assert.equal(v.review.fallback_texts, true);
  assert.ok(Object.keys(v.texts).length > 0);
});

test("모델 호출의 토큰과 지연이 기록된다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "usage log" }, grammar.grammar_version);
  const counted = { name: "counted", stage: async (n: string, c: any) => { c.onUsage?.({ model: "m", input_tokens: 10, output_tokens: 5, ms: 7, ok: true }); return mockGenerator.stage(n as any, c); } };
  await drain(deps(counted as any));
  const r = await pool.query("select count(*)::int c, sum(input_tokens)::int i, array_agg(distinct stage) st from generation_usage where job_id = $1", [jobId]);
  assert.ok(r.rows[0].c >= 4);
  assert.equal(r.rows[0].i, r.rows[0].c * 10);
  assert.ok(r.rows[0].st.includes("texts"));
});

test("API: 행동마다 하루가 가고 시계가 0이 되면 회의가 자동으로 열린다", { skip }, async () => {
  await withApi(undefined, async (call) => {
    const seeded = await call("POST", "/seeds", { theme: "time out" });
    await drain(deps());
    const sid = (await call("GET", `/jobs/${seeded.body.job_id}`)).body.scenario_id;
    const sc = (await call("GET", `/scenarios/${sid}`)).body.scenario;
    const clock = sc.conflict.clock;
    const id = (await call("POST", `/scenarios/${sid}/sessions`, { players: ["p1"] })).body.session_id;
    const ev = (b: unknown) => call("POST", `/sessions/${id}/events`, b);
    const first = await ev({ type: "move", player: "p1", location: "heart_room" });
    assert.equal(first.body.state.shared[clock.var], clock.start - 1);
    assert.equal((await ev({ type: "vote", player: "p1", route: "A" })).body.state.shared[clock.var], clock.start - 1); // 투표는 날을 쓰지 않는다
    let last: any = first;
    for (let i = 1; i < clock.start; i++) last = await ev({ type: "move", player: "p1", location: i % 2 ? "heart_room" : "lighthouse_village" });
    assert.equal(last.status, 200);
    assert.equal(last.body.state.shared[clock.var], 0);
    assert.ok(last.body.timeout.route); // 신뢰도가 모자라므로 대체 결말
    assert.equal(last.body.state.route, last.body.timeout.route);
    assert.equal((await ev({ type: "move", player: "p1", location: "heart_room" })).status, 409);
  });
});

test("API: 접근(approach)은 날을 쓰고 도와주기는 이틀이 든다", { skip }, async () => {
  await withApi(undefined, async (call) => {
    const seeded = await call("POST", "/seeds", { theme: "approach" });
    await drain(deps());
    const sid = (await call("GET", `/jobs/${seeded.body.job_id}`)).body.scenario_id;
    const sc = (await call("GET", `/scenarios/${sid}`)).body.scenario;
    const clock = sc.conflict.clock;
    const id = (await call("POST", `/scenarios/${sid}/sessions`, { players: ["p1"] })).body.session_id;
    const ev = (b: unknown) => call("POST", `/sessions/${id}/events`, b);
    const a = await ev({ type: "approach", player: "p1", npc: "doyun", kind: "goal" });
    assert.equal(a.status, 200);
    assert.equal(a.body.delta, 8);
    assert.equal(a.body.state.shared[clock.var], clock.start - 1);
    const h = await ev({ type: "approach", player: "p1", npc: "doyun", kind: "help" });
    assert.equal(h.body.state.shared[clock.var], clock.start - 3);
    assert.equal((await ev({ type: "approach", player: "p1", npc: "doyun", kind: "help" })).status, 400); // 이미 함
    assert.equal((await ev({ type: "approach", player: "p1", npc: "maru", kind: "goal" })).status, 400); // 다른 장소
    assert.equal((await ev({ type: "approach", player: "p1", npc: "doyun", kind: "dance" })).status, 400);
  });
});

test("API: 마을 경영 배분은 하루를 쓰고, 숲이 무너지면 대체 결말로 끝난다", { skip }, async () => {
  await withApi(undefined, async (call) => {
    const seeded = await call("POST", "/seeds", { theme: "sim" });
    await drain(deps());
    const sid = (await call("GET", `/jobs/${seeded.body.job_id}`)).body.scenario_id;
    const sc = (await call("GET", `/scenarios/${sid}`)).body.scenario;
    const clock = sc.conflict.clock;
    const id = (await call("POST", `/scenarios/${sid}/sessions`, { players: ["p1"] })).body.session_id;
    const ev = (b: unknown) => call("POST", `/sessions/${id}/events`, b);
    assert.equal((await ev({ type: "allocate", player: "p1", plan: { mine: 9 } })).status, 400);
    const a = await ev({ type: "allocate", player: "p1", plan: { guard: 3 } });
    assert.equal(a.status, 200);
    assert.equal(a.body.state.shared[clock.var], clock.start - 1);
    let last: any = a;
    for (let i = 0; i < 40 && !last.body.collapse && last.status === 200 && !last.body.state.route; i++) last = await ev({ type: "allocate", player: "p1", plan: { mine: 3 } });
    assert.ok(last.body.collapse, "계속 채굴하면 숲이 무너져야 한다");
    assert.equal(last.body.state.route, last.body.collapse.route);
    assert.equal(last.body.state.route, sc.routes.find((r: any) => r.fallback).id); // 붕괴는 대체 결말
    assert.equal((await ev({ type: "allocate", player: "p1", plan: {} })).status, 409);
  });
});

test("API: 두 플레이어의 NPC 대화 잠금과 재접속 후 상태 유지", { skip }, async () => {
  await withApi(undefined, async (call) => {
    const seeded = await call("POST", "/seeds", { theme: "talk lock" });
    await drain(deps());
    const sid = (await call("GET", `/jobs/${seeded.body.job_id}`)).body.scenario_id;
    const id = (await call("POST", `/scenarios/${sid}/sessions`, { players: ["p1", "p2"] })).body.session_id;
    const ev = (b: unknown) => call("POST", `/sessions/${id}/events`, b);

    const a = await ev({ type: "talk", player: "p1", npc: "doyun" });
    assert.equal(a.status, 200);
    assert.match(a.body.intro, /환영/);
    assert.equal(a.body.secret, null);
    // 동시에 같은 NPC에 대화를 걸면 하나만 성공한다
    assert.equal((await ev({ type: "talk", player: "p2", npc: "maru" })).status, 400); // 다른 장소의 NPC
    await ev({ type: "move", player: "p2", location: "heart_room" });
    const [b, c] = await Promise.all([ev({ type: "talk", player: "p2", npc: "doyun" }), ev({ type: "talk", player: "p2", npc: "maru" })]);
    assert.equal(b.status, 400); // p2는 이제 심장실에 있어 촌장과 대화할 수 없다
    assert.equal(c.status, 200);
    await ev({ type: "move", player: "p2", location: "lighthouse_village" });
    assert.equal((await ev({ type: "talk", player: "p2", npc: "doyun" })).status, 409); // 같은 NPC는 p1이 잡고 있다
    // 재접속(재조회)해도 잠금이 서버에 남아 있다
    assert.equal((await call("GET", `/sessions/${id}`)).body.state.locks.doyun.player, "p1");
    assert.equal((await ev({ type: "talk_end", player: "p1", npc: "doyun" })).body.released, true);
    assert.equal((await ev({ type: "talk", player: "p2", npc: "doyun" })).status, 200);
  });
});

// ---------- 품질 심사와 사람 검토 ----------
const reviewDeps = (review: Deps["review"], generator = mockGenerator): Deps => ({ ...deps(generator), review });
const versionOf = async (jobId: number) =>
  (await pool.query("select v.* from scenario_version v join generation_job j on j.result_reference = v.id where j.id = $1", [jobId])).rows[0];

async function withApi(token: string | undefined, fn: (call: (m: string, p: string, b?: unknown, auth?: string | null) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const server = createApi(pool, grammar, { reviewToken: token }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown, auth: string | null = token ? `Bearer ${token}` : null) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
  };
  try {
    await fn(call);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("심사 기준 미달이면 READY로 멈추고 점수가 저장된다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "strict review" }, grammar.grammar_version);
  const results = await drain(reviewDeps({ mode: "auto", minScore: 0.99 }));
  assert.equal(results.at(-1), "READY");
  const j = await job(jobId);
  assert.equal(j.status, "READY");
  const v = await versionOf(jobId);
  assert.equal(v.status, "READY");
  assert.equal(v.published_at, null);
  assert.equal(v.review.passed, false);
  assert.equal(v.review.reviewer, "mock");
  assert.ok(v.review.overall > 0 && v.review.overall < 0.99);
  assert.ok(v.review.notes.some((n: string) => n.includes("비슷")), "기존 시나리오와 비슷하다는 메모");
});

test("REVIEW_MODE=human이면 점수가 높아도 모두 사람 검토로 간다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "human mode" }, grammar.grammar_version);
  assert.equal((await drain(reviewDeps({ mode: "human", minScore: 0.1 }))).at(-1), "READY");
  assert.equal((await versionOf(jobId)).review.passed, true);
});

test("심사기가 실패해도 게시되지 않고 오류와 함께 사람 검토로 간다", { skip }, async () => {
  const { jobId } = await enqueueSeed(pool, { theme: "reviewer down" }, grammar.grammar_version);
  const flaky = { name: "flaky", stage: async (n: string, c: any) => { if (n === "review") throw new Error("review model down"); return mockGenerator.stage(n as any, c); } };
  assert.equal((await drain(reviewDeps({ mode: "auto", minScore: 0.7 }, flaky as any))).at(-1), "READY");
  const v = await versionOf(jobId);
  assert.match(v.review.error, /review model down/);
  assert.equal(v.review.passed, false);
});

test("검토 API: 목록 → 상세 → 게시/반려 → 일치율, 토큰 없이는 접근 불가", { skip }, async () => {
  await pool.query("update scenario_version set status = 'REJECTED' where status = 'READY'"); // 앞 테스트의 대기분 정리
  const a = await enqueueSeed(pool, { theme: "review api a" }, grammar.grammar_version);
  const b = await enqueueSeed(pool, { theme: "review api b" }, grammar.grammar_version);
  await drain(reviewDeps({ mode: "human", minScore: 0.7 }));
  const va = await versionOf(a.jobId);
  const vb = await versionOf(b.jobId);

  await withApi("secret", async (call) => {
    assert.equal((await call("GET", "/reviews", undefined, null)).status, 401);
    assert.equal((await call("GET", "/reviews", undefined, "Bearer wrong")).status, 401);
    assert.match((await call("GET", "/review", undefined, null)).body, /<title>시나리오 검토<\/title>/);

    const list = await call("GET", "/reviews");
    assert.deepEqual(list.body.map((x: any) => x.id).sort(), [Number(va.id), Number(vb.id)].sort());
    const detail = await call("GET", `/reviews/${va.id}`);
    assert.equal(detail.body.scenario.npcs.length, 5);
    assert.equal(detail.body.review.passed, true);

    assert.equal((await call("POST", `/reviews/${va.id}/decision`, { decision: "maybe" })).status, 400);
    const ok = await call("POST", `/reviews/${va.id}/decision`, { decision: "approve", reviewer: "세진", note: "좋다" });
    assert.deepEqual(ok.body, { status: "PUBLISHED" });
    assert.equal((await call("POST", `/reviews/${va.id}/decision`, { decision: "reject" })).status, 409);
    assert.equal((await call("POST", `/reviews/99999/decision`, { decision: "approve" })).status, 404);
    assert.deepEqual((await call("POST", `/reviews/${vb.id}/decision`, { decision: "reject", note: "별로" })).body, { status: "REJECTED" });

    assert.equal((await job(a.jobId)).status, "PUBLISHED");
    const jb = await job(b.jobId);
    assert.equal(jb.status, "REJECTED");
    assert.equal(jb.error_code, "HUMAN_REJECTED");
    const pubList = await call("GET", "/scenarios", undefined, null);
    assert.ok(pubList.body.some((s: any) => s.scenario_id === va.scenario_id));

    // 심사 통과(true)였는데 사람이 하나는 승인, 하나는 반려 → 일치 1/2 이상
    const stats = await call("GET", "/reviews/stats");
    assert.equal(stats.body.decided >= 2, true);
    assert.equal(typeof stats.body.agreement_rate, "number");
    const row = (await pool.query("select human_decision, human_note, reviewer, decided_at from scenario_version where id = $1", [va.id])).rows[0];
    assert.deepEqual([row.human_decision, row.human_note, row.reviewer], ["approve", "좋다", "세진"]);
    assert.ok(row.decided_at);
  });

  await withApi(undefined, async (call) => {
    assert.equal((await call("GET", "/reviews")).status, 200); // 토큰을 설정하지 않으면 열려 있다(개발용)
  });
});

test("은하 지도: 행성마다 방식이 정해지고 시드로 같은 행성의 다른 이야기를 고른다", { skip }, async () => {
  await pool.query("truncate scenario_instance, scenario_version, generation_job, scenario_seed restart identity cascade");
  await importBundled(pool);
  const server = createApi(pool, grammar).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const planets = (await (await fetch(`${base}/planets`)).json()) as any[];
    assert.ok(planets.length >= 6);
    assert.ok(planets.some((p) => p.mode === "rpg") && planets.some((p) => p.mode === "arena") && planets.some((p) => p.mode === "expedition") && planets.some((p) => p.mode === "tps") && planets.some((p) => p.mode === "colony"));
    for (const p of planets) {
      assert.equal(p.available, true, `${p.id} 사용 불가`);
      assert.ok(p.variants >= 3, `${p.id} 변형이 3개 미만`);
      assert.equal(new Set(p.scenario_ids).size, p.scenario_ids.length);
    }
    // 변형들은 실제로 다른 이야기다
    const rpg = planets.find((p) => p.mode === "rpg");
    const premises = new Set<string>();
    for (const id of rpg.scenario_ids) premises.add(((await (await fetch(`${base}/scenarios/${id}`)).json()) as any).scenario.premise);
    assert.equal(premises.size, rpg.scenario_ids.length);
    for (const path of ["/", "/play", "/strategy"]) assert.equal((await fetch(base + path)).status, 200);
    const fx = await fetch(`${base}/fx.js`);
    assert.equal(fx.status, 200);
    assert.match(await fx.text(), /window\.FX/);
    const moved = await fetch(`${base}/?session=abc&p=p1`, { redirect: "manual" });
    assert.equal(moved.status, 302);
    assert.match(await (await fetch(`${base}/theme.js`)).text(), /window\.Theme/);
    // 입장할 때마다 새 시드로 이야기가 짜인다. 짜인 이야기는 목록을 어지럽히지 않고 바로 플레이할 수 있다.
    const enter = async (id: string) => fetch(`${base}/planets/${id}/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const e1 = (await (await enter(rpg.id)).json()) as any, e2 = (await (await enter(rpg.id)).json()) as any;
    assert.notEqual(e1.seed, e2.seed);
    assert.notEqual(e1.scenario_id, e2.scenario_id);
    assert.match(e1.scenario_id, /-c\d+$/);
    const after = ((await (await fetch(`${base}/planets`)).json()) as any[]).find((p) => p.id === rpg.id);
    assert.deepEqual(after.scenario_ids, rpg.scenario_ids);
    assert.ok(!((await (await fetch(`${base}/scenarios`)).json()) as any[]).some((x) => /-c\d+$/.test(x.scenario_id)));
    const sess = await fetch(`${base}/scenarios/${e1.scenario_id}/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ players: ["p1"] }) });
    assert.equal(sess.status, 201);
    assert.equal((await enter("ember")).status, 404);
    // TPS 행성: 3D 클라이언트와 three.js는 서버가 내려주고, 시드가 변형(지형)을 고른다
    const tps = await fetch(`${base}/strategy/tps`);
    assert.equal(tps.status, 200);
    assert.match(await tps.text(), /\/strategy\/three\.js/);
    assert.match(await (await fetch(`${base}/strategy/three.js`)).text(), /WebGLRenderer/);
    const g = await fetch(`${base}/strategy/games`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scenario_id: "rust-tps", seed: 7 }) });
    assert.equal(g.status, 201);
    const gj = (await g.json()) as any;
    assert.equal(gj.scenario.variants[gj.state.variant].label, gj.variant.label);
  } finally {
    server.close();
  }
});

test("행성 생성기: 시드로 경영·RPG 행성을 만들어 은하 지도에 올린다", { skip }, async () => {
  await pool.query("truncate scenario_instance, scenario_version, generation_job, scenario_seed, generated_planet restart identity cascade");
  await importBundled(pool);
  const server = createApi(pool, grammar).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => { const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  try {
    const before = ((await (await fetch(`${base}/planets`)).json()) as any[]).length;
    // 같은 시드는 같은 행성이다(기존 목록이 같으면)
    const c = await post("/planets/generate", { seed: 11, mode: "colony" });
    assert.equal(c.status, 202);
    assert.equal(c.body.status, "PUBLISHED");
    let list = (await (await fetch(`${base}/planets`)).json()) as any[];
    assert.equal(list.length, before + 1);
    const gc = list.find((p) => p.id === c.body.planet_id);
    assert.equal(gc.generated, true);
    assert.equal(gc.mode, "colony");
    assert.equal(gc.available, true);
    // 만들어진 경영 행성은 실제로 플레이할 수 있다
    const g = await post("/strategy/games", { scenario_id: gc.scenario_id, seed: 5 });
    assert.equal(g.status, 201);
    assert.equal(g.body.scenario.title.includes(gc.name), true);

    // RPG 행성은 시나리오 생성 작업이 끝나야 나타난다
    const r = await post("/planets/generate", { seed: 22, mode: "rpg" });
    assert.equal(r.status, 202);
    assert.equal(r.body.status, "PENDING");
    list = (await (await fetch(`${base}/planets`)).json()) as any[];
    assert.equal(list.some((p) => p.id === r.body.planet_id), false);
    await drain(deps());
    list = (await (await fetch(`${base}/planets`)).json()) as any[];
    const gr = list.find((p) => p.id === r.body.planet_id);
    assert.ok(gr, "작업이 끝난 뒤 RPG 행성이 보여야 한다");
    assert.equal(gr.mode, "rpg");
    assert.equal(gr.scenario_ids.length >= 1, true);
    // 만들어진 시나리오로 세션을 열 수 있다
    assert.equal((await post(`/scenarios/${gr.scenario_ids[0]}/sessions`, { players: ["p1"] })).status, 201);

    // 서버를 다시 띄워도 경영 행성은 남아 있다
    const server2 = createApi(pool, grammar).listen(0);
    try {
      const base2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}`;
      const again = (await (await fetch(`${base2}/planets`)).json()) as any[];
      assert.equal(again.find((p) => p.id === c.body.planet_id)?.available, true);
    } finally { server2.close(); }

    assert.equal((await post("/planets/generate", { mode: "arena" })).status, 400);
  } finally {
    server.close();
  }
});
