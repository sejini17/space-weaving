import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { loadGrammar, validateScenario } from "../src/core/validate.ts";
import { simulate } from "../src/core/simulate.ts";

const g = loadGrammar();
const dir = new URL("../scenarios/", import.meta.url);

for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  test(`내장 시나리오 ${f}는 검증과 시뮬레이션을 통과한다`, () => {
    const { scenario, texts } = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    const v = validateScenario(scenario, g, { texts });
    assert.deepEqual(v.issues, []);
    const sim = simulate(scenario, g, { runs: 300, seed: 1 });
    assert.deepEqual(sim.deadEnds, []);
    assert.equal(sim.dominant, null);
  });
}
