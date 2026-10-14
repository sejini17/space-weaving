import { readFileSync } from "node:fs";
import type { Example } from "./generators/types.ts";

/** 골든 샘플. 생성기의 few-shot 예시이자 모의 생성기의 바탕이 된다. */
export function loadExample(): Example {
  const read = (n: string) => JSON.parse(readFileSync(new URL(`../../samples/${n}`, import.meta.url), "utf8"));
  return { scenario: read("rael-heart-01.json"), texts: read("rael-heart-01.texts.json").texts };
}
