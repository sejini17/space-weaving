import type { Condition, Effect, GameState, Grammar, Route, Scalar, Scenario } from "./types.ts";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function createState(s: Scenario, g: Grammar, playerIds: string[]): GameState {
  const shared: Record<string, Scalar> = {};
  for (const [name, def] of Object.entries(g.state_vars)) shared[name] = def.init;
  shared[s.conflict.clock.var] = s.conflict.clock.start;
  const players: GameState["players"] = {};
  for (const pid of playerIds) {
    const trust: Record<string, number> = {};
    for (const n of s.npcs) trust[n.id] = n.initial_trust ?? g.per_player.trust.init;
    players[pid] = { trust, clues: [], location: s.locations[0].id };
  }
  const npcStatus = Object.fromEntries(s.npcs.map((n) => [n.id, "alive"]));
  return { shared, npcStatus, players, route: null };
}

function player(st: GameState, pid: string) {
  const p = st.players[pid];
  if (!p) throw new Error(`unknown player: ${pid}`);
  return p;
}

export function evalCondition(c: Condition, st: GameState, pid: string): boolean {
  const p = player(st, pid);
  switch (c.kind) {
    case "trust":
      return (p.trust[c.npc] ?? 0) >= c.gte;
    case "clue":
      return p.clues.includes(c.id);
    case "var": {
      const v = st.shared[c.name];
      if (v === undefined) throw new Error(`unknown var: ${c.name}`);
      if (c.op === "eq") return v === c.value;
      if (c.op === "ne") return v !== c.value;
      if (typeof v !== "number" || typeof c.value !== "number") return false;
      return c.op === "gte" ? v >= c.value : v <= c.value;
    }
  }
}

export const meets = (conds: Condition[] | undefined, st: GameState, pid: string) =>
  (conds ?? []).every((c) => evalCondition(c, st, pid));

export function addTrust(g: Grammar, st: GameState, pid: string, npc: string, delta: number) {
  const p = player(st, pid);
  if (!(npc in p.trust)) throw new Error(`unknown npc: ${npc}`);
  p.trust[npc] = clamp(p.trust[npc] + delta, g.per_player.trust.min, g.per_player.trust.max);
}

/** 단서 획득. 위치 조건(requires)을 만족해야 얻을 수 있고, 이미 가진 단서는 false. */
export function collectClue(s: Scenario, st: GameState, pid: string, clueId: string): boolean {
  const clue = s.clues.find((c) => c.id === clueId);
  if (!clue) throw new Error(`unknown clue: ${clueId}`);
  const p = player(st, pid);
  if (p.clues.includes(clueId) || !meets(clue.requires, st, pid)) return false;
  p.clues.push(clueId);
  return true;
}

export function applyEffect(g: Grammar, st: GameState, e: Effect) {
  switch (e.kind) {
    case "set": {
      const def = g.state_vars[e.var];
      if (!def) throw new Error(`unknown var: ${e.var}`);
      st.shared[e.var] = def.type === "int" ? clamp(Number(e.value), def.min, def.max) : e.value;
      return;
    }
    case "add": {
      const def = g.state_vars[e.var];
      if (!def || def.type !== "int") throw new Error(`cannot add to var: ${e.var}`);
      st.shared[e.var] = clamp(Number(st.shared[e.var]) + e.delta, def.min, def.max);
      return;
    }
    case "npc_status":
      if (!(e.npc in st.npcStatus)) throw new Error(`unknown npc: ${e.npc}`);
      st.npcStatus[e.npc] = e.status;
      return;
    case "trust":
      for (const pid of Object.keys(st.players)) addTrust(g, st, pid, e.npc, e.delta);
      return;
  }
}

export interface MeetingResult {
  route: Route;
  state: GameState;
  /** 조건을 만족해 표를 얻은 선택. 비어 있으면 대체 결말이 적용된다. */
  eligible: { player: string; route: string }[];
}

/**
 * 마을 회의 확정. 각 플레이어의 선택 중 조건을 만족한 것만 유효표가 된다.
 * 최다 득표 루트가 이기고, 동률이면 tie_break_npc의 신뢰도가 가장 높은 쪽을 고른다.
 * 유효표가 없으면 fallback 루트가 적용된다. 입력 상태는 바꾸지 않고 새 상태를 돌려준다.
 */
