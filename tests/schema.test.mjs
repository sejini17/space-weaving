import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";

const load = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true });
const validate = ajv.compile(load("schema/scenario.schema.json"));
const golden = () => structuredClone(load("samples/rael-heart-01.json"));
const texts = load("samples/rael-heart-01.texts.json").texts;

test("골든 샘플은 스키마를 통과한다", () => {
  assert.equal(validate(golden()), true, JSON.stringify(validate.errors));
});

test("필수 필드가 없으면 실패한다", () => {
  const s = golden();
  delete s.npcs;
  assert.equal(validate(s), false);
});

test("NPC가 3명 미만이면 실패한다", () => {
  const s = golden();
  s.npcs = s.npcs.slice(0, 2);
  assert.equal(validate(s), false);
});

test("허용되지 않은 효과 종류는 실패한다", () => {
  const s = golden();
  s.routes[0].effects.push({ kind: "spawn_monster", count: 3 });
  assert.equal(validate(s), false);
});

test("범위를 벗어난 신뢰도 조건은 실패한다", () => {
  const s = golden();
  s.routes[0].requires = [{ kind: "trust", npc: "maru", gte: 500 }];
  assert.equal(validate(s), false);
});

test("골든 샘플이 참조하는 모든 텍스트 id가 본문 파일에 있다", () => {
  const s = golden();
  const ids = [
    ...s.npcs.map((n) => n.intro_text),
    ...s.clues.map((c) => c.text_id),
    ...s.routes.map((r) => r.epilogue_text_id),
  ];
  const missing = ids.filter((id) => !(id in texts));
  assert.deepEqual(missing, []);
});

test("골든 샘플의 모든 루트에 지지자와 반대자가 있다", () => {
  const s = golden();
  for (const r of s.routes.filter((r) => !r.fallback)) {
    assert.ok(s.npcs.some((n) => n.supports_routes.includes(r.id)), `${r.id} 지지자 없음`);
    assert.ok(s.npcs.some((n) => n.opposes_routes.includes(r.id)), `${r.id} 반대자 없음`);
  }
});

test("grammar 파일이 유효한 JSON이고 효과 목록이 스키마와 같다", () => {
  const g = load("schema/grammar.v0.1.json");
  assert.deepEqual([...g.effects].sort(), ["add", "npc_status", "set", "trust"]);
});
