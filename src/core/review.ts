import type { Grammar, Scenario, ScenarioTexts } from "./types.ts";

export const DIMENSIONS = ["conflict_clarity", "stakes", "npc_depth", "epilogue", "novelty"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export interface Review {
  scores: Record<Dimension, number>;
  /** 항목별 점수의 평균(0~1). 모델이 준 값이 아니라 코드가 계산한다. */
  overall: number;
  notes: string[];
  reviewer: string;
}

export interface ExistingScenario {
  scenario_id: string;
  premise: string;
  epilogues: string[];
}

export const overallScore = (scores: Record<Dimension, number>) =>
  Math.round((DIMENSIONS.reduce((a, d) => a + scores[d], 0) / DIMENSIONS.length) * 100) / 100;

/** 모델이나 규칙 심사기가 돌려준 값을 검사하고 overall을 계산해 붙인다. 형식이 틀리면 예외. */
export function normalizeReview(raw: any, reviewer: string): Review {
  const scores = {} as Record<Dimension, number>;
  for (const d of DIMENSIONS) {
    const v = raw?.scores?.[d];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new Error(`심사 점수 형식 오류: ${d}는 0~1 숫자여야 한다`);
    scores[d] = Math.round(v * 100) / 100;
  }
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((n: unknown) => typeof n === "string").slice(0, 20) : [];
  return { scores, overall: overallScore(scores), notes, reviewer };
}

const tokens = (text: string) => new Set(text.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2));
function jaccard(a: Set<string>, b: Set<string>) {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * 모델 없이 계산하는 규칙 기반 심사. 설계 문서의 기준(갈등을 한 문장으로, 모든 답에 대가,
 * NPC 동기, 후일담 분량, 기존 시나리오와 다름)을 근사한다. 재미나 문장 품질은 판단하지 못한다.
 */
export function heuristicReview(s: Scenario, texts: ScenarioTexts, g: Grammar, existing: ExistingScenario[] = []): Review {
  const notes: string[] = [];

  const qOk = s.conflict.question.length >= 8 && s.conflict.question.length <= 60;
  const pOk = s.premise.length >= 15 && s.premise.length <= 140;
  const conflict_clarity = (Number(qOk) + Number(pOk)) / 2;
  if (!qOk) notes.push("갈등 질문이 8~60자를 벗어난다");
  if (!pOk) notes.push("전제 문장이 15~140자를 벗어난다");

  const hasCost = (r: Scenario["routes"][number]) =>
    r.effects.some((e) => {
      if (e.kind === "npc_status") return e.status !== "alive";
      if (e.kind === "trust" || e.kind === "add") return e.delta < 0;
      if (e.kind === "set") {
        const def = g.state_vars[e.var];
        return def?.type === "int" && typeof e.value === "number" && e.value < def.init;
      }
      return false;
    });
  const answers = s.routes.filter((r) => !r.fallback);
  const costly = answers.filter(hasCost).length;
  const stakes = answers.length ? costly / answers.length : 0;
  for (const r of answers.filter((r) => !hasCost(r))) notes.push(`루트 ${r.id}에는 대가가 없다`);

  const deep = s.npcs.filter((n) => n.goals.length >= 1 && n.fears.length >= 1 && n.personality.length >= 2 && n.secret.text.length >= 10);
  const npc_depth = deep.length / s.npcs.length;
  for (const n of s.npcs.filter((n) => !deep.includes(n))) notes.push(`NPC ${n.id}의 동기나 비밀이 얕다`);

  const epis = s.routes.map((r) => texts[r.epilogue_text_id] ?? "");
  const unique = new Set(epis);
  const goodEpis = s.routes.filter((r, i) => epis[i].length >= 40 && epis.indexOf(epis[i]) === i);
  const epilogue = goodEpis.length / s.routes.length;
  if (unique.size < epis.length) notes.push("같은 후일담이 여러 루트에 쓰였다");
  for (const r of s.routes.filter((r) => !goodEpis.includes(r))) notes.push(`루트 ${r.id}의 후일담이 40자 미만이거나 중복이다`);

  const mine = tokens([s.premise, ...epis].join(" "));
  let maxSim = 0;
  let closest = "";
  for (const e of existing) {
    if (e.scenario_id === s.scenario_id) continue;
    const sim = jaccard(mine, tokens([e.premise, ...e.epilogues].join(" ")));
    if (sim > maxSim) [maxSim, closest] = [sim, e.scenario_id];
  }
  const novelty = 1 - maxSim;
  if (maxSim >= 0.5) notes.push(`기존 시나리오 ${closest}와 ${Math.round(maxSim * 100)}% 비슷하다`);

  return normalizeReview({ scores: { conflict_clarity, stakes, npc_depth, epilogue, novelty }, notes }, "heuristic");
}
