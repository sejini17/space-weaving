import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import type { Condition, Effect, Grammar, Scalar, Scenario, ScenarioTexts, VarDef } from "./types.ts";

export interface Issue {
  code: string;
  path: string;
  message: string;
}

export interface ValidateOptions {
  /** 대사·후일담 본문. 주어지면 참조된 텍스트 id가 모두 있는지 확인한다. */
  texts?: ScenarioTexts;
  /** 이미 확정된 세계 사실. 죽은 NPC가 새 시나리오에 등장하면 모순이다. */
  worldFacts?: { deadNpcs?: string[] };
}

const root = new URL("../../schema/", import.meta.url);
const readJson = (name: string) => JSON.parse(readFileSync(new URL(name, root), "utf8"));

export const loadGrammar = (): Grammar => readJson("grammar.v0.1.json");

const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true });
const validateSchema = ajv.compile(readJson("scenario.schema.json"));

function checkValue(def: VarDef, v: Scalar, path: string, issues: Issue[]) {
  if (def.type === "int") {
    if (typeof v !== "number" || !Number.isInteger(v)) issues.push({ code: "bad_value", path, message: "정수가 필요하다" });
    else if (v < def.min || v > def.max) issues.push({ code: "out_of_range", path, message: `${def.min}~${def.max} 범위를 벗어났다: ${v}` });
  } else if (def.type === "enum") {
    if (typeof v !== "string" || !def.values.includes(v)) issues.push({ code: "bad_value", path, message: `허용 값이 아니다: ${String(v)}` });
  } else if (typeof v !== "boolean") {
    issues.push({ code: "bad_value", path, message: "true/false가 필요하다" });
  }
}

