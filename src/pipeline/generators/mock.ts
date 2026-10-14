import { heuristicReview } from "../../core/review.ts";
import { rng } from "../../core/simulate.ts";
import type { Generator } from "./types.ts";

const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h;
};
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * 파이프라인 시험용 생성기. 모델을 부르지 않고 골든 샘플의 구조를 시드마다 조금씩 바꿔 낸다
 * (시계 시작값, 신뢰도 문턱). 창작 내용은 만들지 않는다.
 * 시드에 mock_fail_first가 있으면 routes 단계가 처음에 일부러 틀린 결과를 내서 재시도 경로를 시험한다.
 */
export const mockGenerator: Generator = {
  name: "mock",
  async stage(name, ctx) {
    const h = fnv(JSON.stringify(ctx.seed));
    const rand = rng(h);
    const base = structuredClone(ctx.example.scenario);
    switch (name) {
      case "skeleton": {
        const slug = String(ctx.seed.theme ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scn";
        return {
          scenario_id: `${slug}-${String(h % 10000).padStart(4, "0")}`,
          premise: `${base.premise} (시드: ${ctx.seed.theme ?? "없음"})`,
          locations: base.locations,
          conflict: { ...base.conflict, clock: { ...base.conflict.clock, start: 30 + Math.floor(rand() * 11) } },
        };
      }
      case "npcs":
        return { npcs: base.npcs };
      case "routes": {
        for (const r of base.routes)
          for (const c of r.requires) if (c.kind === "trust") c.gte = clamp(c.gte + (Math.floor(rand() * 3) - 1) * 5, 10, 40);
        if (ctx.seed.mock_fail_first && !ctx.errors) base.routes[0].effects.push({ kind: "set", var: "gold", value: 1 });
        return { clues: base.clues, routes: base.routes };
      }
      case "texts":
        return { texts: ctx.example.texts };
      case "review": {
        const { scores, notes } = heuristicReview(ctx.draft as any, ctx.draft.texts, ctx.grammar, ctx.existing);
        return { scores, notes };
      }
    }
  },
};
