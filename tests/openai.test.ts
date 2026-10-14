import { test } from "node:test";
import assert from "node:assert/strict";
import { openaiCompatibleGenerator } from "../src/pipeline/generators/openai.ts";
import { pickGenerator } from "../src/pipeline/worker.ts";
import { mockGenerator } from "../src/pipeline/generators/mock.ts";
import { loadGrammar } from "../src/core/validate.ts";
import { loadExample } from "../src/pipeline/example.ts";

const ctx = { seed: { theme: "개척 SF" }, draft: {}, grammar: loadGrammar(), example: loadExample() };
const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

test("OpenAI 호환 생성기는 chat/completions 형식으로 호출하고 JSON을 돌려준다", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fakeFetch = (async (url: string, init: RequestInit) => ((seen = { url, init }), reply('{"npcs": []}'))) as unknown as typeof fetch;
  const gen = openaiCompatibleGenerator({ model: "m", baseUrl: "http://localhost:11434/v1/", apiKey: "k", fetchImpl: fakeFetch });
  assert.deepEqual(await gen.stage("npcs", ctx), { npcs: [] });
  assert.equal(seen!.url, "http://localhost:11434/v1/chat/completions");
  assert.equal((seen!.init.headers as Record<string, string>).authorization, "Bearer k");
  const body = JSON.parse(String(seen!.init.body));
  assert.equal(body.model, "m");
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.deepEqual(body.messages.map((m: any) => m.role), ["system", "user"]);
});

test("키가 없으면 authorization 헤더를 보내지 않고, jsonMode=false면 response_format을 뺀다", async () => {
  let seen: RequestInit | undefined;
  const fakeFetch = (async (_u: string, init: RequestInit) => ((seen = init), reply("```json\n{}\n```"))) as unknown as typeof fetch;
  await openaiCompatibleGenerator({ model: "m", baseUrl: "http://x/v1", jsonMode: false, fetchImpl: fakeFetch }).stage("texts", ctx);
  assert.equal("authorization" in (seen!.headers as object), false);
  assert.equal("response_format" in JSON.parse(String(seen!.body)), false);
});

test("오류 응답과 JSON이 없는 응답은 예외가 된다", async () => {
  const bad = (async () => new Response("rate limited", { status: 429 })) as unknown as typeof fetch;
  await assert.rejects(openaiCompatibleGenerator({ model: "m", baseUrl: "http://x/v1", fetchImpl: bad }).stage("npcs", ctx), /429/);
  const empty = (async () => reply("죄송합니다")) as unknown as typeof fetch;
  await assert.rejects(openaiCompatibleGenerator({ model: "m", baseUrl: "http://x/v1", fetchImpl: empty }).stage("npcs", ctx), /JSON/);
});

test("pickGenerator는 환경 변수로 생성기를 고르고, 빈 값은 기본값으로 처리한다", () => {
  assert.equal(pickGenerator({}), mockGenerator);
  assert.equal(pickGenerator({ GENERATOR: "mock" }), mockGenerator);
  assert.throws(() => pickGenerator({ GENERATOR: "openai" }), /WEAVING_MODEL/);
  assert.throws(() => pickGenerator({ GENERATOR: "anthropic" }), /ANTHROPIC_API_KEY/);
  assert.throws(() => pickGenerator({ GENERATOR: "typo" }), /알 수 없는/);
  assert.ok(pickGenerator({ GENERATOR: "openai", WEAVING_MODEL: "llama3.1", OPENAI_BASE_URL: "", OPENAI_API_KEY: "" }));
  assert.ok(pickGenerator({ GENERATOR: "anthropic", ANTHROPIC_API_KEY: "k", WEAVING_MODEL: "" }));
});
