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
const u = await pool.query(
  `select count(*)::int calls, count(*) filter (where not ok)::int failed, coalesce(sum(input_tokens), 0)::bigint tin, coalesce(sum(output_tokens), 0)::bigint tout,
          coalesce(avg(ms), 0)::int avg_ms, coalesce(max(ms), 0)::int max_ms
   from generation_usage where job_id = any($1)`,
  [ids],
);
const x = u.rows[0];
const priceIn = Number(process.env.WEAVING_PRICE_IN ?? NaN), priceOut = Number(process.env.WEAVING_PRICE_OUT ?? NaN);
const cost = Number.isFinite(priceIn) && Number.isFinite(priceOut) ? ((Number(x.tin) * priceIn + Number(x.tout) * priceOut) / 1e6).toFixed(4) : null;
console.log(`  모델 호출: ${x.calls}회 (실패 ${x.failed}), 토큰 입력 ${x.tin} / 출력 ${x.tout}, 지연 평균 ${x.avg_ms}ms / 최대 ${x.max_ms}ms${cost ? `, 비용 약 $${cost}` : " (WEAVING_PRICE_IN/OUT=백만 토큰당 달러 를 주면 비용도 계산)"}`);
const h = await pool.query(
  `select count(*) filter (where human_decision is not null)::int decided,
          count(*) filter (where human_decision is not null and coalesce((review->>'passed')::boolean, false) = (human_decision = 'approve'))::int agree
   from scenario_version where job_id = any($1)`,
  [ids],
);
const { decided, agree } = h.rows[0];
console.log(`  사람 검토: ${decided}건 결정, AI 심사와 일치 ${agree}건${decided ? ` (${Math.round((agree / decided) * 100)}%)` : " — /review 화면에서 점수를 매기면 일치율이 나온다"}`);
await pool.end();
