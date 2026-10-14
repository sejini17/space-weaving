import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createState, endTalk, startTalk, TalkLockedError, TALK_LOCK_MS, TALK_TRUST_GAIN, TALK_TRUST_MAX_TALKS } from "../src/core/executor.ts";
import { loadGrammar } from "../src/core/validate.ts";
import type { Scenario } from "../src/core/types.ts";

const g = loadGrammar();
const s: Scenario = JSON.parse(readFileSync(new URL("../samples/rael-heart-01.json", import.meta.url), "utf8"));
const fresh = () => createState(s, g, ["p1", "p2"]);
const doyun = "doyun"; // 비밀 조건: 단서 ship_log

test("한 NPC와는 한 번에 한 플레이어만 대화한다", () => {
  const st = fresh();
  startTalk(s, g, st, "p1", doyun, 0);
  assert.throws(() => startTalk(s, g, st, "p2", doyun, 1000), TalkLockedError);
  // 다른 NPC는 동시에 대화할 수 있다
  startTalk(s, g, st, "p2", s.npcs[1].id, 1000);
});

test("잠금은 만료되거나 해제되면 풀린다", () => {
  const st = fresh();
  startTalk(s, g, st, "p1", doyun, 0);
  startTalk(s, g, st, "p2", doyun, TALK_LOCK_MS + 1); // 만료
  assert.equal(st.locks![doyun].player, "p2");
  assert.equal(endTalk(st, "p1", doyun), false); // 쥔 사람만 풀 수 있다
  assert.equal(endTalk(st, "p2", doyun), true);
  assert.equal(endTalk(st, "p2", doyun), false);
  startTalk(s, g, st, "p1", doyun, 10);
});

test("같은 플레이어의 재대화는 잠금 시간만 갱신한다", () => {
  const st = fresh();
  startTalk(s, g, st, "p1", doyun, 0);
  startTalk(s, g, st, "p1", doyun, 5000);
  assert.equal(st.locks![doyun].until, 5000 + TALK_LOCK_MS);
});

test("비밀은 조건(단서)을 만족한 플레이어에게만 드러난다", () => {
  const st = fresh();
  assert.equal(startTalk(s, g, st, "p1", doyun, 0).secret, null);
  endTalk(st, "p1", doyun);
  st.players.p2.clues.push("ship_log");
  assert.equal(startTalk(s, g, st, "p2", doyun, 0).secret, s.npcs.find((n) => n.id === doyun)!.secret.text);
});

test("없는 NPC나 대화할 수 없는 NPC는 오류", () => {
  const st = fresh();
  assert.throws(() => startTalk(s, g, st, "p1", "nobody", 0), /unknown npc/);
  assert.throws(() => startTalk(s, g, st, "ghost", doyun, 0), /unknown player/);
  st.npcStatus[doyun] = "dead";
  assert.throws(() => startTalk(s, g, st, "p1", doyun, 0), /대화할 수 없는/);
});

test("대화할 때마다 신뢰도가 오르고 상한 횟수를 넘으면 오르지 않는다", () => {
  const st = fresh();
  const start = st.players.p1.trust.maru;
  for (let i = 0; i < TALK_TRUST_MAX_TALKS + 2; i++) startTalk(s, g, st, "p1", "maru", i);
  assert.equal(st.players.p1.trust.maru, start + TALK_TRUST_GAIN * TALK_TRUST_MAX_TALKS);
  assert.equal(startTalk(s, g, st, "p1", "maru", 99).gained, 0);
  assert.equal(st.players.p2.trust.maru, start); // 다른 플레이어에는 영향 없음
});

test("신뢰도 조건 비밀은 대화로 신뢰도가 오른 뒤 드러난다", () => {
  const npc = s.npcs.find((n) => "trust_gte" in n.secret.revealed_by);
  if (!npc) return; // 골든 샘플에 해당 NPC가 없으면 건너뜀
  const need = (npc.secret.revealed_by as { trust_gte: number }).trust_gte;
  const st = fresh();
  let secret: string | null = null;
  for (let i = 0; i < TALK_TRUST_MAX_TALKS; i++) secret = startTalk(s, g, st, "p1", npc.id, i).secret;
  assert.equal(secret !== null, (npc.initial_trust ?? 0) + TALK_TRUST_GAIN * TALK_TRUST_MAX_TALKS >= need);
});

