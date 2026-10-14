import assert from "node:assert/strict";
import test from "node:test";
import { loadExpandedBundles } from "../src/pipeline/bundled.ts";
import { compose, swapName } from "../src/pipeline/composer.ts";

test("swapName: 새 이름의 받침에 맞게 조사를 고친다", () => {
  assert.equal(swapName("하산은 웃었다. 하산이 말했다.", "하산", "다미"), "다미는 웃었다. 다미가 말했다.");
  assert.equal(swapName("서림을 만났다", "서림", "다미"), "다미를 만났다");
  assert.equal(swapName("다미와 함께", "다미", "서림"), "서림과 함께");
  assert.equal(swapName("바르게 걷는다", "바르", "서림"), "바르게 걷는다"); // 다른 낱말의 일부는 건드리지 않는다
  assert.equal(swapName("하산으로 간다", "하산", "서림"), "서림으로 간다");
});

test("compose: 시드마다 다른 이름의 시나리오가 검증을 통과해 나온다", () => {
  const bases = loadExpandedBundles();
  assert.ok(bases.length >= 12);
  const names = new Set<string>();
  for (const b of bases) {
    for (const seed of [3, 4242, 987654]) {
      const c = compose(b, seed);
      assert.ok(c, `${b.id} 시드 ${seed} 실패`);
      assert.match(c.scenario.scenario_id, /-c\d+$/);
      assert.ok(c.scenario.npcs.every((n: any, i: number) => n.name !== b.scenario.npcs[i].name));
      names.add(c.scenario.npcs.map((n: any) => n.name).join());
    }
  }
  assert.ok(names.size >= 3);
});
