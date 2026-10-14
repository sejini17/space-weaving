import { readdirSync, readFileSync } from "node:fs";
import type { Pool } from "../db/pool.ts";
import { loadGrammar, validateScenario } from "../core/validate.ts";
import { simulate } from "../core/simulate.ts";

const dir = new URL("../../scenarios/", import.meta.url);

export interface ExpandedScenario {
  /** 전개된 시나리오 id (기본은 base 그대로, 변형 k는 `<base>-s<k>`) */
  id: string;
  scenario: any;
  texts: Record<string, string>;
  /** 변형 번호(기본은 1) */
  variant: number;
}

/** 부분 병합 시 통째로 교체하는 키(합치면 스키마가 깨지는 객체). */
const REPLACE_KEYS = new Set(["revealed_by"]);

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 객체는 깊게 합치고, 배열과 스칼라는 덮어쓴다. */
function deepMerge(base: any, over: any): any {
  if (!isObj(base) || !isObj(over)) return structuredClone(over);
  const out: Record<string, any> = structuredClone(base);
  for (const [k, v] of Object.entries(over)) {
    out[k] = REPLACE_KEYS.has(k) || !isObj(v) || !isObj(out[k]) ? structuredClone(v) : deepMerge(out[k], v);
  }
  return out;
}

/** id로 찾은 배열 요소에 부분 객체를 병합한다. 없는 id면 오류. */
function patchById(list: any[], patches: Record<string, any> | undefined, label: string) {
  for (const [id, patch] of Object.entries(patches ?? {})) {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`변형이 없는 ${label}을(를) 고친다: ${id}`);
    list[i] = deepMerge(list[i], patch);
  }
}

/**
 * 번들 `{scenario, texts, variants?}`를 기본 시나리오와 변형들로 펼친다.
 * 변형 overlay: `{ premise?, conflict?(부분 병합), npcs?, clues?, routes?(id별 부분 객체), texts }`.
 * 변형 k(2부터)의 scenario_id는 `<base>-s<k>`. texts는 기본 texts 위에 덮어쓴다(새 키도 허용).
 */
export function expandBundle(raw: any): ExpandedScenario[] {
  const base = raw.scenario;
  const out: ExpandedScenario[] = [{ id: base.scenario_id, scenario: base, texts: raw.texts ?? {}, variant: 1 }];
  (raw.variants ?? []).forEach((ov: any, i: number) => {
    const k = i + 2;
    const sc = structuredClone(base);
    sc.scenario_id = `${base.scenario_id}-s${k}`;
    if (ov.premise !== undefined) sc.premise = ov.premise;
    if (ov.conflict) sc.conflict = deepMerge(sc.conflict, ov.conflict);
    patchById(sc.npcs, ov.npcs, "NPC");
    patchById(sc.clues, ov.clues, "단서");
    patchById(sc.routes, ov.routes, "루트");
    out.push({ id: sc.scenario_id, scenario: sc, texts: { ...(raw.texts ?? {}), ...(ov.texts ?? {}) }, variant: k });
  });
  return out;
}

/** scenarios 디렉터리의 번들 파일을 모두 읽어 전개한다. 읽기/전개에 실패한 파일은 log로 남기고 건너뛴다. */
export function loadExpandedBundles(log: (m: string) => void = () => {}): ExpandedScenario[] {
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const all: ExpandedScenario[] = [];
  for (const f of files) {
    try {
      all.push(...expandBundle(JSON.parse(readFileSync(new URL(f, dir), "utf8"))));
    } catch (e) {
      log(`[bundled] ${f} 전개 실패: ${(e as Error).message}`);
    }
  }
  return all;
}

/** scenarios/*.json({scenario, texts, variants?})을 전개·검증한 뒤, 아직 없는 시나리오만 PUBLISHED로 등록한다. LLM 호출 없음. */
export async function importBundled(pool: Pool, log: (m: string) => void = () => {}): Promise<string[]> {
  const g = loadGrammar();
  const added: string[] = [];
  for (const { id, scenario, texts } of loadExpandedBundles(log)) {
    try {
      const v = validateScenario(scenario, g, { texts });
      if (!v.ok) {
        log(`[bundled] ${id} 검증 실패: ${JSON.stringify(v.issues)}`);
        continue;
      }
      const simulation = simulate(scenario, g, { runs: 500, seed: 1 });
      if (!simulation.ok) {
        log(`[bundled] ${id} 시뮬레이션 실패: dead=${JSON.stringify(simulation.deadEnds)} dominant=${simulation.dominant}`);
        continue;
      }
      const report = { ...v, source: "hand-authored", simulation };
      const r = await pool.query(
        `insert into scenario_version (scenario_id, version, status, data, texts, validation_report, published_at)
         select $1, 1, 'PUBLISHED', $2, $3, $4, now()
         where not exists (select 1 from scenario_version where scenario_id = $1)
         returning id`,
        [id, scenario, texts, report],
      );
      if (r.rowCount) added.push(id);
    } catch (e) {
      log(`[bundled] ${id} 등록 실패: ${(e as Error).message}`);
    }
  }
  return added;
}
