import type { Pool } from "../db/pool.ts";
import { enqueueSeed } from "./jobs.ts";
import * as E from "../strategy/colony.ts";

/** 시드 하나로 행성(이름, 방식, 분위기)을 만들고, 그 행성의 내용을 만들거나 만들도록 맡긴다. */
export interface PlanetSpec {
  id: string; name: string; mode: "rpg" | "colony"; color: string; ring: string; size: number; orbit: number; speed: number;
  tagline: string; blurb: string; theme: string; scenario_id?: string;
}

const SYL: [string, string][] = [["아", "a"], ["이", "i"], ["우", "u"], ["에", "e"], ["오", "o"], ["카", "ka"], ["리", "ri"], ["누", "nu"], ["미", "mi"], ["타", "ta"], ["론", "ron"], ["벨", "bel"], ["세", "se"], ["라", "ra"], ["도", "do"], ["나", "na"], ["하", "ha"], ["루", "ru"], ["젠", "jen"], ["솔", "sol"]];

interface Theme { key: string; label: string; hue: number; place: string; tag: string; waves: string[]; premise: string }
const THEMES: Theme[] = [
  { key: "ice", label: "얼음", hue: 200, place: "얼어붙은 설원", tag: "혹한 속에서 숨 쉬는", waves: ["서리 약탈자", "빙하 포식자", "눈보라 군단", "얼음 거신"], premise: "혹한이 모든 것을 얼리는 행성" },
  { key: "desert", label: "사막", hue: 32, place: "끝없는 모래바다", tag: "물이 곧 권력인", waves: ["모래 약탈단", "사구 벌레", "폭풍 기수", "유사 거신"], premise: "물 한 방울이 목숨값인 사막 행성" },
  { key: "ocean", label: "해양", hue: 185, place: "깊고 푸른 바다", tag: "파도 아래 비밀이 가라앉은", waves: ["해적 선단", "심해 촉수", "해일 무리", "리바이어던"], premise: "땅보다 바다가 넓은 해양 행성" },
  { key: "forest", label: "숲", hue: 140, place: "빛나는 거대 숲", tag: "숲의 심장이 뛰는", waves: ["덩굴 무리", "포자 군체", "가시 짐승", "고목 거신"], premise: "숲이 살아 움직이는 행성" },
  { key: "volcano", label: "화산", hue: 12, place: "끓어오르는 분화구", tag: "용암이 흐르는", waves: ["불씨 도적", "용암 거미", "재 폭풍", "화염 거신"], premise: "화산과 용암이 지배하는 행성" },
  { key: "ruins", label: "폐허", hue: 265, place: "무너진 고대 도시", tag: "잊힌 문명이 잠든", waves: ["유적 약탈자", "기계 파수", "붕괴 파동", "고대 수호자"], premise: "고대 문명의 폐허 위에 세운 행성" },
  { key: "storm", label: "폭풍", hue: 290, place: "번개 치는 구름바다", tag: "하늘이 울부짖는", waves: ["번개 새떼", "구름 사냥꾼", "뇌우 군단", "폭풍의 눈"], premise: "끝없는 폭풍이 휘몰아치는 행성" },
];

