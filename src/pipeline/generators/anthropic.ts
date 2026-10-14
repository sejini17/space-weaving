import { readFileSync } from "node:fs";
import type { Stage } from "../jobs.ts";
import type { Generator, StageContext } from "./types.ts";

const schemaText = readFileSync(new URL("../../../schema/scenario.schema.json", import.meta.url), "utf8");

const SYSTEM = `너는 게임 시나리오 데이터 생성기다. 코드나 설명 없이, 요청한 키만 가진 JSON 객체 하나만 출력한다.
시나리오는 JSON 데이터이며, 아래 문법(grammar)에 있는 상태 변수, 효과, 조건, 에셋 태그만 쓸 수 있다.
설계 원칙: 갈등은 한 문장으로 설명되어야 하고, 모든 선택지에는 대가가 있어야 하며, 어느 쪽도 완전한 승리가 아니어야 한다.
NPC는 서로 다른 답을 지지하고, 각 루트에는 지지자와 반대자가 있어야 한다. 후일담은 확정된 상태 변수와 모순되면 안 된다.`;

const INSTRUCTIONS: Record<Stage, string> = {
  skeleton: `시드로 시나리오 골격을 만든다. 출력 키: scenario_id(소문자·숫자·-·_), premise(한 문장), locations(2~4개, id/name/asset_tag), conflict{question, clock{var, start}, hidden_axis, meeting{day, tie_break_npc}}.
clock.var는 문법의 정수 변수여야 하고, tie_break_npc는 다음 단계에서 만들 NPC의 id이다(그 id의 NPC를 반드시 만든다).`,
  npcs: `골격을 보고 NPC 3~5명을 만든다. 출력 키: npcs. 각 NPC는 서로 다른 루트를 지지하고, 비밀은 단서 또는 신뢰도로 드러난다.
supports_routes/opposes_routes에는 다음 단계에서 만들 루트 id를 쓴다(예: "A", "B", "C"). 루트는 3~4개 + 대체 결말 1개("A_bad" 같은 id)를 가정한다.`,
  routes: `골격과 NPC를 보고 단서와 루트를 만든다. 출력 키: clues, routes.
각 루트는 id/name/requires/effects/epilogue_text_id를 갖고, effects에 ending_route를 자기 id로 설정하는 set 효과를 반드시 넣는다.
대체 결말은 fallback:true, requires:[] 이다. NPC가 지지·반대하는 루트 id와 일치해야 한다.`,
  texts: `확정된 구조를 보고 본문을 쓴다. 출력 키: texts (id → 문자열). 모든 NPC intro_text, 단서 text_id, 루트 epilogue_text_id에 대해 본문을 쓴다.
후일담은 해당 루트의 effects와 모순되면 안 되고, 감정적 여운이 있어야 한다.`,
};

export function buildPrompt(stage: Stage, ctx: StageContext): { system: string; user: string } {
  const parts = [
    `## 문법\n${JSON.stringify(ctx.grammar)}`,
    `## 데이터 스키마\n${schemaText}`,
    `## 좋은 예 (골든 샘플)\n${JSON.stringify({ ...ctx.example.scenario, texts: ctx.example.texts })}`,
    `## 시드\n${JSON.stringify(ctx.seed)}`,
    `## 지금까지의 초안\n${JSON.stringify(ctx.draft)}`,
    `## 이번 단계: ${stage}\n${INSTRUCTIONS[stage]}`,
  ];
  if (ctx.errors?.length) parts.push(`## 직전 결과의 검증 오류 (모두 고쳐서 다시 만든다)\n${JSON.stringify(ctx.errors)}`);
  return { system: SYSTEM, user: parts.join("\n\n") };
}

/** 응답에서 JSON 객체를 꺼낸다. 코드 펜스나 앞뒤 설명이 붙어도 처리한다. */
export function extractJson(text: string): Record<string, any> {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("응답에 JSON 객체가 없다");
  return JSON.parse(text.slice(a, b + 1));
}

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export function anthropicGenerator(opts: AnthropicOptions): Generator {
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    async stage(name, ctx) {
      const { system, user } = buildPrompt(name, ctx);
      const res = await doFetch(`${opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: opts.model, max_tokens: 8000, system, messages: [{ role: "user", content: user }] }),
      });
      if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as { content?: { type: string; text?: string }[] };
      const text = (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("");
      return extractJson(text);
    },
  };
}
