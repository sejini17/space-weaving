import { test } from "node:test";
import assert from "node:assert/strict";
import { anthropicGenerator, buildPrompt, extractJson } from "../src/pipeline/generators/anthropic.ts";
import { loadGrammar } from "../src/core/validate.ts";
import { loadExample } from "../src/pipeline/example.ts";

const ctx = { seed: { theme: "개척 SF" }, draft: { premise: "x" }, grammar: loadGrammar(), example: loadExample() };

test("extractJson은 코드 펜스와 앞뒤 설명을 무시한다", () => {
  assert.deepEqual(extractJson('설명입니다\n```json\n{"a": {"b": 1}}\n```\n끝'), { a: { b: 1 } });
  assert.throws(() => extractJson("JSON 없음"), /JSON/);
});

test("프롬프트에 문법, 스키마, 골든 샘플, 시드, 직전 오류가 들어간다", () => {
  const { system, user } = buildPrompt("routes", { ...ctx, errors: [{ code: "unknown_var", path: "/routes/0", message: "gold" }] });
  assert.match(system, /JSON/);
  for (const needle of ["heart_days_left", "Scenario data pack", "rael-heart-01", "개척 SF", "unknown_var", "이번 단계: routes"]) assert.ok(user.includes(needle), needle);
  assert.ok(!buildPrompt("routes", ctx).user.includes("검증 오류"));
});

test("anthropic 생성기는 Messages API 형식으로 호출하고 JSON 응답을 돌려준다", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ content: [{ type: "text", text: '```json\n{"texts": {"a": "b"}}\n```' }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const gen = anthropicGenerator({ apiKey: "k", model: "m", fetchImpl: fakeFetch });
  assert.deepEqual(await gen.stage("texts", ctx), { texts: { a: "b" } });
  assert.equal(seen!.url, "https://api.anthropic.com/v1/messages");
  const headers = seen!.init.headers as Record<string, string>;
  assert.equal(headers["x-api-key"], "k");
  assert.equal(headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(String(seen!.init.body));
  assert.equal(body.model, "m");
  assert.equal(body.messages[0].role, "user");
});

test("API 오류 응답은 예외가 된다", async () => {
  const gen = anthropicGenerator({ apiKey: "k", model: "m", fetchImpl: (async () => new Response("overloaded", { status: 529 })) as unknown as typeof fetch });
  await assert.rejects(gen.stage("npcs", ctx), /529/);
});
