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
