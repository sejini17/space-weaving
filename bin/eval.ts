// 배치 평가: 시드 N개를 넣고 끝날 때까지 돌려 통과율·재시도·소요 시간·심사 점수를 출력한다.
// 사용: DATABASE_URL=... GENERATOR=openai WEAVING_MODEL=... node bin/eval.ts [개수=10]
import { loadGrammar } from "../src/core/validate.ts";
import { createPool, migrate } from "../src/db/pool.ts";
import { enqueueSeed } from "../src/pipeline/jobs.ts";
import { reapStale, reviewConfigFromEnv, runOnce } from "../src/pipeline/run.ts";
import { loadExample } from "../src/pipeline/example.ts";
import { pickGenerator } from "../src/pipeline/worker.ts";

const THEMES = ["얼어붙은 해양 위성", "버려진 궤도 정거장", "사막 행성의 물 분쟁", "거대 나무 숲의 신호", "폐광의 결정", "떠도는 상선 도시", "화산섬의 의식", "쌍둥이 달의 조약", "안개 행성의 등대", "고대 AI 사원"];
const n = Number(process.argv[2] ?? 10);
const grammar = loadGrammar();
const generator = pickGenerator();
const pool = createPool();
await migrate(pool);

const ids: number[] = [];
for (let i = 0; i < n; i++) ids.push((await enqueueSeed(pool, { theme: THEMES[i % THEMES.length] }, grammar.grammar_version, "ai")).jobId);
console.log(`[eval] generator=${generator.name ?? "?"} seeds=${n}`);

const deps = { generator, grammar, example: loadExample(), review: reviewConfigFromEnv(), log: () => {} };
const t0 = Date.now();
for (;;) {
  const r = await runOnce(pool, deps);
  if (r) { console.log(`[eval] job ${r.jobId}: ${r.result} (${Math.round((Date.now() - t0) / 1000)}s)`); continue; }
  const left = await pool.query("select count(*)::int c from generation_job where id = any($1) and status in ('QUEUED','RETRY_WAIT','GENERATING','VALIDATING')", [ids]);
  if (left.rows[0].c === 0) break;
  await reapStale(pool);
  await new Promise((res) => setTimeout(res, 1000));
}

const jobs = await pool.query("select status, count(*)::int c from generation_job where id = any($1) group by status order by status", [ids]);
const vers = await pool.query("select status, review->>'overall' o from scenario_version where job_id = any($1)", [ids]);
const scores = vers.rows.map((v) => Number(v.o)).filter((x) => !Number.isNaN(x));
const mean = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
console.log("\n[eval] 결과");
for (const j of jobs.rows) console.log(`  ${j.status}: ${j.c}`);
console.log(`  총 소요: ${Math.round((Date.now() - t0) / 1000)}초, 심사 평균: ${mean === null ? "n/a" : mean.toFixed(2)} (${scores.length}건)`);
await pool.end();
