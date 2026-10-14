import type { Scenario, ScenarioTexts } from "../core/types.ts";

/**
 * 본문 생성이 계속 실패했을 때 쓰는, 사람이 써 둔 기본 문구. 내용은 일반적이지만 구조(누가 죽었는지, 누가 소유하는지)와 모순되지 않는다.
 * 게시 전에 반드시 사람 검토를 거치게 해서 이 문구가 그대로 나가지 않도록 한다.
 */
export function fallbackTexts(s: Pick<Scenario, "npcs" | "clues" | "routes">): ScenarioTexts {
  const out: ScenarioTexts = {};
  for (const n of s.npcs) out[n.intro_text] = `${n.name}은(는) 잠시 당신을 바라보다가 짧게 고개를 끄덕였다.`;
  for (const c of s.clues) out[c.text_id] = "누군가 남긴 기록이다. 일부가 지워져 있지만 읽을 수 있는 부분만으로도 가볍지 않은 이야기다.";
  for (const r of s.routes) out[r.epilogue_text_id] = `'${r.name}'의 길이 선택되었다. 마을은 각자의 몫을 짊어진 채 겨울을 맞았다.`;
  return out;
}
