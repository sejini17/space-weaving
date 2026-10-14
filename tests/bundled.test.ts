import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { loadGrammar, validateScenario } from "../src/core/validate.ts";
import { simulate } from "../src/core/simulate.ts";
import { expandBundle } from "../src/pipeline/bundled.ts";

const g = loadGrammar();
const dir = new URL("../scenarios/", import.meta.url);
const files = readdirSync(dir).filter((x) => x.endsWith(".json"));
const seen = new Set<string>();

for (const f of files) {
  const raw = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
  const expanded = expandBundle(raw);
  test(`${f}: 변형 id가 겹치지 않고 premise가 기본과 다르다`, () => {
    for (const e of expanded) {
      assert.ok(!seen.has(e.id), `id 중복: ${e.id}`);
      seen.add(e.id);
    }
    const [base, ...variants] = expanded;
    assert.deepEqual(variants.map((v) => v.id), variants.map((_, i) => `${base.id}-s${i + 2}`));
    for (const v of variants) assert.notEqual(v.scenario.premise, base.scenario.premise, v.id);
    assert.equal(new Set(expanded.map((e) => e.scenario.premise)).size, expanded.length);
  });
  for (const e of expanded) {
    test(`내장 시나리오 ${e.id}는 검증과 시뮬레이션을 통과한다`, () => {
      const v = validateScenario(e.scenario, g, { texts: e.texts });
      assert.deepEqual(v.issues, []);
      const sim = simulate(e.scenario, g, { runs: 300, seed: 1 });
      assert.deepEqual(sim.deadEnds, []);
      assert.equal(sim.dominant, null);
    });
  }
}

test("expandBundle: 부분 병합과 새 text 키", () => {
  const raw = JSON.parse(readFileSync(new URL("frost-breath-01.json", dir), "utf8"));
  const [, s2] = expandBundle({ ...raw, variants: [{ npcs: { ujin: { secret: { text: "바뀐 비밀", revealed_by: { trust_gte: 10 } } } }, texts: { "extra.key": "새 문장" } }] });
  const ujin = s2.scenario.npcs.find((n: any) => n.id === "ujin");
  assert.equal(ujin.secret.text, "바뀐 비밀");
  assert.deepEqual(ujin.secret.revealed_by, { trust_gte: 10 });
  assert.equal(ujin.name, "우진");
  assert.equal(s2.texts["extra.key"], "새 문장");
  assert.equal(s2.id, "frost-breath-01-s2");
  assert.throws(() => expandBundle({ ...raw, variants: [{ npcs: { nobody: {} } }] }));
});
