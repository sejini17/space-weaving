import { randomInt } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Pool } from "../db/pool.ts";
import * as E from "./colony.ts";

const dir = new URL("../../scenarios/strategy/", import.meta.url);

export function loadStrategyScenarios(): Record<string, E.StrategyScenario> {
  const out: Record<string, E.StrategyScenario> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const s = JSON.parse(readFileSync(new URL(f, dir), "utf8")) as E.StrategyScenario;
    const errs = (s.mode ?? "colony") === "colony" ? E.validateScenario(s) : [];
    if (errs.length) throw new Error(`${f}: ${errs.join("; ")}`);
    out[s.scenario_id] = s;
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const asset = (n: string) => readFileSync(new URL(`./${n}`, import.meta.url), "utf8");
const pages: Record<string, string> = { "": asset("hub.html"), colony: asset("strategy.html"), arena: asset("arena.html"), expedition: asset("expedition.html"), tps: asset("tps.html") };
const threeJs = readFileSync(new URL("./vendor/three.module.min.js", import.meta.url), "utf8");
const commonJs = asset("common.js");

export interface Reply { status: number; body?: unknown; html?: string; js?: string }

/** 경로가 전략 모드가 아니면 null. 서버는 상태를 바꾸고 판정한 결과만 돌려준다. */
export async function strategyRoute(
  pool: Pool, scenarios: Record<string, E.StrategyScenario>, method: string, pathname: string, readBody: () => Promise<any>,
): Promise<Reply | null> {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "strategy") return null;
  const bad = (status: number, error: string): Reply => ({ status, body: { error } });

  if (method === "GET" && parts.length === 1) return { status: 200, html: pages[""] };
  if (method === "GET" && parts.length === 2 && parts[1] in pages) return { status: 200, html: pages[parts[1]] };
  if (method === "GET" && parts[1] === "three.js") return { status: 200, js: threeJs };
  if (method === "GET" && parts[1] === "common.js") return { status: 200, js: commonJs };
  if (method === "GET" && parts[1] === "scenarios" && parts.length === 2)
    return { status: 200, body: Object.values(scenarios).map((s) => ({ scenario_id: s.scenario_id, title: s.title, premise: s.premise, planet: s.planet, mode: s.mode ?? "colony", style: s.style, variants: s.variants?.length ?? 0 })) };

  if (method === "POST" && parts[1] === "games" && parts.length === 2) {
    const body = await readBody();
    const s = scenarios[String(body.scenario_id ?? "")];
    if (!s) return bad(404, "없는 시나리오");
    const seed = Number.isInteger(body.seed) && body.seed > 0 && body.seed < 2 ** 31 ? body.seed : randomInt(1, 2 ** 31 - 1);
    const state = (s.mode ?? "colony") === "colony" ? E.newGame(s, seed)
      : { seed, variant: Math.abs(seed) % ((s as any).variants?.length || 1), status: "playing", result: null };
    const r = await pool.query("insert into strategy_game (scenario_id, state) values ($1, $2) returning id", [s.scenario_id, state]);
    return { status: 201, body: view(s, r.rows[0].id, state) };
  }

  if (parts[1] === "games" && parts.length >= 3) {
    const id = parts[2];
    if (!UUID.test(id)) return bad(400, "게임 id 형식이 아니다");
    if (method === "GET" && parts.length === 3) {
      const r = await pool.query("select scenario_id, state from strategy_game where id = $1", [id]);
      if (!r.rows[0]) return bad(404, "없는 게임");
      const s = scenarios[r.rows[0].scenario_id];
      if (!s) return bad(404, "시나리오가 더 이상 없다");
      return { status: 200, body: view(s, id, r.rows[0].state) };
    }
    if (method === "POST" && parts[3] === "report" && parts.length === 4) {
      const body = await readBody();
      const r = await pool.query("select scenario_id, state from strategy_game where id = $1", [id]);
      if (!r.rows[0]) return bad(404, "없는 게임");
      const s = scenarios[r.rows[0].scenario_id];
      if ((s?.mode ?? "colony") === "colony") return bad(400, "이 모드는 서버가 판정한다");
      const st = r.rows[0].state;
      if (st.result) return bad(400, "이미 결과가 기록됐다");
      const result = { score: Math.max(0, Math.min(1_000_000, Math.floor(Number(body.score) || 0))), outcome: body.outcome === "won" ? "won" : "lost", detail: String(body.detail ?? "").slice(0, 200) };
      await pool.query("update strategy_game set state = $2, updated_at = now() where id = $1", [id, { ...st, status: result.outcome, result }]);
      return { status: 200, body: { ok: true, result } };
    }
    if (method === "POST" && parts[3] === "act" && parts.length === 4) {
      const body = await readBody();
      const c = await pool.connect();
      try {
        await c.query("begin");
        const r = await c.query("select scenario_id, state from strategy_game where id = $1 for update", [id]);
        if (!r.rows[0]) { await c.query("rollback"); return bad(404, "없는 게임"); }
        const base = scenarios[r.rows[0].scenario_id];
        if ((base.mode ?? "colony") !== "colony") { await c.query("rollback"); return bad(400, "이 모드는 act를 쓰지 않는다"); }
        const st = r.rows[0].state as E.GameState;
        const s = E.applyVariant(base, st.variant);
        let text = "";
        let steps: E.Step[] = [];
        try {
          ({ text = "", steps = [] } = E.colonyAct(s, st, body));
        } catch (e) {
          await c.query("rollback");
          if (e instanceof E.RuleError) return bad(400, e.message);
          throw e;
        }
        await c.query("update strategy_game set state = $2, updated_at = now() where id = $1", [id, st]);
        await c.query("commit");
        return { status: 200, body: { ...view(base, id, st), text, steps } };
      } catch (e) {
        await c.query("rollback").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    }
  }
  return bad(404, "없는 경로");
}

function view(base: E.StrategyScenario, id: string, st: any) {
  if ((base.mode ?? "colony") !== "colony") return { id, scenario: base, state: st, variant: base.variants?.[st.variant] ?? null };
  const s = E.applyVariant(base, st.variant);
  const pending = st.pending ? s.events.find((e) => e.id === st.pending) : null;
  return {
    id, state: st, scenario: s, variant: base.variants?.[st.variant] ?? null,
    derived: { housing: E.housing(s, st), defense: E.defenseOf(s, st, true), next_wave: E.nextWave(s, st) },
    pending: pending ? { id: pending.id, name: pending.name, text: pending.text, choices: pending.choices?.map((c) => c.label) } : null,
  };
}
