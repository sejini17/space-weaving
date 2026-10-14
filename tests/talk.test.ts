import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createState, endTalk, startTalk, TalkLockedError, TALK_LOCK_MS } from "../src/core/executor.ts";
import { loadGrammar } from "../src/core/validate.ts";
import type { Scenario } from "../src/core/types.ts";

const g = loadGrammar();
const s: Scenario = JSON.parse(readFileSync(new URL("../samples/rael-heart-01.json", import.meta.url), "utf8"));
const fresh = () => createState(s, g, ["p1", "p2"]);
const doyun = "doyun"; // 비밀 조건: 단서 ship_log

test("한 NPC와는 한 번에 한 플레이어만 대화한다", () => {
  const st = fresh();
  startTalk(s, st, "p1", doyun, 0);
  assert.throws(() => startTalk(s, st, "p2", doyun, 1000), TalkLockedError);
  // 다른 NPC는 동시에 대화할 수 있다
  startTalk(s, st, "p2", s.npcs[1].id, 1000);
});

test("잠금은 만료되거나 해제되면 풀린다", () => {
  const st = fresh();
  startTalk(s, st, "p1", doyun, 0);
  startTalk(s, st, "p2", doyun, TALK_LOCK_MS + 1); // 만료
  assert.equal(st.locks![doyun].player, "p2");
  assert.equal(endTalk(st, "p1", doyun), false); // 쥔 사람만 풀 수 있다
  assert.equal(endTalk(st, "p2", doyun), true);
  assert.equal(endTalk(st, "p2", doyun), false);
  startTalk(s, st, "p1", doyun, 10);
});

test("같은 플레이어의 재대화는 잠금 시간만 갱신한다", () => {
  const st = fresh();
  startTalk(s, st, "p1", doyun, 0);
  startTalk(s, st, "p1", doyun, 5000);
  assert.equal(st.locks![doyun].until, 5000 + TALK_LOCK_MS);
});

test("비밀은 조건(단서)을 만족한 플레이어에게만 드러난다", () => {
  const st = fresh();
  assert.equal(startTalk(s, st, "p1", doyun, 0).secret, null);
  endTalk(st, "p1", doyun);
  st.players.p2.clues.push("ship_log");
  assert.equal(startTalk(s, st, "p2", doyun, 0).secret, s.npcs.find((n) => n.id === doyun)!.secret.text);
});

test("없는 NPC나 대화할 수 없는 NPC는 오류", () => {
  const st = fresh();
  assert.throws(() => startTalk(s, st, "p1", "nobody", 0), /unknown npc/);
  assert.throws(() => startTalk(s, st, "ghost", doyun, 0), /unknown player/);
  st.npcStatus[doyun] = "dead";
  assert.throws(() => startTalk(s, st, "p1", doyun, 0), /대화할 수 없는/);
});
