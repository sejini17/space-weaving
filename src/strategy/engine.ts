export type ResKey = "food" | "energy" | "ore";
export type Delta = Partial<Record<ResKey | "pop", number>>;

export interface BuildingDef {
  name: string;
  icon: string;
  desc: string;
  cost: Partial<Record<ResKey, number>>;
  produce?: Partial<Record<ResKey, number>>;
  upkeep_energy?: number;
  housing?: number;
  defense?: number;
  max?: number;
}
export interface ChoiceDef { label: string; effects: Delta; text: string }
export interface EventDef { id: string; name: string; text: string; weight?: number; effects?: Delta; turn?: number; choices?: ChoiceDef[] }
export interface WaveDef { turn: number; name: string; strength: number }
export interface StrategyScenario {
  scenario_id: string;
  title: string;
  premise: string;
  turns: number;
  ap_per_turn: number;
  base_housing: number;
  growth_food_ratio: number;
  event_chance: number;
  start: { food: number; energy: number; ore: number; pop: number };
  start_buildings: Record<string, number>;
  buildings: Record<string, BuildingDef>;
  scavenge: { ore: [number, number]; food: [number, number]; loss_chance: number };
  barricade: { cost_ore: number; defense: number };
  win_min_pop: number;
  events: EventDef[];
  waves: WaveDef[];
}

export interface GameState {
  turn: number;
  ap: number;
  res: Record<ResKey, number>;
  pop: number;
  buildings: Record<string, number>;
  barricade: number;
  rng: number;
  pending: string | null;
  usedEvents: string[];
  report: string[];
  status: "playing" | "won" | "lost";
  ending: { title: string; text: string; score: number } | null;
}

export class RuleError extends Error {}

