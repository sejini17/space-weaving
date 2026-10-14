import type { Pool } from "../db/pool.ts";

export const STAGES = ["skeleton", "npcs", "routes", "texts"] as const;
export type Stage = (typeof STAGES)[number];
/** 생성 단계 + 완성된 시나리오를 평가하는 심사 단계 */
export type StageName = Stage | "review";
export const MAX_ATTEMPTS = 3;
/** 공급자 과부하·쿼터(429/5xx) 오류용 한도. 무료 API는 이 오류가 잦아 더 오래, 더 많이 기다린다. */
export const MAX_RATE_LIMIT_ATTEMPTS = 6;

export function isRateLimitError(message: string): boolean {
  return /\b(429|500|502|503|504)\b/.test(message.slice(0, 80));
}

/** 재시도 대기 초. 일반 오류는 2^n, 과부하·쿼터 오류는 15*2^(n-1)초(최대 120초). */
export function retryDelaySecs(attempts: number, rateLimited: boolean): number {
  return rateLimited ? Math.min(120, 15 * 2 ** (attempts - 1)) : 2 ** attempts;
}

export interface Job {
  id: number;
  seed_id: number;
  status: string;
  stage: Stage;
  draft: Record<string, any>;
  input_version: string;
  attempt_count: number;
  stage_attempts: number;
  validation_attempts: number;
}

