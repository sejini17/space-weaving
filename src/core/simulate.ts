import { collectClue, createState, meets, resolveMeeting, addTrust } from "./executor.ts";
import type { Condition, GameState, Grammar, Scenario } from "./types.ts";

/** 재현 가능한 난수 (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLAYER = "p1";

/** 단서가 요구하는 조건까지 따라가며 필요한 신뢰도와 단서 목록을 모은다. */
function needs(s: Scenario, conds: Condition[], trust: Record<string, number>, clues: Set<string>, seen = new Set<string>()) {
  for (const c of conds) {
    if (c.kind === "trust") trust[c.npc] = Math.max(trust[c.npc] ?? -100, c.gte);
    else if (c.kind === "clue" && !seen.has(c.id)) {
      seen.add(c.id);
      clues.add(c.id);
      needs(s, s.clues.find((x) => x.id === c.id)?.requires ?? [], trust, clues, seen);
    }
  }
}

export interface Reachability {
  route: string;
  reachable: boolean;
  witness?: { trust: Record<string, number>; clues: string[] };
}

/** 루트마다 그 조건을 채우는 플레이어를 직접 만들어 보고, 실제로 열리는지 확인한다. */
export function checkReachability(s: Scenario, g: Grammar): Reachability[] {
  return s.routes
    .filter((r) => !r.fallback)
    .map((r) => {
      const trust: Record<string, number> = {};
      const clues = new Set<string>();
      needs(s, r.requires, trust, clues);
      const st = createState(s, g, [PLAYER]);
      for (const [npc, v] of Object.entries(trust)) addTrust(g, st, PLAYER, npc, v - st.players[PLAYER].trust[npc]);
      for (let pass = 0; pass < s.clues.length; pass++) for (const c of clues) collectClue(s, st, PLAYER, c);
      const reachable = meets(r.requires, st, PLAYER);
      return { route: r.id, reachable, witness: reachable ? { trust, clues: [...clues] } : undefined };
    });
}

export interface SimulationReport {
  runs: number;
  seed: number;
  counts: Record<string, number>;
  shares: Record<string, number>;
  reachability: Reachability[];
  deadEnds: string[];
  /** 한 루트가 무작위 플레이 결과의 이 비율 이상이면 독점으로 본다. */
  dominant: string | null;
  ok: boolean;
}

const DOMINANCE = 0.9;

/**
 * 시뮬레이션(검증 2겹). 1) 루트별 도달 가능성, 2) 무작위 가상 플레이어 다수 실행으로 결과 분포를 본다.
 * 신뢰도는 어떤 값이든 얻을 수 있다고 가정한다(신뢰도를 올리는 행동은 아직 시나리오 데이터에 없다).
 */
export function simulate(s: Scenario, g: Grammar, opts: { runs?: number; seed?: number } = {}): SimulationReport {
  const runs = opts.runs ?? 500;
  const seed = opts.seed ?? 1;
  const rand = rng(seed);
  const counts: Record<string, number> = Object.fromEntries(s.routes.map((r) => [r.id, 0]));

  for (let i = 0; i < runs; i++) {
    const st: GameState = createState(s, g, [PLAYER]);
    for (const n of s.npcs) {
      const hi = g.per_player.trust.max;
      const lo = st.players[PLAYER].trust[n.id];
      addTrust(g, st, PLAYER, n.id, Math.floor(rand() * (hi - lo + 1)));
    }
    for (let pass = 0; pass < s.clues.length; pass++)
      for (const c of s.clues) if (rand() < 0.5) collectClue(s, st, PLAYER, c.id);
    const choice = s.routes[Math.floor(rand() * s.routes.length)].id;
    counts[resolveMeeting(s, g, st, { [PLAYER]: choice }).route.id]++;
  }

  const shares = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v / runs]));
  const reachability = checkReachability(s, g);
  const deadEnds = reachability.filter((r) => !r.reachable).map((r) => r.route);
  const dominant = Object.entries(shares).find(([, v]) => v >= DOMINANCE)?.[0] ?? null;
  return { runs, seed, counts, shares, reachability, deadEnds, dominant, ok: deadEnds.length === 0 && dominant === null };
}
