import { simulate } from "../core/simulate.ts";
import type { Grammar, Scenario } from "../core/types.ts";
import { normalizeReview, type Review } from "../core/review.ts";
import { validateScenario, type Issue } from "../core/validate.ts";
import type { Pool } from "../db/pool.ts";
import type { Example, Generator } from "./generators/types.ts";
import { fallbackTexts } from "./fallback.ts";
import { advanceStage, claimJob, failValidation, getSeed, markValidating, publish, reapStale, recordUsage, recentPublished, retryLimit, scheduleRetry, STAGES, type Job } from "./jobs.ts";
import type { Usage } from "./generators/types.ts";

export interface Deps {
  generator: Generator;
  grammar: Grammar;
  example: Example;
  log?: (msg: string) => void;
  /** auto: 점수가 기준 이상이면 바로 게시, human: 모두 사람 검토를 거친다. 기준 미달은 항상 사람 검토. */
  review?: { mode: "auto" | "human"; minScore: number };
}

export const DEFAULT_REVIEW = { mode: "auto", minScore: 0.7 } as const;

export function reviewConfigFromEnv(env = process.env): NonNullable<Deps["review"]> {
  const minScore = env.REVIEW_MIN_SCORE ? Number(env.REVIEW_MIN_SCORE) : DEFAULT_REVIEW.minScore;
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) throw new Error("REVIEW_MIN_SCORE는 0~1 숫자여야 한다");
  if (env.REVIEW_MODE && env.REVIEW_MODE !== "auto" && env.REVIEW_MODE !== "human") throw new Error("REVIEW_MODE는 auto 또는 human");
  return { mode: (env.REVIEW_MODE as "auto" | "human") || DEFAULT_REVIEW.mode, minScore };
}

/** 품질 심사(검증 3겹). 심사기 오류는 게시를 막지 않고 사람 검토로 보낸다. */
async function reviewScenario(pool: Pool, jobId: number, scenario: Scenario, texts: Record<string, string>, deps: Deps, forceHuman = false) {
  const cfg = deps.review ?? DEFAULT_REVIEW;
  const usage: Usage[] = [];
  let review: Review | null = null;
  let error: string | null = null;
  try {
    const out = await deps.generator.stage("review", {
      seed: {},
      draft: { ...scenario, texts },
      grammar: deps.grammar,
      example: deps.example,
      existing: await recentPublished(pool),
      onUsage: (u) => usage.push(u),
    });
    review = normalizeReview(out, deps.generator.name ?? "generator");
  } catch (e) {
    error = String((e as Error).message ?? e);
  }
  for (const u of usage) await recordUsage(pool, jobId, "review", u);
  const passed = review !== null && review.overall >= cfg.minScore;
  const base = review ? { ...review, min_score: cfg.minScore, passed } : { error, passed: false, min_score: cfg.minScore };
  const stored = forceHuman ? { ...base, fallback_texts: true } : base;
  return { stored, status: cfg.mode === "auto" && passed && !forceHuman ? ("PUBLISHED" as const) : ("READY" as const) };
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
  let usedFallback = false;
  const usage: Usage[] = [];
  try {
    out = await deps.generator.stage(job.stage, { seed, draft, grammar: deps.grammar, example: deps.example, errors, onUsage: (u) => usage.push(u) });
    if (!out || typeof out !== "object" || Array.isArray(out)) throw new Error("단계 결과가 객체가 아니다");
  } catch (e) {
    const message = String((e as Error).message ?? e);
    // 본문 단계가 한도까지 실패하면 구조는 이미 확정된 상태이므로 기본 문구로 채워 사람 검토로 보낸다.
    if (job.stage === "texts" && job.stage_attempts + 1 >= retryLimit(message)) {
      out = { texts: fallbackTexts(draft as any) };
      usedFallback = true;
      log(`job ${job.id} texts: 생성 실패 한도 초과, 기본 문구로 대체 (${message.slice(0, 80)})`);
    } else {
      for (const u of usage) await recordUsage(pool, job.id, job.stage, u);
      const state = await scheduleRetry(pool, job, "GENERATOR_ERROR", message);
      log(`job ${job.id} ${job.stage}: ${state} (${message})`);
      return state;
    }
  }
  for (const u of usage) await recordUsage(pool, job.id, job.stage, u);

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
    const { stored, status } = await reviewScenario(pool, job.id, scenario, merged.texts, deps, usedFallback);
    const pub = await publish(pool, job, scenario, merged.texts, report, stored, status);
    log(`job ${job.id} ${status === "PUBLISHED" ? "published" : "waiting for human review:"} ${scenario.scenario_id} v${pub?.version} (score ${"overall" in stored ? stored.overall : "n/a"})`);
    return status;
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
