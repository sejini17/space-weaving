import assert from "node:assert/strict";
import test from "node:test";
import * as E from "../src/strategy/colony.ts";
import { loadStrategyScenarios } from "../src/strategy/routes.ts";

const scenarios = Object.values(loadStrategyScenarios()).filter((s) => (s.mode ?? "colony") === "colony");

test("전략 시나리오가 최소 하나 있고 검증을 통과한다", () => {
  assert.ok(scenarios.length >= 1);
  for (const s of scenarios) assert.deepEqual(E.validateScenario(s), []);
});

test("같은 시드는 같은 결과를 낸다", () => {
  const s = scenarios[0];
  const run = () => { const st = E.newGame(s, 42); while (st.status === "playing") { if (st.pending) E.choose(s, st, 0); E.endTurn(s, st); } return st; };
  assert.deepEqual(run(), run());
});

test("아무것도 안 하면 진다", () => {
  for (const s of scenarios) {
    const st = E.newGame(s, 7);
    while (st.status === "playing") { if (st.pending) E.choose(s, st, 0); E.endTurn(s, st); }
    assert.equal(st.status, "lost");
  }
});

test("규칙 위반은 RuleError", () => {
  const s = scenarios[0];
  const st = E.newGame(s, 1);
  assert.throws(() => E.build(s, st, "nope"), E.RuleError);
  for (let i = 0; i < s.ap_per_turn; i++) E.scavenge(s, st);
  assert.throws(() => E.scavenge(s, st), E.RuleError);
});

test("시드에 따라 변형이 달라지고 같은 시드는 같은 변형이다", () => {
  const s = scenarios[0];
  const seen = new Set<number | undefined>();
  for (let seed = 1; seed <= 8; seed++) { const st = E.newGame(s, seed); assert.equal(st.variant, E.newGame(s, seed).variant); seen.add(st.variant); }
  assert.ok(seen.size >= 2);
  assert.notDeepEqual(E.applyVariant(s, 1).waves, E.applyVariant(s, 2).waves);
});
