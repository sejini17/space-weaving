import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DIMENSIONS, heuristicReview, normalizeReview, overallScore } from "../src/core/review.ts";
import { loadGrammar } from "../src/core/validate.ts";
import { reviewConfigFromEnv } from "../src/pipeline/run.ts";
import type { Scenario } from "../src/core/types.ts";

const load = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const g = loadGrammar();
const golden = (): Scenario => structuredClone(load("samples/rael-heart-01.json"));
const texts = load("samples/rael-heart-01.texts.json").texts;

test("골든 샘플은 규칙 심사에서 모든 항목이 만점이다", () => {
  const r = heuristicReview(golden(), texts, g);
  for (const d of DIMENSIONS) assert.equal(r.scores[d], 1, d);
  assert.equal(r.overall, 1);
  assert.deepEqual(r.notes, []);
});

test("대가가 없는 루트와 짧거나 겹친 후일담은 점수와 메모에 반영된다", () => {
  const s = golden();
  s.routes[0].effects = [{ kind: "set", var: "ending_route", value: "A" }];
  const t = { ...texts, "epi.route_b": "짧다", "epi.route_c": texts["epi.route_d"], "epi.route_d": texts["epi.route_d"] };
  const r = heuristicReview(s, t, g);
  assert.ok(r.scores.stakes < 1);
  assert.ok(r.scores.epilogue < 1);
  assert.ok(r.notes.some((n) => n.includes("루트 A에는 대가가 없다")));
  assert.ok(r.notes.some((n) => n.includes("같은 후일담")));
});

test("얕은 NPC와 긴 갈등 질문은 감점된다", () => {
  const s = golden();
  s.npcs[0].fears = [];
  s.conflict.question = "가".repeat(80);
  const r = heuristicReview(s, texts, g);
  assert.equal(r.scores.npc_depth, 0.8);
  assert.equal(r.scores.conflict_clarity, 0.5);
});

test("기존 시나리오와 비슷하면 novelty가 낮고, 자기 자신은 비교하지 않는다", () => {
  const s = golden();
  const same = { scenario_id: "other", premise: s.premise, epilogues: s.routes.map((r) => texts[r.epilogue_text_id]) };
  assert.ok(heuristicReview(s, texts, g, [same]).scores.novelty < 0.1);
  assert.equal(heuristicReview(s, texts, g, [{ ...same, scenario_id: s.scenario_id }]).scores.novelty, 1);
  const different = { scenario_id: "x", premise: "전혀 다른 이야기입니다 완전히", epilogues: ["무관한 문장들이 이어진다 그리고 끝난다"] };
  assert.ok(heuristicReview(s, texts, g, [different]).scores.novelty > 0.9);
});

test("normalizeReview는 형식을 검사하고 overall을 직접 계산한다", () => {
  const scores = { conflict_clarity: 1, stakes: 0.5, npc_depth: 0.5, epilogue: 1, novelty: 0 };
  const r = normalizeReview({ scores, overall: 99, notes: ["a", 3] }, "m");
  assert.equal(r.overall, 0.6);
  assert.equal(overallScore(scores), 0.6);
  assert.deepEqual(r.notes, ["a"]);
  assert.throws(() => normalizeReview({ scores: { ...scores, stakes: 1.5 } }, "m"), /stakes/);
  assert.throws(() => normalizeReview({ scores: { ...scores, novelty: undefined } }, "m"), /novelty/);
  assert.throws(() => normalizeReview({}, "m"), /conflict_clarity/);
});

test("REVIEW_MODE와 REVIEW_MIN_SCORE 환경 변수를 검사한다", () => {
  assert.deepEqual(reviewConfigFromEnv({}), { mode: "auto", minScore: 0.7 });
  assert.deepEqual(reviewConfigFromEnv({ REVIEW_MODE: "human", REVIEW_MIN_SCORE: "0.9" }), { mode: "human", minScore: 0.9 });
  assert.deepEqual(reviewConfigFromEnv({ REVIEW_MODE: "", REVIEW_MIN_SCORE: "" }), { mode: "auto", minScore: 0.7 });
  assert.throws(() => reviewConfigFromEnv({ REVIEW_MODE: "x" }), /REVIEW_MODE/);
  assert.throws(() => reviewConfigFromEnv({ REVIEW_MIN_SCORE: "2" }), /REVIEW_MIN_SCORE/);
});
