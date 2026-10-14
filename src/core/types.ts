export type Scalar = number | string | boolean;

export type Condition =
  | { kind: "trust"; npc: string; gte: number }
  | { kind: "clue"; id: string }
  | { kind: "var"; name: string; op: "eq" | "ne" | "gte" | "lte"; value: Scalar };

export type Effect =
  | { kind: "set"; var: string; value: Scalar }
  | { kind: "add"; var: string; delta: number }
  | { kind: "npc_status"; npc: string; status: string }
  | { kind: "trust"; npc: string; delta: number };

export interface Route {
  id: string;
  name: string;
  fallback?: boolean;
  requires: Condition[];
  effects: Effect[];
  epilogue_text_id: string;
}

export interface Npc {
  id: string;
  name: string;
  age?: number | null;
  role: string;
  location: string;
  personality: string[];
  goals: string[];
  fears: string[];
  secret: { text: string; revealed_by: { clue: string } | { trust_gte: number } };
  supports_routes: string[];
  opposes_routes: string[];
  initial_trust?: number;
  asset_tag: string;
  intro_text: string;
}

export interface Scenario {
  scenario_id: string;
  grammar_version: string;
  premise: string;
  locations: { id: string; name: string; asset_tag: string }[];
  npcs: Npc[];
  conflict: {
    question: string;
    clock: { var: string; start: number };
    hidden_axis: string;
    meeting: { day: number; tie_break_npc: string };
  };
  clues: { id: string; location: string; requires?: Condition[]; text_id: string }[];
  routes: Route[];
}

export type VarDef =
  | { type: "int"; min: number; max: number; init: number; scope: string }
  | { type: "enum"; values: string[]; init: string; scope: string }
  | { type: "bool"; init: boolean; scope: string };

export interface Grammar {
  grammar_version: string;
  state_vars: Record<string, VarDef>;
  per_player: { trust: { min: number; max: number; init: number } };
  effects: string[];
  conditions: string[];
  npc_statuses: string[];
  var_ops: string[];
  asset_tags: { locations: string[]; characters: string[] };
  sim?: Sim;
}

export interface Sim {
  labor_per_day: number;
  actions: { id: string; name: string; effects: Effect[] }[];
  /** 하루가 끝날 때마다 무조건 적용(유지비). */
  upkeep?: Effect[];
  collapse?: { var: string; op: "lte" | "gte"; value: number; text: string }[];
  events?: { id: string; chance: number; text: string; effects: Effect[] }[];
}

export interface PlayerState {
  trust: Record<string, number>;
  clues: string[];
  /** NPC별 신뢰도를 올린 대화 횟수. 상한을 넘기면 대화해도 신뢰도가 오르지 않는다. */
  talks?: Record<string, number>;
  /** 현재 있는 장소. 없으면(예전 세션) 첫 장소로 본다. */
  location?: string;
  /** NPC별로 이미 쓴 접근(goal/fear/secret/help). 같은 접근은 한 번만 효과가 있다. */
  topics?: Record<string, string[]>;
}

export interface GameState {
  shared: Record<string, Scalar>;
  npcStatus: Record<string, string>;
  players: Record<string, PlayerState>;
  route: string | null;
  /** NPC별 대화 잠금. 한 NPC와는 한 번에 한 플레이어만 대화한다. until은 만료 시각(ms). */
  locks?: Record<string, { player: string; until: number }>;
  /** 마을 회의 전에 각 플레이어가 정한 선택(플레이어 id → 루트 id). */
  votes?: Record<string, string>;
}

export type ScenarioTexts = Record<string, string>;