export function resolveMeeting(
  s: Scenario,
  g: Grammar,
  st: GameState,
  choices: Record<string, string>,
): MeetingResult {
  if (st.route) throw new Error(`meeting already resolved: ${st.route}`);
  const eligible: MeetingResult["eligible"] = [];
  for (const [pid, rid] of Object.entries(choices)) {
    const r = s.routes.find((x) => x.id === rid);
    if (r && !r.fallback && meets(r.requires, st, pid)) eligible.push({ player: pid, route: rid });
  }

  let winner: Route | undefined;
  if (eligible.length > 0) {
    const votes = new Map<string, number>();
    for (const e of eligible) votes.set(e.route, (votes.get(e.route) ?? 0) + 1);
    const top = Math.max(...votes.values());
    const tied = s.routes.filter((r) => votes.get(r.id) === top);
    const elderTrust = (rid: string) =>
      Math.max(...eligible.filter((e) => e.route === rid).map((e) => player(st, e.player).trust[s.conflict.meeting.tie_break_npc] ?? 0));
    winner = tied.reduce((best, r) => (elderTrust(r.id) > elderTrust(best.id) ? r : best));
  } else {
    winner = s.routes.find((r) => r.fallback);
  }
  if (!winner) throw new Error("scenario has no fallback route");

  const next = structuredClone(st);
  for (const e of winner.effects) applyEffect(g, next, e);
  next.route = winner.id;
  return { route: winner, state: next, eligible };
}

export const TALK_LOCK_MS = 60_000;
/** 대화 한 번에 오르는 신뢰도와, 신뢰도가 오르는 대화의 플레이어·NPC별 상한(최대 +30). */
export const TALK_TRUST_GAIN = 5;
export const TALK_TRUST_MAX_TALKS = 6;

/** 신뢰도에 따른 소개 문구 변형 문턱. 변형 본문은 `<intro_text>.warm`, `<intro_text>.close` id로 두고, 없으면 기본 문구를 쓴다. */
export const INTRO_VARIANTS = [
  { suffix: ".close", trust: 50 },
  { suffix: ".warm", trust: 25 },
] as const;

export function introFor(texts: Record<string, string>, introId: string, trust: number): string | null {
  for (const v of INTRO_VARIANTS) if (trust >= v.trust && texts[introId + v.suffix]) return texts[introId + v.suffix];
  return texts[introId] ?? null;
}

export class TalkLockedError extends Error {
  npc: string;
  holder: string;
  constructor(npc: string, holder: string) {
    super(`${npc}은(는) 다른 플레이어(${holder})와 대화 중이다`);
    this.npc = npc;
    this.holder = holder;
  }
}

export interface TalkResult {
  npc: string;
  /** 비밀이 드러나는 조건(신뢰도 또는 단서)을 만족했을 때만 채워진다. */
  secret: string | null;
  /** 이번 대화로 오른 신뢰도(상한을 넘겼으면 0)와 현재 신뢰도. */
  gained: number;
  trust: number;
}

/**
 * NPC와 대화를 시작한다. 같은 NPC를 다른 플레이어가 잡고 있으면(만료 전) TalkLockedError.
 * 같은 플레이어가 다시 시작하면 잠금 시간이 갱신된다. 대화할 때마다 신뢰도가 오른다(상한 있음). 죽거나 떠난 NPC와는 대화할 수 없다.
 */
export function startTalk(s: Scenario, g: Grammar, st: GameState, pid: string, npcId: string, now: number): TalkResult {
  const npc = s.npcs.find((n) => n.id === npcId);
  if (!npc) throw new Error(`unknown npc: ${npcId}`);
  const p = player(st, pid);
  if (st.npcStatus[npcId] !== "alive") throw new Error(`${npcId}은(는) 대화할 수 없는 상태다: ${st.npcStatus[npcId]}`);
  const lock = st.locks?.[npcId];
  if (lock && lock.player !== pid && lock.until > now) throw new TalkLockedError(npcId, lock.player);
  (st.locks ??= {})[npcId] = { player: pid, until: now + TALK_LOCK_MS };
  const talks = (p.talks ??= {});
  let gained = 0;
  if ((talks[npcId] ?? 0) < TALK_TRUST_MAX_TALKS) {
    const before = p.trust[npcId] ?? 0;
    addTrust(g, st, pid, npcId, TALK_TRUST_GAIN);
    gained = p.trust[npcId] - before;
    talks[npcId] = (talks[npcId] ?? 0) + 1;
  }
  const by = npc.secret.revealed_by;
  const open = "clue" in by ? p.clues.includes(by.clue) : (p.trust[npcId] ?? 0) >= by.trust_gte;
  return { npc: npcId, secret: open ? npc.secret.text : null, gained, trust: p.trust[npcId] ?? 0 };
}