/** 정적 검사(검증 1겹): 스키마, 허용 목록, 참조 무결성, 세계 일관성. 코드만으로 판정한다. */
export function validateScenario(s: unknown, g: Grammar, opts: ValidateOptions = {}): { ok: boolean; issues: Issue[] } {
  const issues: Issue[] = [];
  if (!validateSchema(s)) {
    for (const e of validateSchema.errors ?? []) issues.push({ code: "schema", path: e.instancePath || "/", message: e.message ?? "스키마 위반" });
    return { ok: false, issues };
  }
  const sc = s as Scenario;
  const add = (code: string, path: string, message: string) => issues.push({ code, path, message });

  if (sc.grammar_version !== g.grammar_version) add("grammar_version", "/grammar_version", `문법 버전 불일치: ${sc.grammar_version}`);

  const unique = (label: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) add("duplicate_id", `/${label}`, `중복 id: ${id}`);
      seen.add(id);
    }
    return seen;
  };
  const locIds = unique("locations", sc.locations.map((l) => l.id));
  const npcIds = unique("npcs", sc.npcs.map((n) => n.id));
  const clueIds = unique("clues", sc.clues.map((c) => c.id));
  const routeIds = unique("routes", sc.routes.map((r) => r.id));

  sc.locations.forEach((l, i) => {
    if (!g.asset_tags.locations.includes(l.asset_tag)) add("bad_asset_tag", `/locations/${i}/asset_tag`, `허용되지 않은 에셋 태그: ${l.asset_tag}`);
  });

  const dead = new Set(opts.worldFacts?.deadNpcs ?? []);
  sc.npcs.forEach((n, i) => {
    const p = `/npcs/${i}`;
    if (!locIds.has(n.location)) add("unknown_ref", `${p}/location`, `없는 장소: ${n.location}`);
    if (!g.asset_tags.characters.includes(n.asset_tag)) add("bad_asset_tag", `${p}/asset_tag`, `허용되지 않은 에셋 태그: ${n.asset_tag}`);
    if (dead.has(n.id)) add("world_contradiction", p, `이미 죽은 NPC가 등장한다: ${n.id}`);
    if ("clue" in n.secret.revealed_by && !clueIds.has(n.secret.revealed_by.clue)) add("unknown_ref", `${p}/secret/revealed_by`, `없는 단서: ${n.secret.revealed_by.clue}`);
    for (const k of ["supports_routes", "opposes_routes"] as const)
      n[k].forEach((r) => !routeIds.has(r) && add("unknown_ref", `${p}/${k}`, `없는 루트: ${r}`));
  });

  const clock = g.state_vars[sc.conflict.clock.var];
  if (!clock || clock.type !== "int") add("bad_clock", "/conflict/clock/var", `시계 변수는 정수 변수여야 한다: ${sc.conflict.clock.var}`);
  else if (sc.conflict.clock.start > clock.max || sc.conflict.clock.start < clock.min) add("out_of_range", "/conflict/clock/start", `시계 시작값이 범위를 벗어났다: ${sc.conflict.clock.start}`);
  if (!npcIds.has(sc.conflict.meeting.tie_break_npc)) add("unknown_ref", "/conflict/meeting/tie_break_npc", `없는 NPC: ${sc.conflict.meeting.tie_break_npc}`);

  const checkCond = (c: Condition, path: string) => {
    if (!g.conditions.includes(c.kind)) add("unknown_condition", path, `허용되지 않은 조건: ${c.kind}`);
    if (c.kind === "trust") {
      if (!npcIds.has(c.npc)) add("unknown_ref", path, `없는 NPC: ${c.npc}`);
    } else if (c.kind === "clue") {
      if (!clueIds.has(c.id)) add("unknown_ref", path, `없는 단서: ${c.id}`);
    } else {
      const def = g.state_vars[c.name];
      if (!def) add("unknown_var", path, `허용되지 않은 변수: ${c.name}`);
      else {
        if (!g.var_ops.includes(c.op)) add("bad_op", path, `허용되지 않은 연산: ${c.op}`);
        if ((c.op === "gte" || c.op === "lte") && def.type !== "int") add("bad_op", path, `${c.op}는 정수 변수에만 쓴다: ${c.name}`);
        checkValue(def, c.value, path, issues);
      }
    }
  };
  const checkEffect = (e: Effect, path: string) => {
    if (!g.effects.includes(e.kind)) add("unknown_effect", path, `허용되지 않은 효과: ${e.kind}`);
    if (e.kind === "set" || e.kind === "add") {
      const def = g.state_vars[e.var];
      if (!def) return add("unknown_var", path, `허용되지 않은 변수: ${e.var}`);
      if (e.kind === "set") checkValue(def, e.value, path, issues);
      else if (def.type !== "int") add("bad_effect", path, `정수 변수에만 add를 쓴다: ${e.var}`);
    } else if (e.kind === "npc_status") {
      if (!npcIds.has(e.npc)) add("unknown_ref", path, `없는 NPC: ${e.npc}`);
      if (!g.npc_statuses.includes(e.status)) add("bad_value", path, `허용되지 않은 NPC 상태: ${e.status}`);
    } else if (!npcIds.has(e.npc)) add("unknown_ref", path, `없는 NPC: ${e.npc}`);
  };

  sc.clues.forEach((c, i) => {
    if (!locIds.has(c.location)) add("unknown_ref", `/clues/${i}/location`, `없는 장소: ${c.location}`);
    (c.requires ?? []).forEach((r, j) => checkCond(r, `/clues/${i}/requires/${j}`));
  });

  const fallbacks = sc.routes.filter((r) => r.fallback);
  if (fallbacks.length !== 1) add("fallback_count", "/routes", `대체 결말(fallback)은 정확히 1개여야 한다: ${fallbacks.length}개`);
  if (fallbacks[0] && fallbacks[0].requires.length > 0) add("fallback_requires", "/routes", "대체 결말은 조건이 없어야 한다");

  sc.routes.forEach((r, i) => {
    const p = `/routes/${i}`;
    r.requires.forEach((c, j) => checkCond(c, `${p}/requires/${j}`));
    r.effects.forEach((e, j) => checkEffect(e, `${p}/effects/${j}`));
    if (g.state_vars.ending_route && !r.effects.some((e) => e.kind === "set" && e.var === "ending_route" && e.value === r.id))
      add("ending_route_mismatch", `${p}/effects`, `루트 ${r.id}는 ending_route를 자기 id로 설정해야 한다`);
    if (!r.fallback) {
      if (!sc.npcs.some((n) => n.supports_routes.includes(r.id))) add("no_supporter", p, `루트 ${r.id}를 지지하는 NPC가 없다`);
      if (!sc.npcs.some((n) => n.opposes_routes.includes(r.id))) add("no_opposer", p, `루트 ${r.id}에 반대하는 NPC가 없다`);
    }
  });

  if (opts.texts) {
    const need = [...sc.npcs.map((n) => n.intro_text), ...sc.clues.map((c) => c.text_id), ...sc.routes.map((r) => r.epilogue_text_id)];
    for (const id of need) if (!(id in opts.texts)) add("missing_text", "/texts", `본문이 없는 텍스트 id: ${id}`);
  }
  return { ok: issues.length === 0, issues };
}
