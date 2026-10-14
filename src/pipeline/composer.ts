import { loadGrammar, validateScenario } from "../core/validate.ts";
import { simulate } from "../core/simulate.ts";

/**
 * 입장 시드로 기존 시나리오(뼈대)를 새로 짜 맞춘다. LLM 호출 없음.
 * 인물 이름·장소 이름·나이·시간제한을 바꾸고 조사를 맞춰 쓴다. 결과는 검증과 시뮬레이션을 통과한 것만 돌려준다.
 */

const mulberry = (seed: number) => {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const FIRST = "하서나다가도민유준시아라태소연해진윤은지현루미보세재찬채한온솔별결담".split("");
const SECOND = "린림영온람율솔민아리준하윤우별담결빈란건호찬원늘서은연".split("");
const PLACES: Record<string, string[]> = {
  scifi_village: ["이슬 마을", "갈대 야영지", "푸른 항구", "별빛 광장", "바람 쉼터", "잿빛 장터", "종탑 마을", "모래 정거장", "얼음 정착지", "등불 부두"],
  scifi_reactor_room: ["정수 탑", "중앙 제어실", "열 공방", "심장부 기관실", "공명 탑", "냉각 저장고", "수정 발전소"],
  alien_forest: ["오아시스 숲", "유리 숲", "이끼 골짜기", "버섯 언덕", "안개 수림", "수정 온실", "서리 가시덤불"],
};

const hasBatchim = (s: string) => {
  const c = s.charCodeAt(s.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 !== 0 : false;
};
const isRieul = (s: string) => {
  const c = s.charCodeAt(s.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 === 8;
};

// [받침 있을 때, 받침 없을 때]. 긴 것부터 맞춘다.
const JOSA: [string, string][] = [
  ["이라고", "라고"], ["이라는", "라는"], ["이에요", "예요"], ["이었", "였"], ["이며", "며"], ["이고", "고"], ["이지", "지"], ["이야", "야"],
  ["이다", "다"], ["이라", "라"], ["이여", "여"], ["으로", "로"], ["은", "는"], ["이", "가"], ["을", "를"], ["과", "와"], ["아", "야"],
];
const josaAlt = [...JOSA.flatMap(([a, b]) => [a, b]), "에게서", "에게", "한테", "의", "에", "도", "만"].sort((a, b) => b.length - a.length);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 문자열 안의 old(이름)를 now로 바꾸고, 뒤따르는 조사를 새 이름의 받침에 맞춘다. */
export function swapName(text: string, old: string, now: string): string {
  const re = new RegExp(`(?<![가-힣])${esc(old)}(${josaAlt.map(esc).join("|")})?(?![가-힣])|(?<![가-힣])${esc(old)}(${josaAlt.map(esc).join("|")})`, "g");
  return text.replace(re, (_m, j1?: string, j2?: string) => {
    const j = j1 ?? j2;
    if (!j) return now;
    const pair = JOSA.find(([a, b]) => j === a || j === b);
    if (!pair) return now + j;
    const [withB, without] = pair;
    if (withB === "으로") return now + (hasBatchim(now) && !isRieul(now) ? "으로" : "로");
    return now + (hasBatchim(now) ? withB : without);
  });
}

function mapStrings(v: any, f: (s: string) => string): any {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)]));
  return v;
}

export interface Composed {
  scenario: any;
  texts: Record<string, string>;
  seed: number;
}

function build(base: { scenario: any; texts: Record<string, string> }, seed: number, jitter: boolean): { scenario: any; texts: Record<string, string> } {
  const r = mulberry(seed ^ 0x2545f491);
  const sc = structuredClone(base.scenario);
  let texts: Record<string, string> = structuredClone(base.texts);
  const used = new Set<string>(sc.npcs.map((n: any) => n.name));
  const swaps: [string, string][] = [];
  for (const n of sc.npcs) {
    let name = "";
    for (let i = 0; i < 40; i++) {
      name = FIRST[Math.floor(r() * FIRST.length)] + SECOND[Math.floor(r() * SECOND.length)];
      if (!used.has(name)) break;
    }
    used.add(name);
    swaps.push([n.name, name]);
  }
  // 장소 이름은 그 이름의 첫 단어가 다른 곳에서 안 쓰일 때만 바꾼다(본문과 어긋나지 않게).
  const blob = JSON.stringify([sc, texts]);
  for (const l of sc.locations) {
    const pool = PLACES[l.asset_tag];
    if (!pool) continue;
    const key = l.name.split(" ")[0];
    const outside = blob.split(l.name).join("").split(key).length - 1;
    if (outside > 0) continue;
    const opts = pool.filter((p) => p !== l.name && !sc.locations.some((x: any) => x.name === p));
    if (opts.length) swaps.push([l.name, opts[Math.floor(r() * opts.length)]]);
  }
  if (jitter) {
    const clock = sc.conflict.clock, meet = sc.conflict.meeting?.day ?? 0;
    const start = clock.start, next = start + Math.floor(r() * 7) - 3;
    if (next >= meet + 4 && next !== start && next <= 99) {
      const re = new RegExp(`(?<![0-9])${start}(?=일)`, "g");
      clock.start = next;
      sc.premise = sc.premise.replace(re, String(next));
      texts = Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, v.replace(re, String(next))]));
    }
    for (const n of sc.npcs) if (n.age > 14) n.age = Math.max(15, n.age + Math.floor(r() * 7) - 3);
  }
  const apply = (s: string) => swaps.reduce((acc, [o, n]) => swapName(acc, o, n), s);
  const out = mapStrings({ scenario: sc, texts }, apply);
  // 장소·NPC 이름이 바뀐 곳과 상관없이 id는 건드리지 않는다.
  return out;
}

/** 뼈대 하나로 시드에 맞는 시나리오를 만든다. 검증·시뮬레이션에 실패하면 지터를 빼고 다시, 그래도 실패하면 null. */
export function compose(base: { scenario: any; texts: Record<string, string> }, seed: number): Composed | null {
  const g = loadGrammar();
  for (const jitter of [true, false]) {
    const c = build(base, seed, jitter);
    c.scenario.scenario_id = `${base.scenario.scenario_id}-c${seed}`;
    const v = validateScenario(c.scenario, g, { texts: c.texts });
    if (!v.ok) continue;
    if (!simulate(c.scenario, g, { runs: 300, seed: 1 }).ok) continue;
    return { scenario: c.scenario, texts: c.texts, seed };
  }
  return null;
}