/** 시드와 작업을 한 트랜잭션으로 넣는다. */
export async function enqueueSeed(pool: Pool, seed: object, grammarVersion: string, source = "human") {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const s = await c.query("insert into scenario_seed (seed, source) values ($1, $2) returning id", [seed, source]);
    const j = await c.query("insert into generation_job (seed_id, input_version) values ($1, $2) returning id", [s.rows[0].id, grammarVersion]);
    await c.query("commit");
    return { seedId: Number(s.rows[0].id), jobId: Number(j.rows[0].id) };
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

/** 처리할 작업 하나를 가져온다. 여러 워커가 동시에 불러도 같은 작업을 두 번 가져가지 않는다. */
export async function claimJob(pool: Pool): Promise<Job | null> {
  const r = await pool.query(
    `update generation_job set status = 'GENERATING', attempt_count = attempt_count + 1, updated_at = now()
     where id = (
       select id from generation_job
       where status in ('QUEUED', 'RETRY_WAIT') and available_at <= now()
       order by priority, id for update skip locked limit 1)
     returning *`,
  );
  return r.rows[0] ? normalize(r.rows[0]) : null;
}

const normalize = (row: any): Job => ({ ...row, id: Number(row.id), seed_id: Number(row.seed_id) });

export async function getSeed(pool: Pool, seedId: number): Promise<Record<string, any>> {
  return (await pool.query("select seed from scenario_seed where id = $1", [seedId])).rows[0].seed;
}

/** 단계 결과를 저장하고 다음 단계로 넘긴다. 이미 다른 상태로 바뀐 작업이면 false (멱등). */
export async function advanceStage(pool: Pool, job: Job, next: Stage, draft: object): Promise<boolean> {
  const r = await pool.query(
    `update generation_job set status = 'QUEUED', stage = $3, draft = $4, stage_attempts = 0, error_code = null, error_message = null, updated_at = now()
     where id = $1 and status = 'GENERATING' and stage = $2`,
    [job.id, job.stage, next, draft],
  );
  return r.rowCount === 1;
}

export async function markValidating(pool: Pool, job: Job, draft: object): Promise<boolean> {
  const r = await pool.query(
    `update generation_job set status = 'VALIDATING', draft = $2, updated_at = now() where id = $1 and status = 'GENERATING'`,
    [job.id, draft],
  );
  return r.rowCount === 1;
}

/** 오류 메시지에 따른 단계 재시도 한도. */
export const retryLimit = (message: string) => (isRateLimitError(message) ? MAX_RATE_LIMIT_ATTEMPTS : MAX_ATTEMPTS);

export async function recordUsage(pool: Pool, jobId: number, stage: string, u: { model: string; input_tokens: number | null; output_tokens: number | null; ms: number; ok: boolean }) {
  await pool.query(
    "insert into generation_usage (job_id, stage, model, input_tokens, output_tokens, ms, ok) values ($1, $2, $3, $4, $5, $6, $7)",
    [jobId, stage, u.model, u.input_tokens, u.output_tokens, u.ms, u.ok],
  );
}

/** 일시 오류. 지수 백오프로 다시 시도하고, 한도를 넘으면 FAILED. */
export async function scheduleRetry(pool: Pool, job: Job, code: string, message: string): Promise<"RETRY_WAIT" | "FAILED"> {
  const attempts = job.stage_attempts + 1;
  const rateLimited = isRateLimitError(message);
  const failed = attempts >= retryLimit(message);
  await pool.query(
    `update generation_job set status = $2, stage_attempts = $3, error_code = $4, error_message = $5,
       available_at = now() + make_interval(secs => $6), updated_at = now()
     where id = $1 and status in ('GENERATING', 'VALIDATING')`,
    [job.id, failed ? "FAILED" : "RETRY_WAIT", attempts, code, message.slice(0, 2000), retryDelaySecs(attempts, rateLimited)],
  );
  return failed ? "FAILED" : "RETRY_WAIT";
}

/** 검증 실패. 오류 목록을 초안에 넣어 routes 단계부터 다시 만들고, 한도를 넘으면 REJECTED. */
export async function failValidation(pool: Pool, job: Job, draft: object, report: object): Promise<"QUEUED" | "REJECTED"> {
  const attempts = job.validation_attempts + 1;
  const rejected = attempts >= MAX_ATTEMPTS;
  await pool.query(
    `update generation_job set status = $2, stage = 'routes', draft = $3, validation_attempts = $4, validation_report = $5,
       stage_attempts = 0, error_code = 'VALIDATION_FAILED', updated_at = now()
     where id = $1 and status = 'VALIDATING'`,
    [job.id, rejected ? "REJECTED" : "QUEUED", draft, attempts, report],
  );
  return rejected ? "REJECTED" : "QUEUED";
}

/** 검증을 통과한 시나리오를 새 버전으로 저장한다. status가 PUBLISHED면 바로 게시, READY면 사람 검토를 기다린다. */
export async function publish(
  pool: Pool,
  job: Job,
  scenario: { scenario_id: string },
  texts: object,
  report: object,
  review: object | null = null,
  status: "PUBLISHED" | "READY" = "PUBLISHED",
) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const cur = await c.query("select status from generation_job where id = $1 for update", [job.id]);
    if (cur.rows[0]?.status !== "VALIDATING") {
      await c.query("rollback");
      return null;
    }
    const v = await c.query("select coalesce(max(version), 0) + 1 as v from scenario_version where scenario_id = $1", [scenario.scenario_id]);
    const ins = await c.query(
      `insert into scenario_version (scenario_id, version, status, data, texts, validation_report, review, job_id, published_at)
       values ($1, $2, $7, $3, $4, $5, $8, $6, case when $7 = 'PUBLISHED' then now() end) returning id, version`,
      [scenario.scenario_id, v.rows[0].v, scenario, texts, report, job.id, status, review],
    );
    await c.query(
      `update generation_job set status = $4, result_reference = $2, validation_report = $3, error_code = null, updated_at = now() where id = $1`,
      [job.id, ins.rows[0].id, report, status],
    );
    await c.query("commit");
    return { versionId: Number(ins.rows[0].id), version: Number(ins.rows[0].version) };
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

/** 워커가 죽어 GENERATING에 멈춘 작업을 다시 대기열로 돌린다. */
export async function reapStale(pool: Pool, minutes = 10): Promise<number> {
  const r = await pool.query(
    `update generation_job set status = 'RETRY_WAIT', error_code = 'WORKER_LOST', available_at = now(), updated_at = now()
     where status in ('GENERATING', 'VALIDATING') and updated_at < now() - make_interval(mins => $1)`,
    [minutes],
  );
  return r.rowCount ?? 0;
}

export type Decision = "approve" | "reject";

/**
 * 사람 검토 결과를 반영한다. READY인 버전만 결정할 수 있다.
 * approve면 게시하고, reject면 반려한다. 작업 상태도 함께 바꾼다.
 */
export async function decideReview(
  pool: Pool,
  versionId: number,
  decision: Decision,
  reviewer: string | null,
  note: string | null,
): Promise<"not_found" | "not_pending" | { status: "PUBLISHED" | "REJECTED" }> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const v = await c.query("select status, job_id from scenario_version where id = $1 for update", [versionId]);
    if (!v.rows[0]) {
      await c.query("rollback");
      return "not_found";
    }
    if (v.rows[0].status !== "READY") {
      await c.query("rollback");
      return "not_pending";
    }
    const status = decision === "approve" ? "PUBLISHED" : "REJECTED";
    await c.query(
      `update scenario_version set status = $2, human_decision = $3, human_note = $4, reviewer = $5, decided_at = now(),
         published_at = case when $2 = 'PUBLISHED' then now() end where id = $1`,
      [versionId, status, decision, note, reviewer],
    );
    await c.query(
      `update generation_job set status = $2, error_code = $3, updated_at = now() where id = $1`,
      [v.rows[0].job_id, status, decision === "reject" ? "HUMAN_REJECTED" : null],
    );
    await c.query("commit");
    return { status };
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

/** 최근 게시된 시나리오(새 시나리오와의 유사도 비교용). */
export async function recentPublished(pool: Pool, limit = 50) {
  const r = await pool.query(
    `select distinct on (scenario_id) scenario_id, data->>'premise' as premise, data, texts
     from scenario_version where status = 'PUBLISHED' and scenario_id !~ '-c[0-9]+$' order by scenario_id, version desc limit $1`,
    [limit],
  );
  return r.rows.map((row) => ({
    scenario_id: row.scenario_id as string,
    premise: row.premise as string,
    epilogues: (row.data.routes as { epilogue_text_id: string }[]).map((x) => row.texts[x.epilogue_text_id] ?? ""),
  }));
}
