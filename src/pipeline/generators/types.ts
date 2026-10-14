import type { Grammar, Scenario, ScenarioTexts } from "../../core/types.ts";
import type { Issue } from "../../core/validate.ts";
import type { ExistingScenario } from "../../core/review.ts";
import type { StageName } from "../jobs.ts";

export interface Example {
  scenario: Scenario;
  texts: ScenarioTexts;
}

export interface Usage {
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  ms: number;
  ok: boolean;
}

export interface StageContext {
  seed: Record<string, any>;
  /** 앞 단계까지 모인 초안 */
  draft: Record<string, any>;
  grammar: Grammar;
  example: Example;
  /** 직전 검증에서 나온 오류. 있으면 이 오류를 고쳐서 다시 만든다. */
  errors?: Issue[];
  /** review 단계에서 새 시나리오와 비교할, 이미 게시된 시나리오 */
  existing?: ExistingScenario[];
  /** 모델을 부를 때마다 호출한다(실패한 호출 포함). 토큰·지연 기록용. */
  onUsage?: (u: Usage) => void;
}

export interface Generator {
  /** 심사 기록에 남길 이름 */
  name?: string;
  stage(name: StageName, ctx: StageContext): Promise<Record<string, any>>;
}
