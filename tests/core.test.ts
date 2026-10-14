import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addTrust, collectClue, createState, resolveMeeting } from "../src/core/executor.ts";
import { loadGrammar, validateScenario } from "../src/core/validate.ts";
import { checkReachability, simulate } from "../src/core/simulate.ts";
import type { Scenario } from "../src/core/types.ts";

const load = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const g = loadGrammar();
const golden = (): Scenario => structuredClone(load("samples/rael-heart-01.json"));
const texts = load("samples/rael-heart-01.texts.json").texts;

// ---------- 실행기 ----------
const play = (s: Scenario, setup: (st: ReturnType<typeof createState>) => void, choice: string) => {
  const st = createState(s, g, ["p1"]);
  setup(st);
  return resolveMeeting(s, g, st, { p1: choice });
};

test("초기 상태는 문법 기본값과 시나리오 시계로 만들어진다", () => {
  const st = createState(golden(), g, ["p1", "p2"]);
  assert.equal(st.shared.heart_days_left, 40);
  assert.equal(st.shared.ending_route, "none");
  assert.equal(st.players.p2.trust.lumi, 10);
  assert.equal(st.npcStatus.sea, "alive");
});

test("루트 A: 마루 신뢰 30이면 채굴 강행이 확정되고 효과가 적용된다", () => {
  const s = golden();
  const r = play(s, (st) => addTrust(g, st, "p1", "maru", 30), "A");
  assert.equal(r.route.id, "A");
  assert.equal(r.state.shared.forest_health, 50);
  assert.equal(r.state.shared.crystal_owner, "village");
  assert.equal(r.state.npcStatus.sea, "left_village");
  assert.equal(r.state.players.p1.trust.maru, 60);
  assert.equal(r.state.players.p1.trust.lumi, -10); // 초기 10에서 -20
});

test("루트 B: 숲의 노래 단서와 두 NPC 신뢰가 모두 필요하다", () => {
  const s = golden();
  const open = (st: ReturnType<typeof createState>) => {
    addTrust(g, st, "p1", "lumi", 10);
    assert.equal(collectClue(s, st, "p1", "forest_song"), true);
    addTrust(g, st, "p1", "maru", 15);
    addTrust(g, st, "p1", "sea", 20);
  };
  const r = play(s, open, "B");
  assert.equal(r.route.id, "B");
  assert.equal(r.state.shared.forest_health, 100);
  assert.equal(r.state.npcStatus.vex, "left_village");
  const missingSea = play(s, (st) => { open(st); addTrust(g, st, "p1", "sea", -20); }, "B");
  assert.equal(missingSea.route.id, "A_bad");
});

test("루트 C: 벡스 신뢰 30이면 결정이 벡스에게 넘어가고 루미가 떠난다", () => {
  const r = play(golden(), (st) => addTrust(g, st, "p1", "vex", 30), "C");
  assert.equal(r.route.id, "C");
  assert.equal(r.state.shared.crystal_owner, "vex");
  assert.equal(r.state.npcStatus.lumi, "left_village");
  assert.equal(r.state.players.p1.trust.doyun, -30);
});

test("루트 D: 두 단서가 있으면 촌장의 비밀이 공개되고 행성이 회사로 넘어간다", () => {
  const s = golden();
  const r = play(s, (st) => {
    addTrust(g, st, "p1", "doyun", 10);
    assert.equal(collectClue(s, st, "p1", "heart_log"), true);
    assert.equal(collectClue(s, st, "p1", "ship_log"), true);
  }, "D");
  assert.equal(r.route.id, "D");
  assert.equal(r.state.shared.elder_secret_public, true);
  assert.equal(r.state.shared.planet_owner, "company");
  assert.equal(r.state.npcStatus.vex, "fled");
});

test("조건을 못 채우면 대체 결말 A_bad가 적용된다", () => {
  const r = play(golden(), () => {}, "D");
  assert.equal(r.route.id, "A_bad");
  assert.equal(r.state.shared.forest_health, 20);
  assert.deepEqual(r.eligible, []);
});

test("단서는 위치 조건(신뢰도)이 맞아야 얻고, 중복 획득은 거절된다", () => {
  const s = golden();
  const st = createState(s, g, ["p1"]);
  assert.equal(collectClue(s, st, "p1", "ship_log"), false);
  addTrust(g, st, "p1", "doyun", 10);
  assert.equal(collectClue(s, st, "p1", "ship_log"), true);
  assert.equal(collectClue(s, st, "p1", "ship_log"), false);
});

test("2인 회의: 득표가 같으면 촌장 신뢰가 더 높은 쪽이 이긴다", () => {
  const s = golden();
  const st = createState(s, g, ["p1", "p2"]);
  addTrust(g, st, "p1", "maru", 30);
  addTrust(g, st, "p2", "vex", 30);
  addTrust(g, st, "p2", "doyun", 20);
  const r = resolveMeeting(s, g, st, { p1: "A", p2: "C" });
  assert.equal(r.route.id, "C");
});