function next(state: GameState): number {
  state.rng = (state.rng + 0x6d2b79f5) | 0;
  let t = state.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (state: GameState, [lo, hi]: [number, number]) => lo + Math.floor(next(state) * (hi - lo + 1));

export function housing(s: StrategyScenario, st: GameState): number {
  let h = s.base_housing;
  for (const [id, n] of Object.entries(st.buildings)) h += (s.buildings[id]?.housing ?? 0) * n;
  return h;
}
export function defenseOf(s: StrategyScenario, st: GameState, powered: boolean): number {
  let d = st.barricade;
  if (powered) for (const [id, n] of Object.entries(st.buildings)) d += (s.buildings[id]?.defense ?? 0) * n;
  return d;
}
export function nextWave(s: StrategyScenario, st: GameState): WaveDef | null {
  return s.waves.find((w) => w.turn >= st.turn) ?? null;
}

export function newGame(s: StrategyScenario, seed: number): GameState {
  return {
    turn: 1, ap: s.ap_per_turn, res: { food: s.start.food, energy: s.start.energy, ore: s.start.ore }, pop: s.start.pop,
    buildings: { ...s.start_buildings }, barricade: 0, rng: seed | 0, pending: null, usedEvents: [], report: ["정착지 운영을 시작한다."],
    status: "playing", ending: null,
  };
}

function apply(st: GameState, d: Delta, out: string[]) {
  const names: Record<string, string> = { food: "식량", energy: "에너지", ore: "광석", pop: "인구" };
  for (const [k, v] of Object.entries(d) as [keyof Delta, number][]) {
    if (!v) continue;
    if (k === "pop") st.pop = Math.max(0, st.pop + v);
    else st.res[k] = Math.max(0, st.res[k] + v);
    out.push(`${names[k]} ${v > 0 ? "+" : ""}${v}`);
  }
}

function requirePlaying(st: GameState) {
  if (st.status !== "playing") throw new RuleError("이미 끝난 게임이다");
  if (st.pending) throw new RuleError("먼저 결정이 필요한 사건에 답해야 한다");
}
function spendAp(st: GameState) {
  if (st.ap < 1) throw new RuleError("행동력이 없다. 턴을 끝내라");
  st.ap -= 1;
}

export function build(s: StrategyScenario, st: GameState, id: string) {
  requirePlaying(st);
  const def = s.buildings[id];
  if (!def) throw new RuleError("없는 건물");
  if (def.max !== undefined && (st.buildings[id] ?? 0) >= def.max) throw new RuleError(`${def.name}은(는) 최대 ${def.max}개까지다`);
  for (const [k, v] of Object.entries(def.cost) as [ResKey, number][]) if (st.res[k] < v) throw new RuleError(`${k === "ore" ? "광석" : k === "energy" ? "에너지" : "식량"}이 부족하다`);
  spendAp(st);
  for (const [k, v] of Object.entries(def.cost) as [ResKey, number][]) st.res[k] -= v;
  st.buildings[id] = (st.buildings[id] ?? 0) + 1;
  return { text: `${def.name}을(를) 지었다.` };
}

export function scavenge(s: StrategyScenario, st: GameState) {
  requirePlaying(st);
  spendAp(st);
  const ore = between(st, s.scavenge.ore);
  const food = between(st, s.scavenge.food);
  const parts: string[] = [];
  apply(st, { ore, food }, parts);
  let text = `정찰대가 돌아왔다: ${parts.join(", ")}.`;
  if (next(st) < s.scavenge.loss_chance && st.pop > 1) {
    st.pop -= 1;
    text += " 하지만 대원 한 명이 돌아오지 못했다 (인구 -1).";
  }
  return { text };
}

export function fortify(s: StrategyScenario, st: GameState) {
  requirePlaying(st);
  if (st.res.ore < s.barricade.cost_ore) throw new RuleError("광석이 부족하다");
  spendAp(st);
  st.res.ore -= s.barricade.cost_ore;
  st.barricade += s.barricade.defense;
  return { text: `바리케이드를 쌓았다. 다음 습격에 한해 방어력 +${s.barricade.defense}.` };
}

export function choose(s: StrategyScenario, st: GameState, index: number) {
  if (st.status !== "playing") throw new RuleError("이미 끝난 게임이다");
  const ev = s.events.find((e) => e.id === st.pending);
  if (!ev?.choices) throw new RuleError("결정할 사건이 없다");
  const c = ev.choices[index];
  if (!c) throw new RuleError("없는 선택지");
  const parts: string[] = [];
  apply(st, c.effects, parts);
  st.pending = null;
  return { text: `${c.text}${parts.length ? ` (${parts.join(", ")})` : ""}` };
}

function finish(s: StrategyScenario, st: GameState, won: boolean, why: string) {
  st.status = won ? "won" : "lost";
  const score = st.pop * 10 + st.res.food + st.res.energy + st.res.ore + Object.values(st.buildings).reduce((a, b) => a + b, 0) * 2;
  let title = "정착지 붕괴";
  if (won) title = st.pop >= s.start.pop + 8 ? "번영하는 식민지" : st.pop >= s.win_min_pop + 3 ? "굳건한 정착지" : "가까스로 살아남은 정착지";
  st.ending = { title, text: why, score: won ? score : Math.floor(score / 2) };
}

export function endTurn(s: StrategyScenario, st: GameState) {
  requirePlaying(st);
  const log: string[] = [];

  // 생산·유지비. 에너지가 모자라면 유지비 건물(광산, 포탑)이 이번 턴 멈춘다.
  let eProd = 0, upkeep = 0;
  for (const [id, n] of Object.entries(st.buildings)) {
    eProd += (s.buildings[id]?.produce?.energy ?? 0) * n;
    upkeep += (s.buildings[id]?.upkeep_energy ?? 0) * n;
  }
  const powered = st.res.energy + eProd - upkeep >= 0;
  const prod: Record<ResKey, number> = { food: 0, energy: eProd, ore: 0 };
  for (const [id, n] of Object.entries(st.buildings)) {
    const d = s.buildings[id];
    if (!d?.produce) continue;
    if (d.upkeep_energy && !powered) continue;
    prod.food += (d.produce.food ?? 0) * n;
    prod.ore += (d.produce.ore ?? 0) * n;
  }
  st.res.food += prod.food;
  st.res.ore += prod.ore;
  st.res.energy = Math.max(0, st.res.energy + eProd - upkeep);
  log.push(`생산: 식량 +${prod.food}, 에너지 +${eProd - upkeep}, 광석 +${prod.ore}`);
  if (!powered) log.push("정전! 에너지가 모자라 광산과 포탑이 멈췄다.");

  // 식량 소비와 인구 변동.
  st.res.food -= st.pop;
  if (st.res.food < 0) {
    const lost = Math.min(st.pop, Math.ceil(-st.res.food / 2));
    st.res.food = 0;
    st.pop -= lost;
    log.push(`식량 부족으로 ${lost}명이 쓰러졌다.`);
  } else if (st.res.food >= st.pop * s.growth_food_ratio && st.pop < housing(s, st) && st.pop > 0) {
    st.pop += 1;
    log.push("식량이 넉넉해 새 식구가 늘었다 (인구 +1).");
  }

  // 사건: 정해진 턴의 결정 사건이 우선, 없으면 무작위.
  const scheduled = s.events.find((e) => e.turn === st.turn && !st.usedEvents.includes(e.id));
  if (scheduled) {
    st.usedEvents.push(scheduled.id);
    log.push(`[사건] ${scheduled.name}: ${scheduled.text}`);
    st.pending = scheduled.id;
  } else if (next(st) < s.event_chance) {
    const pool = s.events.filter((e) => e.turn === undefined && !e.choices && (e.weight ?? 1) > 0);
    const total = pool.reduce((a, e) => a + (e.weight ?? 1), 0);
    let r = next(st) * total;
    const ev = pool.find((e) => (r -= e.weight ?? 1) < 0) ?? pool[0];
    if (ev) {
      const parts: string[] = [];
      apply(st, ev.effects ?? {}, parts);
      log.push(`[사건] ${ev.name}: ${ev.text}${parts.length ? ` (${parts.join(", ")})` : ""}`);
    }
  }

  // 습격.
  const wave = s.waves.find((w) => w.turn === st.turn);
  if (wave) {
    const def = defenseOf(s, st, powered);
    const deficit = Math.max(0, wave.strength - def);
    if (deficit === 0) log.push(`[습격] ${wave.name} 격퇴! (방어 ${def} ≥ 강도 ${wave.strength})`);
    else {
      const lost = Math.min(st.pop, Math.ceil(deficit / 3));
      st.pop -= lost;
      const ids = Object.entries(st.buildings).filter(([, n]) => n > 0).map(([id]) => id);
      let razed = "";
      if (ids.length) {
        const id = ids[Math.floor(next(st) * ids.length)];
        st.buildings[id] -= 1;
        razed = ` ${s.buildings[id].name} 하나가 파괴됐다.`;
      }
      log.push(`[습격] ${wave.name}! 방어 ${def} < 강도 ${wave.strength}: 인구 -${lost}.${razed}`);
    }
    st.barricade = 0;
  }

  st.report = log;
  if (st.pop <= 0) return finish(s, st, false, "마지막 주민이 사라졌다. 정착지는 침묵에 잠겼다.");
  st.turn += 1;
  st.ap = s.ap_per_turn;
  if (st.turn > s.turns) {
    if (st.pop >= s.win_min_pop) finish(s, st, true, `${s.turns}턴을 버텨 구조선이 도착했다. 생존자 ${st.pop}명.`);
    else finish(s, st, false, `구조선이 도착했지만 생존자(${st.pop}명)가 너무 적어 정착지를 유지할 수 없다.`);
  }
}

export function validateScenario(s: StrategyScenario): string[] {
  const errs: string[] = [];
  for (const id of Object.keys(s.start_buildings)) if (!s.buildings[id]) errs.push(`start_buildings에 없는 건물: ${id}`);
  for (const e of s.events) if (e.choices && e.turn === undefined) errs.push(`결정 사건 ${e.id}에 turn이 필요하다`);
  for (const w of s.waves) if (w.turn < 1 || w.turn > s.turns) errs.push(`습격 턴 범위 밖: ${w.name}`);
  if (s.start.pop < 1) errs.push("시작 인구가 1 이상이어야 한다");
  return errs;
}
