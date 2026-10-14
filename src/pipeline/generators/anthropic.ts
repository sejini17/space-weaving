import type { Generator } from "./types.ts";
import { buildPrompt, extractJson } from "./prompt.ts";

// 테스트와 기존 import 경로 호환용
export { buildPrompt, extractJson };

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export function anthropicGenerator(opts: AnthropicOptions): Generator {
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    name: `anthropic:${opts.model}`,
    async stage(name, ctx) {
      const { system, user } = buildPrompt(name, ctx);
      const t0 = Date.now();
      const res = await doFetch(`${opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: opts.model, max_tokens: 8000, system, messages: [{ role: "user", content: user }] }),
      });
      if (!res.ok) {
        ctx.onUsage?.({ model: opts.model, input_tokens: null, output_tokens: null, ms: Date.now() - t0, ok: false });
        throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      const body = (await res.json()) as { content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
      ctx.onUsage?.({ model: opts.model, input_tokens: body.usage?.input_tokens ?? null, output_tokens: body.usage?.output_tokens ?? null, ms: Date.now() - t0, ok: true });
      const text = (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("");
      return extractJson(text);
    },
  };
}