import { approach, APPROACH_GAIN, SECRET_FAIL_TRUST } from "../src/core/executor.ts";

test("목표 공감·두려움 달래기·도와주기는 NPC마다 한 번씩만 신뢰도를 올린다", () => {
  const st = fresh();
  const start = st.players.p1.trust.maru;
  assert.equal(approach(s, g, st, "p1", "maru", "goal", 0).delta, APPROACH_GAIN.goal);
  assert.throws(() => approach(s, g, st, "p1", "maru", "goal", 1), /이미/);
  approach(s, g, st, "p1", "maru", "fear", 2);
  approach(s, g, st, "p1", "maru", "help", 3);
  assert.equal(st.players.p1.trust.maru, start + APPROACH_GAIN.goal + APPROACH_GAIN.fear + APPROACH_GAIN.help);
  assert.equal(st.players.p2.trust.maru, start);
});

test("비밀 캐묻기는 조건이 안 되면 신뢰도가 깎이고 다시 시도할 수 있다", () => {
  const st = fresh();
  const before = st.players.p1.trust.doyun;
  const fail = approach(s, g, st, "p1", doyun, "secret", 0);
  assert.equal(fail.ok, false);
  assert.equal(fail.secret, null);
  assert.equal(fail.delta, Math.max(SECRET_FAIL_TRUST, g.per_player.trust.min - before));
  st.players.p1.clues.push("ship_log");
  endTalk(st, "p1", doyun);
  const win = approach(s, g, st, "p1", doyun, "secret", 5);
  assert.equal(win.ok, true);
  assert.equal(win.secret, s.npcs.find((n) => n.id === doyun)!.secret.text);
  assert.throws(() => approach(s, g, st, "p1", doyun, "secret", 6), /이미/);
});

test("접근은 대화 잠금을 쓰지만 도와주기는 잠금과 무관하다", () => {
  const st = fresh();
  startTalk(s, g, st, "p1", doyun, 0);
  assert.throws(() => approach(s, g, st, "p2", doyun, "goal", 1), TalkLockedError);
  assert.equal(approach(s, g, st, "p2", doyun, "help", 1).ok, true);
  assert.throws(() => approach(s, g, st, "p1", doyun, "dance" as any, 2), /unknown approach/);
});

import { allocate } from "../src/core/executor.ts";

test("마을 경영: 배치한 일손만큼 효과가 적용되고 유지비가 나간다", () => {
  const st = fresh();
  const r = allocate(s, g, st, { mine: 2, guard: 1 }, () => 1); // 사건 없음
  assert.deepEqual(r.applied.map((a) => [a.id, a.count]), [["mine", 2], ["guard", 1]]);
  assert.equal(r.event, null);
  assert.equal(st.shared.heart_output, 2 * 6 - 2); // 채굴 2 + 유지비 -2
  assert.equal(st.shared.forest_health, 100 - 2 * 5 + 6 > 100 ? 100 : 100 - 2 * 5 + 6);
});

test("마을 경영: 일손 한도 초과, 모르는 행동, 음수는 거절한다", () => {
  const st = fresh();
  assert.throws(() => allocate(s, g, st, { mine: 4 }), /일손/);
  assert.throws(() => allocate(s, g, st, { dance: 1 }), /unknown action/);
  assert.throws(() => allocate(s, g, st, { mine: -1 }), /0 이상/);
  assert.throws(() => allocate(s, g, st, { mine: 1.5 }), /정수/);
  assert.equal(st.shared.heart_output, 0); // 거절되면 아무것도 바뀌지 않는다
});

test("마을 경영: 사건은 확률로 일어나고 숲 건강이 0이면 대체 결말로 끝난다", () => {
  const st = fresh();
  const r = allocate(s, g, st, {}, () => 0); // 첫 사건(정전) 발생
  assert.equal(r.event?.id, "blackout");
  assert.equal(st.shared.heart_output, 0); // 0 아래로 내려가지 않는다
  const st2 = fresh();
  st2.shared.forest_health = 4;
  const c = allocate(s, g, st2, { mine: 1 }, () => 1);
  assert.ok(c.collapse);
  assert.equal(st2.route, s.routes.find((x) => x.fallback)!.id);
});
