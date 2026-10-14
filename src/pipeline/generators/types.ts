import type { Grammar, Scenario, ScenarioTexts } from "../../core/types.ts";
import type { Issue } from "../../core/validate.ts";
import type { Stage } from "../jobs.ts";

export interface Example {
  scenario: Scenario;
  texts: ScenarioTexts;
}

export interface StageContext {
  seed: Record<string, any>;
  /** 앞 단계까지 모인 초안 */
  draft: Record<string, any>;
  grammar: Grammar;
  example: Example;
  /** 직전 검증에서 나온 오류. 있으면 이 오류를 고쳐서 다시 만든다. */
  errors?: Issue[];
}

export interface Generator {
  stage(name: Stage, ctx: StageContext): Promise<Record<string, any>>;
}
