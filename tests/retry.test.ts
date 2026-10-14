import test from "node:test";
import assert from "node:assert/strict";
import { isRateLimitError, retryDelaySecs } from "../src/pipeline/jobs.ts";

test("429/5xx는 과부하 오류로 분류한다", () => {
  assert.equal(isRateLimitError("chat/completions 429: quota"), true);
  assert.equal(isRateLimitError("chat/completions 503: busy"), true);
  assert.equal(isRateLimitError("chat/completions 404: not found"), false);
  assert.equal(isRateLimitError("JSON parse error"), false);
});

test("대기 시간: 일반 2^n, 과부하 15*2^(n-1) 최대 120초", () => {
  assert.equal(retryDelaySecs(2, false), 4);
  assert.equal(retryDelaySecs(1, true), 15);
  assert.equal(retryDelaySecs(3, true), 60);
  assert.equal(retryDelaySecs(6, true), 120);
});

import { retryLimit, MAX_ATTEMPTS, MAX_RATE_LIMIT_ATTEMPTS } from "../src/pipeline/jobs.ts";
import { fallbackTexts } from "../src/pipeline/fallback.ts";
import { introFor } from "../src/core/executor.ts";
import { readFileSync } from "node:fs";

test("재시도 한도는 오류 종류에 따라 다르다", () => {
  assert.equal(retryLimit("chat/completions 503: busy"), MAX_RATE_LIMIT_ATTEMPTS);
  assert.equal(retryLimit("JSON parse error"), MAX_ATTEMPTS);
});

test("기본 문구는 필요한 모든 본문 id를 채운다", () => {
  const s = JSON.parse(readFileSync(new URL("../samples/rael-heart-01.json", import.meta.url), "utf8"));
  const t = fallbackTexts(s);
  const ids = [...s.npcs.map((n: any) => n.intro_text), ...s.clues.map((c: any) => c.text_id), ...s.routes.map((r: any) => r.epilogue_text_id)];
  assert.deepEqual(ids.filter((id: string) => !t[id]), []);
});

test("신뢰도가 오르면 소개 문구 변형이 나오고, 변형이 없으면 기본 문구", () => {
  const t = { "npc.x.intro": "기본", "npc.x.intro.warm": "따뜻", "npc.x.intro.close": "속내" };
  assert.equal(introFor(t, "npc.x.intro", 0), "기본");
  assert.equal(introFor(t, "npc.x.intro", 25), "따뜻");
  assert.equal(introFor(t, "npc.x.intro", 80), "속내");
  assert.equal(introFor({ "npc.x.intro": "기본" }, "npc.x.intro", 80), "기본");
  assert.equal(introFor({}, "npc.x.intro", 0), null);
});
