import { loadGrammar } from "../core/validate.ts";
import type { Pool } from "../db/pool.ts";
import { anthropicGenerator } from "./generators/anthropic.ts";
import { mockGenerator } from "./generators/mock.ts";
import { openaiCompatibleGenerator } from "./generators/openai.ts";
import type { Generator } from "./generators/types.ts";
import { loadExample } from "./example.ts";
import { reapStale, reviewConfigFromEnv, runOnce } from "./run.ts";

export function pickGenerator(env = process.env): Generator {
  if ((env.GENERATOR ?? "mock") === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("GENERATOR=anthropic 에는 ANTHROPIC_API_KEY가 필요하다");
    return anthropicGenerator({ apiKey: env.ANTHROPIC_API_KEY, model: env.WEAVING_MODEL || "claude-sonnet-5-5" });
  }
  if (env.GENERATOR === "openai") {
    if (!env.WEAVING_MODEL) throw new Error("GENERATOR=openai 에는 WEAVING_MODEL이 필요하다");
    return openaiCompatibleGenerator({
      model: env.WEAVING_MODEL,
      baseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      apiKey: env.OPENAI_API_KEY || undefined,
      jsonMode: env.WEAVING_JSON_MODE !== "off",
    });
  }
  if (env.GENERATOR && env.GENERATOR !== "mock") throw new Error(`알 수 없는 GENERATOR: ${env.GENERATOR} (mock, anthropic, openai)`);
  return mockGenerator;
}

/** 대기열을 계속 비운다. signal이 abort되면 현재 작업을 마치고 멈춘다. */
export async function workerLoop(pool: Pool, generator: Generator, signal: AbortSignal, pollMs = 1000) {
  const deps = { generator, grammar: loadGrammar(), example: loadExample(), review: reviewConfigFromEnv(), log: (m: string) => console.log(`[worker] ${m}`) };
  let lastReap = 0;
  while (!signal.aborted) {
    if (Date.now() - lastReap > 60_000) {
      const n = await reapStale(pool);
      if (n) console.log(`[worker] reaped ${n} stale job(s)`);
      lastReap = Date.now();
    }
    try {
      const r = await runOnce(pool, deps);
      if (r) continue;
    } catch (e) {
      console.error("[worker] error", e);
    }
    await new Promise((res) => setTimeout(res, pollMs));
  }
}