test("입력 상태는 바뀌지 않고, 회의는 한 번만 확정된다", () => {
  const s = golden();
  const st = createState(s, g, ["p1"]);
  const r = resolveMeeting(s, g, st, { p1: "A" });
  assert.equal(st.route, null);
  assert.throws(() => resolveMeeting(s, g, r.state, { p1: "A" }), /already resolved/);
});

test("신뢰도는 문법의 범위로 잘린다", () => {
  const st = createState(golden(), g, ["p1"]);
  addTrust(g, st, "p1", "maru", 500);
  assert.equal(st.players.p1.trust.maru, 100);
  addTrust(g, st, "p1", "maru", -500);
  assert.equal(st.players.p1.trust.maru, -100);
});

// ---------- 정적 검사기 ----------
test("골든 샘플은 정적 검사를 통과한다", () => {
  const r = validateScenario(golden(), g, { texts });
  assert.deepEqual(r.issues, []);
  assert.equal(r.ok, true);
});

const broken: [string, string, (s: Scenario) => void, { dead?: string[]; noTexts?: boolean }?][] = [
  ["스키마 위반", "schema", (s) => { s.npcs = s.npcs.slice(0, 2); }],
  ["문법에 없는 변수", "unknown_var", (s) => { s.routes[0].effects.push({ kind: "set", var: "gold", value: 5 }); }],
  ["열거형 값 오류", "bad_value", (s) => { s.routes[0].effects[3] = { kind: "set", var: "crystal_owner", value: "dragon" }; }],
  ["정수 범위 초과", "out_of_range", (s) => { s.routes[0].effects[1] = { kind: "set", var: "heart_output", value: 900 }; }],
  ["없는 NPC 참조", "unknown_ref", (s) => { s.routes[0].requires = [{ kind: "trust", npc: "ghost", gte: 10 }]; }],
  ["없는 단서 참조", "unknown_ref", (s) => { s.routes[3].requires = [{ kind: "clue", id: "nope" }]; }],
  ["대체 결말 없음", "fallback_count", (s) => { s.routes = s.routes.filter((r) => !r.fallback); }],
  ["대체 결말 2개", "fallback_count", (s) => { s.routes[0].fallback = true; }],
  ["지지자 없는 루트", "no_supporter", (s) => { s.npcs.forEach((n) => (n.supports_routes = n.supports_routes.filter((r) => r !== "C"))); }],
  ["ending_route 불일치", "ending_route_mismatch", (s) => { s.routes[1].effects[0] = { kind: "set", var: "ending_route", value: "A" }; }],
  ["허용되지 않은 에셋 태그", "bad_asset_tag", (s) => { s.locations[0].asset_tag = "dragon_castle"; }],
  ["촌장 동점자 id 오류", "unknown_ref", (s) => { s.conflict.meeting.tie_break_npc = "nobody"; }],
  ["본문 없는 텍스트 id", "missing_text", (s) => { s.routes[0].epilogue_text_id = "epi.missing"; }],
  ["죽은 NPC 등장", "world_contradiction", () => {}, { dead: ["maru"] }],
];
for (const [name, code, mutate, o] of broken) {
  test(`정적 검사 실패: ${name}`, () => {
    const s = golden();
    mutate(s);
    const r = validateScenario(s, g, { texts, worldFacts: { deadNpcs: o?.dead } });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.code === code), `${code} 없음: ${JSON.stringify(r.issues)}`);
  });
}

// ---------- 시뮬레이터 ----------
test("골든 샘플은 모든 루트가 도달 가능하고 독점 루트가 없다", () => {
  const r = simulate(golden(), g, { runs: 400, seed: 7 });
  assert.deepEqual(r.deadEnds, []);
  assert.equal(r.dominant, null);
  assert.equal(r.ok, true);
  assert.equal(Object.values(r.counts).reduce((a, b) => a + b, 0), 400);
});

test("같은 시드는 같은 결과를 낸다", () => {
  const a = simulate(golden(), g, { runs: 100, seed: 3 });
  const b = simulate(golden(), g, { runs: 100, seed: 3 });
  assert.deepEqual(a.counts, b.counts);
});

test("막다른 길: 필요한 단서를 얻을 수 없게 막으면 도달 불가로 탐지한다", () => {
  const s = golden();
  s.clues.find((c) => c.id === "ship_log")!.requires = [{ kind: "var", name: "elder_secret_public", op: "eq", value: true }];
  const r = checkReachability(s, g);
  assert.equal(r.find((x) => x.route === "D")!.reachable, false);
  assert.equal(simulate(s, g, { runs: 50 }).ok, false);
});

test("독점 결과: 거의 모든 루트가 신뢰 100을 요구하면 대체 결말이 결과를 독점한다고 탐지한다", () => {
  const s = golden();
  for (const r of s.routes.filter((x) => !x.fallback)) r.requires = [{ kind: "trust", npc: "maru", gte: 100 }];
  const r = simulate(s, g, { runs: 300, seed: 1 });
  assert.equal(r.dominant, "A_bad");
  assert.equal(r.ok, false);
  assert.deepEqual(r.deadEnds, []); // 도달은 가능하지만 사실상 열리지 않는 경우
});