function rng(seed: number) {
  let a = seed | 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hsl = (h: number, s: number, l: number) => {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100), f = (n: number) => { const k = (n + h / 30) % 12, c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(255 * c).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`;
};

/** 같은 시드와 같은 기존 목록이면 같은 행성이 나온다. */
export function makePlanetSpec(seed: number, mode: "rpg" | "colony", taken: { ids: Set<string>; names: Set<string>; count: number }): PlanetSpec & { roman: string } {
  const r = rng(seed), pickOne = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const theme = pickOne(THEMES);
  let name = "", roman = "", guard = 0;
  do {
    const n = 2 + Math.floor(r() * 2), parts = Array.from({ length: n }, () => pickOne(SYL));
    name = parts.map((p) => p[0]).join(""); roman = parts.map((p) => p[1]).join("");
  } while ((taken.names.has(name) || taken.ids.has(`g-${roman}`)) && ++guard < 50);
  if (guard >= 50) { roman += String(seed % 1000); name += "Ⅱ"; }
  const id = `g-${roman}`;
  const hue = (theme.hue + Math.floor(r() * 30) - 15 + 360) % 360;
  const modeLabel = mode === "rpg" ? "사람들의 이야기를 따라가는 탐험" : "자원을 굴려 버티는 경영";
  return {
    id, roman, name, mode, theme: theme.key, color: hsl(hue, 65, 58), ring: hsl((hue + 25) % 360, 70, 80), size: 48 + Math.floor(r() * 16),
    orbit: 150 + taken.count * 60, speed: 70 + taken.count * 25 + Math.floor(r() * 20),
    tagline: `${theme.tag} 행성`, blurb: `${theme.premise}. ${theme.place}에서 ${modeLabel}이 펼쳐진다.`,
  };
}

/** 경영 행성: 얼음 행성 틀을 시드로 비틀어 새 시나리오를 만든다. 규칙 기반이며 LLM을 쓰지 않는다. */
export function makeColonyScenario(base: E.StrategyScenario, spec: PlanetSpec, seed: number): E.StrategyScenario {
  const r = rng(seed ^ 0x9e3779b9), theme = THEMES.find((t) => t.key === spec.theme) ?? THEMES[0];
  const s = structuredClone(base);
  delete s.variants;
  s.scenario_id = `colony-${spec.id.slice(2)}`;
  s.planet = spec.id; s.mode = "colony";
  s.title = `${spec.name} 전초기지`;
  s.style = `${theme.label} 행성 경영·방어`;
  s.premise = `불시착한 개척선의 생존자들이 ${theme.premise}에 정착지를 세웠다. 구조선은 ${s.turns}턴 뒤에 온다. ${theme.place}에서 몰려오는 습격을 버텨라.`;
  const jig = (v: number, lo: number, hi: number) => Math.max(1, v + Math.floor(r() * (hi - lo + 1)) + lo);
  s.start = { food: jig(s.start.food, -4, 4), energy: jig(s.start.energy, -2, 3), ore: jig(s.start.ore, -3, 4), pop: s.start.pop };
  s.waves = s.waves.map((w, i) => ({ ...w, name: theme.waves[i] ?? w.name, strength: Math.max(4, Math.round(w.strength * (0.88 + r() * 0.26))) }));
  return s;
}

/** DB의 PENDING rpg 행성 중 시나리오 작업이 끝난 것을 반영한다. */
export async function syncGeneratedPlanets(pool: Pool) {
  const r = await pool.query(
    `select p.id, j.status as job_status, v.scenario_id
     from generated_planet p join generation_job j on j.id = p.job_id left join scenario_version v on v.id = j.result_reference
     where p.status = 'PENDING' and p.mode = 'rpg'`,
  );
  for (const row of r.rows) {
    if (row.job_status === "PUBLISHED" && row.scenario_id) await pool.query("update generated_planet set status = 'PUBLISHED', scenario_id = $2 where id = $1", [row.id, row.scenario_id]);
    else if (row.job_status === "FAILED" || row.job_status === "REJECTED") await pool.query("update generated_planet set status = 'FAILED' where id = $1", [row.id]);
  }
}

export async function publishedGeneratedPlanets(pool: Pool): Promise<{ spec: PlanetSpec; scenario_id: string; mode: "rpg" | "colony" }[]> {
  const r = await pool.query("select spec, scenario_id, mode from generated_planet where status = 'PUBLISHED' order by id");
  return r.rows.map((x: any) => ({ spec: x.spec, scenario_id: x.scenario_id, mode: x.mode }));
}

export async function loadGeneratedColonies(pool: Pool, into: Record<string, E.StrategyScenario>) {
  const r = await pool.query("select strategy from generated_planet where mode = 'colony' and status = 'PUBLISHED' and strategy is not null");
  for (const row of r.rows) into[row.strategy.scenario_id] = row.strategy;
}

export const MAX_PENDING_PLANETS = 5;
export const MAX_GENERATED_PLANETS = 40;

export class PlanetLimitError extends Error {}

export async function generatePlanet(
  pool: Pool, opts: { seed: number; mode?: "rpg" | "colony"; grammarVersion: string; baseCount: number; baseIds: string[]; baseNames: string[]; colonyBase: E.StrategyScenario; strategyScenarios: Record<string, E.StrategyScenario> },
) {
  const stats = await pool.query("select count(*)::int as n, count(*) filter (where status = 'PENDING')::int as pending, coalesce(array_agg(planet_id), '{}') as ids, coalesce(array_agg(spec->>'name'), '{}') as names from generated_planet");
  const { n, pending, ids, names } = stats.rows[0];
  if (pending >= MAX_PENDING_PLANETS) throw new PlanetLimitError("탐사 중인 행성이 너무 많다. 잠시 뒤에 다시 시도하라");
  if (n >= MAX_GENERATED_PLANETS) throw new PlanetLimitError("만들 수 있는 행성 수에 도달했다");
  const pickMode = opts.mode ?? (rng(opts.seed)() < 0.5 ? "rpg" : "colony");
  const spec = makePlanetSpec(opts.seed, pickMode, { ids: new Set([...opts.baseIds, ...ids]), names: new Set([...opts.baseNames, ...names]), count: opts.baseCount + n });
  const { roman, ...pub } = spec as PlanetSpec & { roman: string };
  if (pickMode === "colony") {
    const sc = makeColonyScenario(opts.colonyBase, pub, opts.seed);
    const errs = E.validateScenario(sc);
    if (errs.length) throw new Error(`생성된 경영 시나리오가 올바르지 않다: ${errs.join("; ")}`);
    pub.scenario_id = sc.scenario_id;
    await pool.query("insert into generated_planet (planet_id, mode, spec, strategy, scenario_id, status) values ($1, 'colony', $2, $3, $4, 'PUBLISHED')", [pub.id, pub, sc, sc.scenario_id]);
    opts.strategyScenarios[sc.scenario_id] = sc;
    return { planet_id: pub.id, name: pub.name, mode: pickMode, status: "PUBLISHED" as const };
  }
  const theme = THEMES.find((t) => t.key === pub.theme)!;
  const { jobId } = await enqueueSeed(pool, { theme: `${roman}-${theme.key}`, planet: pub.name, setting: `${theme.premise}. ${theme.place}`, planet_id: pub.id }, opts.grammarVersion, "ai");
  await pool.query("insert into generated_planet (planet_id, mode, spec, job_id, status) values ($1, 'rpg', $2, $3, 'PENDING')", [pub.id, pub, jobId]);
  return { planet_id: pub.id, name: pub.name, mode: pickMode, status: "PENDING" as const, job_id: jobId };
}
