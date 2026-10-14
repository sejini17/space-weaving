import { readdirSync, readFileSync } from "node:fs";
import type { Pool } from "../db/pool.ts";
import { loadGrammar, validateScenario } from "../core/validate.ts";
import { simulate } from "../core/simulate.ts";

const dir = new URL("../../scenarios/", import.meta.url);

/** scenarios/*.json({scenario, texts})을 검증한 뒤, 아직 없는 시나리오만 PUBLISHED로 등록한다. LLM 호출 없음. */
export async function importBundled(pool: Pool, log: (m: string) => void = () => {}): Promise<string[]> {
  const g = loadGrammar();
  const added: string[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return added;
  }
  for (const f of files) {
    const { scenario, texts } = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    const v = validateScenario(scenario, g, { texts });
    if (!v.ok) {
      log(`[bundled] ${f} 검증 실패: ${JSON.stringify(v.issues)}`);
      continue;
    }
    const report = { ...v, source: "hand-authored", simulation: simulate(scenario, g, { runs: 500, seed: 1 }) };
    const r = await pool.query(
      `insert into scenario_version (scenario_id, version, status, data, texts, validation_report, published_at)
       select $1, 1, 'PUBLISHED', $2, $3, $4, now()
       where not exists (select 1 from scenario_version where scenario_id = $1)
       returning id`,
      [scenario.scenario_id, scenario, texts, report],
    );
    if (r.rowCount) added.push(scenario.scenario_id);
  }
  return added;
}
