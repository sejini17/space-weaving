import { simulate } from "../core/simulate.ts";
import type { Grammar, Scenario } from "../core/types.ts";
import { validateScenario, type Issue } from "../core/validate.ts";
import type { Pool } from "../db/pool.ts";
import type { Example, Generator } from "./generators/types.ts";
import { advanceStage, claimJob, failValidation, getSeed, markValidating, publish, reapStale, scheduleRetry, STAGES, type Job } from "./jobs.ts";

export interface Deps {
  generator: Generator;
  grammar: Grammar;
  example: Example;
  log?: (msg: string) => void;
}

const DRAFT_KEYS = ["scenario_id", "premise", "locations", "npcs", "conflict", "clues", "routes"];

function assemble(draft: Record<string, any>, grammarVersion: string): Scenario {
  const out: Record<string, any> = { grammar_version: grammarVersion };
  for (const k of DRAFT_KEYS) out[k] = draft[k];
  return out as Scenario;
}

/** 검증 1겹(정적)과 2겹(시뮬레이션) 결과를 생성기에 되먹일 오류 목록으로 합친다. */
function collectIssues(scenario: Scenario, texts: Record<string, string>, deps: Deps, jobId: number) {
  const v = validateScenario(scenario, deps.grammar, { texts });
  const issues: Issue[] = [...v.issues];
  const sim = v.ok ? simulate(scenario, deps.grammar, { runs: 500, seed: jobId }) : null;
  if (sim) {
    for (const r of sim.deadEnds) issues.push({ code: "dead_end", path: "/routes", message: `루트 ${r}는 어떤 플레이로도 열리지 않는다` });
    if (sim.dominant) issues.push({ code: "dominant_route", path: "/routes", message: `루트 ${sim.dominant}가 결과의 90% 이상을 차지한다` });
  }
  return { issues, sim, report: { issues, simulation: sim && { runs: sim.runs, shares: sim.shares, deadEnds: sim.deadEnds, dominant: sim.dominant } } };
}

/** 작업 하나를 한 단계 진행한다. 마지막 단계(texts)가 끝나면 검증하고 통과하면 게시한다. */
export async function processJob(pool: Pool, job: Job, deps: Deps): Promise<string> {
  const log = deps.log ?? (() => {});
  const seed = await getSeed(pool, job.seed_id);
  const { errors, ...draft } = job.draft as Record<string, any>;

  let out: Record<string, any>;
  try {
    out = await deps.generator.stage(job.stage, { seed, draft, grammar: deps.grammar, example: deps.example, errors });
    if (!out || typeof out !== "object" || Array.isArray(out)) throw new Error("단계 결과가 객체가 아니다");
  } catch (e) {
    const state = await scheduleRetry(pool, job, "GENERATOR_ERROR", String((e as Error).message ?? e));
    log(`job ${job.id} ${job.stage}: ${state} (${(e as Error).message})`);
    return state;
  }

  const merged = { ...draft, ...out };
  const idx = STAGES.indexOf(job.stage);
  if (idx < STAGES.length - 1) {
    await advanceStage(pool, job, STAGES[idx + 1], merged);
    log(`job ${job.id} ${job.stage} → ${STAGES[idx + 1]}`);
    return "QUEUED";
  }

  if (!(await markValidating(pool, job, merged))) return "SKIPPED";
  const scenario = assemble(merged, deps.grammar.grammar_version);
  const { issues, report } = collectIssues(scenario, merged.texts ?? {}, deps, job.id);
  if (issues.length === 0) {
    const pub = await publish(pool, job, scenario, merged.texts, report);
    log(`job ${job.id} published ${scenario.scenario_id} v${pub?.version}`);
    return "PUBLISHED";
  }
  const next = await failValidation(pool, job, { ...merged, errors: issues }, report);
  log(`job ${job.id} validation failed (${issues.length} issues) → ${next}`);
  return next;
}

/** 대기 중인 작업 하나를 가져와 처리한다. 할 일이 없으면 null. */
export async function runOnce(pool: Pool, deps: Deps): Promise<{ jobId: number; result: string } | null> {
  const job = await claimJob(pool);
  if (!job) return null;
  return { jobId: job.id, result: await processJob(pool, job, deps) };
}

export { reapStale };