/** 대화를 끝내고 잠금을 푼다. 잠금을 쥔 플레이어만 풀 수 있고, 잠금이 없으면 false. */
export function endTalk(st: GameState, pid: string, npcId: string): boolean {
  const lock = st.locks?.[npcId];
  if (!lock || lock.player !== pid) return false;
  delete st.locks![npcId];
  return true;
}

export const locationOf = (s: Scenario, st: GameState, pid: string) => player(st, pid).location ?? s.locations[0].id;

export function moveTo(s: Scenario, st: GameState, pid: string, loc: string) {
  if (!s.locations.some((l) => l.id === loc)) throw new Error(`unknown location: ${loc}`);
  player(st, pid).location = loc;
}

/** 플레이어가 그 장소에 있어야 한다. 아니면 오류. */
export function requireAt(s: Scenario, st: GameState, pid: string, loc: string, what: string) {
  const here = locationOf(s, st, pid);
  if (here !== loc) {
    const name = (id: string) => s.locations.find((l) => l.id === id)?.name ?? id;
    throw new Error(`${what}은(는) ${name(loc)}에 가야 할 수 있다 (지금은 ${name(here)})`);
  }
}

/** 투표. 대체 결말은 고를 수 없다. 같은 플레이어가 다시 투표하면 바뀐다. */
export function castVote(s: Scenario, st: GameState, pid: string, routeId: string) {
  player(st, pid);
  const r = s.routes.find((x) => x.id === routeId);
  if (!r || r.fallback) throw new Error(`고를 수 없는 선택: ${routeId}`);
  (st.votes ??= {})[pid] = routeId;
}

/**
 * 행동 하나가 하루를 쓴다. 시계 변수가 0이 되면 시간 초과로 회의가 자동으로 열린다(저장된 투표가 없으면 대체 결말).
 * 시간 초과가 아니면 null.
 */
export function spendDay(s: Scenario, g: Grammar, st: GameState): MeetingResult | null {
  if (st.route) return null;
  const v = s.conflict.clock.var;
  const def = g.state_vars[v];
  if (!def || def.type !== "int") return null;
  st.shared[v] = clamp(Number(st.shared[v]) - 1, def.min, def.max);
  if (Number(st.shared[v]) > def.min) return null;
  return resolveMeeting(s, g, st, st.votes ?? {});
}

export type ApproachKind = "goal" | "fear" | "secret" | "help";
export const APPROACH_KINDS: ApproachKind[] = ["goal", "fear", "secret", "help"];
/** 접근별 신뢰도 변화. 비밀 캐묻기는 조건이 안 되면 SECRET_FAIL_TRUST만큼 깎인다. */
export const APPROACH_GAIN: Record<ApproachKind, number> = { goal: 8, fear: 8, secret: 10, help: 10 };
export const SECRET_FAIL_TRUST = -5;
/** 접근이 쓰는 날수. 도와주기는 이틀이 든다. */
export const APPROACH_DAYS: Record<ApproachKind, number> = { goal: 1, fear: 1, secret: 1, help: 2 };

export interface ApproachResult {
  npc: string;
  kind: ApproachKind;
  /** secret이 아니면 항상 true. 비밀 캐묻기가 조건을 채웠을 때만 true. */
  ok: boolean;
  delta: number;
  trust: number;
  secret: string | null;
}

/**
 * 대화 주제 고르기: goal(목표에 공감), fear(두려움을 달램), secret(비밀을 캐묻는다), help(도와주기).
 * 같은 접근은 NPC마다 한 번만 효과가 있고, 비밀 캐묻기만 실패하면 신뢰도가 깎이며 다시 시도할 수 있다.
 * help를 뺀 접근은 대화 잠금을 쓴다(다른 플레이어가 대화 중이면 TalkLockedError).
 */
