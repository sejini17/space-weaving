import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { addTrust, collectClue, createState, resolveMeeting } from "../core/executor.ts";
import type { GameState, Grammar, Scenario } from "../core/types.ts";
import { loadGrammar } from "../core/validate.ts";
import type { Pool } from "../db/pool.ts";
import { enqueueSeed } from "../pipeline/jobs.ts";

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const ID = /^[a-z0-9_-]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, "요청이 너무 크다");
    chunks.push(c);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "JSON이 아니다");
  }
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

/**
 * 가장 작은 API. 시드 등록, 작업 조회, 게시된 시나리오 조회, 플레이 세션.
 * 세션 상태는 서버만 바꾼다. 클라이언트는 이벤트를 보내고 서버가 판정한 결과를 받는다.
 */
export function createApi(pool: Pool, grammar: Grammar = loadGrammar()): Server {
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    const m = req.method ?? "GET";

    if (m === "GET" && url.pathname === "/health") {
      await pool.query("select 1");
      return send(res, 200, { ok: true });
    }

    if (m === "POST" && url.pathname === "/seeds") {
      const body = await readBody(req);
      if (typeof body.theme !== "string" || !body.theme.trim()) throw new HttpError(400, "theme(문자열)이 필요하다");
      const r = await enqueueSeed(pool, body, grammar.grammar_version);
      return send(res, 202, { seed_id: r.seedId, job_id: r.jobId });
    }

    if (m === "GET" && parts[0] === "jobs" && parts.length === 2) {
      if (!/^\d+$/.test(parts[1])) throw new HttpError(400, "잘못된 job id");
      const r = await pool.query(
        `select j.id, j.status, j.stage, j.attempt_count, j.validation_attempts, j.error_code, j.error_message, j.validation_report,
                v.scenario_id, v.version
         from generation_job j left join scenario_version v on v.id = j.result_reference where j.id = $1`,
        [parts[1]],
      );
      if (!r.rows[0]) throw new HttpError(404, "없는 작업");
      return send(res, 200, { ...r.rows[0], id: Number(r.rows[0].id) });
    }

    if (m === "GET" && url.pathname === "/scenarios") {
      const r = await pool.query(
        `select distinct on (scenario_id) scenario_id, version, data->>'premise' as premise, published_at
         from scenario_version where status = 'PUBLISHED' order by scenario_id, version desc`,
      );
      return send(res, 200, r.rows);
    }

    if (m === "GET" && parts[0] === "scenarios" && parts.length === 2) {
      const v = await latest(pool, parts[1]);
      return send(res, 200, { version: v.version, scenario: v.data, texts: v.texts });
    }

    if (m === "POST" && parts[0] === "scenarios" && parts[2] === "sessions") {
      const body = await readBody(req);
      const players: unknown = body.players ?? ["p1"];
      if (!Array.isArray(players) || players.length < 1 || players.length > 4 || !players.every((p) => typeof p === "string" && ID.test(p)))
        throw new HttpError(400, "players는 1~4개의 id 문자열이어야 한다");
      const v = await latest(pool, parts[1]);
      const state = createState(v.data as Scenario, grammar, players);
      const r = await pool.query("insert into scenario_instance (scenario_version_id, state) values ($1, $2) returning id", [v.id, state]);
      return send(res, 201, { session_id: r.rows[0].id, state });
    }

    if (parts[0] === "sessions" && parts.length >= 2) {
      if (!UUID.test(parts[1])) throw new HttpError(400, "잘못된 session id");
      if (m === "GET" && parts.length === 2) {
        const r = await pool.query("select state, scenario_version_id from scenario_instance where id = $1", [parts[1]]);
        if (!r.rows[0]) throw new HttpError(404, "없는 세션");
        return send(res, 200, { state: r.rows[0].state });
      }
      if (m === "POST" && parts[2] === "events") return send(res, 200, await applyEvent(pool, grammar, parts[1], await readBody(req)));
    }

    throw new HttpError(404, "없는 경로");
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error("[api] error", e);
      send(res, 500, { error: "서버 오류" });
    });
  });
}

async function latest(pool: Pool, scenarioId: string) {
  const r = await pool.query(
    "select id, version, data, texts from scenario_version where scenario_id = $1 and status = 'PUBLISHED' order by version desc limit 1",
    [scenarioId],
  );
  if (!r.rows[0]) throw new HttpError(404, "게시된 시나리오가 없다");
  return { ...r.rows[0], id: Number(r.rows[0].id) };
}

/** 세션 행을 잠근 채로 이벤트를 적용한다. 같은 세션에 동시에 들어온 이벤트는 순서대로 처리된다. */
async function applyEvent(pool: Pool, g: Grammar, sessionId: string, ev: any) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const row = (
      await c.query(
        `select i.state, v.data, v.texts from scenario_instance i join scenario_version v on v.id = i.scenario_version_id
         where i.id = $1 for update of i`,
        [sessionId],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, "없는 세션");
    const s = row.data as Scenario;
    const st = row.state as GameState;
    let result: Record<string, unknown> = {};
    let next = st;

    try {
      if (st.route) throw new HttpError(409, `이미 결말이 확정되었다: ${st.route}`);
      switch (ev.type) {
        case "trust": // 개발용: 신뢰도를 올리는 실제 행동(부탁 수행, 대화)은 아직 시나리오 데이터에 없다
          if (!Number.isInteger(ev.delta) || Math.abs(ev.delta) > 100) throw new HttpError(400, "delta는 -100~100 정수여야 한다");
          addTrust(g, st, String(ev.player), String(ev.npc), ev.delta);
          result = { trust: st.players[ev.player].trust[ev.npc] };
          break;
        case "clue":
          result = { granted: collectClue(s, st, String(ev.player), String(ev.clue)) };
          break;
        case "meeting": {
          if (typeof ev.choices !== "object" || ev.choices === null) throw new HttpError(400, "choices가 필요하다");
          const r = resolveMeeting(s, g, st, ev.choices);
          next = r.state;
          result = { route: r.route.id, route_name: r.route.name, epilogue: row.texts[r.route.epilogue_text_id] ?? null };
          break;
        }
        default:
          throw new HttpError(400, "type은 trust, clue, meeting 중 하나여야 한다");
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, String((e as Error).message));
    }

    await c.query("update scenario_instance set state = $2, updated_at = now() where id = $1", [sessionId, next]);
    await c.query("commit");
    return { ...result, state: next };
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
