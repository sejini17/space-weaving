import type { Generator } from "./types.ts";
import { buildPrompt, extractJson } from "./prompt.ts";

export interface OpenAiCompatibleOptions {
  model: string;
  /** 예: https://api.openai.com/v1, http://localhost:11434/v1 (Ollama) */
  baseUrl: string;
  /** 로컬 서버는 키가 필요 없다. */
  apiKey?: string;
  /** 서버가 response_format을 지원하지 않으면 false */
  jsonMode?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * OpenAI 호환 `/chat/completions`를 쓰는 생성기. 같은 코드로 OpenAI, Ollama(로컬),
 * Groq, OpenRouter, Gemini의 OpenAI 호환 엔드포인트 등을 쓸 수 있다.
 */
export function openaiCompatibleGenerator(opts: OpenAiCompatibleOptions): Generator {
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    name: `openai:${opts.model}`,
    async stage(name, ctx) {
      const { system, user } = buildPrompt(name, ctx);
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
      const res = await doFetch(`${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: opts.model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          ...(opts.jsonMode === false ? {} : { response_format: { type: "json_object" } }),
        }),
      });
      if (!res.ok) throw new Error(`chat/completions ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return extractJson(body.choices?.[0]?.message?.content ?? "");
    },
  };
}