export function approach(s: Scenario, g: Grammar, st: GameState, pid: string, npcId: string, kind: ApproachKind, now: number): ApproachResult {
  if (!APPROACH_KINDS.includes(kind)) throw new Error(`unknown approach: ${kind}`);
  const npc = s.npcs.find((n) => n.id === npcId);
  if (!npc) throw new Error(`unknown npc: ${npcId}`);
  const p = player(st, pid);
  if (st.npcStatus[npcId] !== "alive") throw new Error(`${npcId}은(는) 대화할 수 없는 상태다: ${st.npcStatus[npcId]}`);
  const used = (p.topics ??= {});
  if ((used[npcId] ?? []).includes(kind)) throw new Error("이미 해 본 이야기다");
  if (kind !== "help") {
    const lock = st.locks?.[npcId];
    if (lock && lock.player !== pid && lock.until > now) throw new TalkLockedError(npcId, lock.player);
    (st.locks ??= {})[npcId] = { player: pid, until: now + TALK_LOCK_MS };
  }
  const before = p.trust[npcId] ?? 0;
  let ok = true;
  let secret: string | null = null;
  if (kind === "secret") {
    const by = npc.secret.revealed_by;
    ok = "clue" in by ? p.clues.includes(by.clue) : before >= by.trust_gte;
    if (ok) secret = npc.secret.text;
    addTrust(g, st, pid, npcId, ok ? APPROACH_GAIN.secret : SECRET_FAIL_TRUST);
  } else {
    addTrust(g, st, pid, npcId, APPROACH_GAIN[kind]);
  }
  if (ok) (used[npcId] ??= []).push(kind);
  return { npc: npcId, kind, ok, delta: (p.trust[npcId] ?? 0) - before, trust: p.trust[npcId] ?? 0, secret };
}

export interface AllocateResult {
  applied: { id: string; name: string; count: number }[];
  /** 이번 하루에 일어난 사건(없으면 null). */
  event: { id: string; text: string } | null;
  /** 붕괴 조건에 걸리면 대체 결말로 끝난 결과가 들어 있다. */
  collapse: { text: string; meeting: MeetingResult } | null;
}

/**
 * 마을 경영: 일손(labor_per_day)을 행동에 나눠 배치한다. 배치한 만큼 효과가 적용되고 유지비가 나가며,
 * 확률로 사건이 일어난다. 붕괴 조건(예: 숲 건강 0)이 맞으면 즉시 대체 결말. 하루를 쓰는 건 호출한 쪽이 한다.
 * 일손은 남겨도 되지만 넘길 수 없다.
 */
export function allocate(s: Scenario, g: Grammar, st: GameState, plan: Record<string, number>, rand: () => number = Math.random): AllocateResult {
  const sim = g.sim;
  if (!sim) throw new Error("이 문법에는 마을 경영 규칙이 없다");
  if (typeof plan !== "object" || plan === null) throw new Error("plan이 필요하다");
  let total = 0;
  const applied: AllocateResult["applied"] = [];
  for (const [id, raw] of Object.entries(plan)) {
    const action = sim.actions.find((a) => a.id === id);
    if (!action) throw new Error(`unknown action: ${id}`);
    if (!Number.isInteger(raw) || raw < 0) throw new Error(`${id}의 일손은 0 이상의 정수여야 한다`);
    total += raw;
    if (raw > 0) applied.push({ id, name: action.name, count: raw });
  }
  if (total > sim.labor_per_day) throw new Error(`일손은 하루에 ${sim.labor_per_day}명까지다 (요청 ${total})`);
  if (st.route) throw new Error(`이미 결말이 확정되었다: ${st.route}`);
  for (const a of applied) {
    const action = sim.actions.find((x) => x.id === a.id)!;
    for (let i = 0; i < a.count; i++) for (const e of action.effects) applyEffect(g, st, e);
  }
  for (const e of sim.upkeep ?? []) applyEffect(g, st, e);
  let event: AllocateResult["event"] = null;
  for (const ev of sim.events ?? []) {
    if (rand() < ev.chance) {
      for (const e of ev.effects) applyEffect(g, st, e);
      event = { id: ev.id, text: ev.text };
      break;
    }
  }
  let collapse: AllocateResult["collapse"] = null;
  for (const c of sim.collapse ?? []) {
    const v = Number(st.shared[c.var]);
    if (c.op === "lte" ? v <= c.value : v >= c.value) {
      const meeting = resolveMeeting(s, g, st, {}); // 투표 없이: 대체 결말
      Object.assign(st, meeting.state);
      collapse = { text: c.text, meeting };
      break;
    }
  }
  return { applied, event, collapse };
}
