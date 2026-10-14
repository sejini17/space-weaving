import { randomInt } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Pool } from "../db/pool.ts";
import * as E from "./engine.ts";

const dir = new URL("../../scenarios/strategy/", import.meta.url);

export function loadStrategyScenarios(): Record<string, E.StrategyScenario> {
  const out: Record<string, E.StrategyScenario> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const s = JSON.parse(readFileSync(new URL(f, dir), "utf8")) as E.StrategyScenario;
    const errs = E.validateScenario(s);
    if (errs.length) throw new Error(`${f}: ${errs.join("; ")}`);
    out[s.scenario_id] = s;
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const strategyPage = readFileSync(new URL("./strategy.html", import.meta.url), "utf8");

export interface Reply { status: number; body?: unknown; html?: string }

/** 경로가 전략 모드가 아니면 null. 서버는 상태를 바꾸고 판정한 결과만 돌려준다. */
export async function strategyRoute(
  pool: Pool, scenarios: Record<string, E.StrategyScenario>, method: string, pathname: string, readBody: () => Promise<any>,
): Promise<Reply | null> {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "strategy") return null;
  const bad = (status: number, error: string): Reply => ({ status, body: { error } });

  if (method === "GET" && parts.length === 1) return { status: 200, html: strategyPage };
  if (method === "GET" && parts[1] === "scenarios" && parts.length === 2)
    return { status: 200, body: Object.values(scenarios).map((s) => ({ scenario_id: s.scenario_id, title: s.title, premise: s.premise, turns: s.turns })) };

  if (method === "POST" && parts[1] === "games" && parts.length === 2) {
    const body = await readBody();
    const s = scenarios[String(body.scenario_id ?? "")];
    if (!s) return bad(404, "없는 시나리오");
    const state = E.newGame(s, randomInt(1, 2 ** 31 - 1));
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
    if (method === "POST" && parts[3] === "act" && parts.length === 4) {
      const body = await readBody();
      const c = await pool.connect();
      try {
        await c.query("begin");
        const r = await c.query("select scenario_id, state from strategy_game where id = $1 for update", [id]);
        if (!r.rows[0]) { await c.query("rollback"); return bad(404, "없는 게임"); }
        const s = scenarios[r.rows[0].scenario_id];
        const st = r.rows[0].state as E.GameState;
        let text = "";
        try {
          switch (body.type) {
            case "build": text = E.build(s, st, String(body.building)).text; break;
            case "scavenge": text = E.scavenge(s, st).text; break;
            case "fortify": text = E.fortify(s, st).text; break;
            case "choose": text = E.choose(s, st, Number(body.index)).text; break;
            case "end_turn": E.endTurn(s, st); break;
            default: throw new E.RuleError("type은 build, scavenge, fortify, choose, end_turn 중 하나여야 한다");
          }
        } catch (e) {
          await c.query("rollback");
          if (e instanceof E.RuleError) return bad(400, e.message);
          throw e;
        }
        await c.query("update strategy_game set state = $2, updated_at = now() where id = $1", [id, st]);
        await c.query("commit");
        return { status: 200, body: { ...view(s, id, st), text } };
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

function view(s: E.StrategyScenario, id: string, st: E.GameState) {
  const pending = st.pending ? s.events.find((e) => e.id === st.pending) : null;
  return {
    id, state: st, scenario: s,
    derived: { housing: E.housing(s, st), defense: E.defenseOf(s, st, true), next_wave: E.nextWave(s, st) },
    pending: pending ? { id: pending.id, name: pending.name, text: pending.text, choices: pending.choices?.map((c) => c.label) } : null,
  };
}
