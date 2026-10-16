import { randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { addTrust, allocate, APPROACH_DAYS, approach, type ApproachKind, castVote, collectClue, createState, endTalk, introFor, moveTo, requireAt, resolveMeeting, spendDay, startTalk, TalkLockedError } from "../core/executor.ts";
import type { GameState, Grammar, Scenario } from "../core/types.ts";
import { loadGrammar } from "../core/validate.ts";
import type { Pool } from "../db/pool.ts";
import { decideReview, enqueueSeed } from "../pipeline/jobs.ts";
import { loadStrategyScenarios, strategyRoute } from "../strategy/routes.ts";
import { compose } from "../pipeline/composer.ts";
import { generatePlanet, loadGeneratedColonies, PlanetLimitError, publishedGeneratedPlanets, syncGeneratedPlanets } from "../pipeline/planets.ts";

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

const reviewPage = readFileSync(new URL("./review.html", import.meta.url), "utf8");
const playPage = readFileSync(new URL("./play.html", import.meta.url), "utf8");
const hubPage = readFileSync(new URL("./hub.html", import.meta.url), "utf8");
const fxScript = readFileSync(new URL("./fx.js", import.meta.url), "utf8");
const themeScript = readFileSync(new URL("./theme.js", import.meta.url), "utf8");
const planetCatalog: PlanetDef[] = JSON.parse(readFileSync(new URL("../../planets/planets.json", import.meta.url), "utf8"));

interface PlanetDef { id: string; name: string; mode: "rpg" | "colony" | "arena" | "expedition" | "tps"; scenario_id: string; [k: string]: unknown }

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

/**
 * 가장 작은 API. 시드 등록, 작업 조회, 게시된 시나리오 조회, 플레이 세션.
 * 세션 상태는 서버만 바꾼다. 클라이언트는 이벤트를 보내고 서버가 판정한 결과를 받는다.
 */
export function createApi(pool: Pool, grammar: Grammar = loadGrammar(), opts: { reviewToken?: string } = {}): Server {
  const strategyScenarios = loadStrategyScenarios();
  let generatedLoaded: Promise<void> | null = null;
  const ensureGenerated = () => (generatedLoaded ??= loadGeneratedColonies(pool, strategyScenarios).catch((e) => { generatedLoaded = null; throw e; }));
  /** 검토 API는 토큰이 설정되어 있으면 Bearer 토큰을 요구한다. */
  function requireReviewer(req: IncomingMessage) {
    if (!opts.reviewToken) return;
    const got = Buffer.from(String(req.headers.authorization ?? ""));
    const want = Buffer.from(`Bearer ${opts.reviewToken}`);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw new HttpError(401, "검토 토큰이 필요하다");
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    const m = req.method ?? "GET";

    if (m === "GET" && url.pathname === "/strategy") {
      res.writeHead(302, { location: "/" });
      return void res.end();
    }
    if (parts[0] === "strategy" || parts[0] === "planets") await ensureGenerated();
    if (parts[0] === "strategy") {
      const r = await strategyRoute(pool, strategyScenarios, m, url.pathname, () => readBody(req));
      if (r) {
        if (r.js !== undefined) {
          res.writeHead(r.status, { "content-type": "application/javascript; charset=utf-8" });
          return void res.end(r.js);
        }
        if (r.html !== undefined) {
          res.writeHead(r.status, { "content-type": "text/html; charset=utf-8" });
          return void res.end(r.html);
        }
        return send(res, r.status, r.body);
      }
    }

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

    if (m === "GET" && url.pathname === "/grammar") {
      return send(res, 200, { state_vars: grammar.state_vars, sim: grammar.sim ?? null });
    }

    if (m === "GET" && url.pathname === "/favicon.ico") {
      res.writeHead(204);
      return void res.end();
    }

    if (m === "GET" && url.pathname === "/theme.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      return void res.end(themeScript);
    }

    if (m === "GET" && url.pathname === "/fx.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      return void res.end(fxScript);
    }

    // 옛 초대 링크(/?session=...)는 플레이 화면으로 보낸다.
    if (m === "GET" && url.pathname === "/" && url.searchParams.has("session")) {
      res.writeHead(302, { location: `/play${url.search}` });
      return void res.end();
    }
    if (m === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return void res.end(hubPage);
    }
    if (m === "GET" && url.pathname === "/play") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return void res.end(playPage);
    }

    // 행성 목록. 행성마다 게임 방식이 정해져 있고, 시드로 같은 행성의 다른 내용(변형)을 고른다.
    if (m === "GET" && url.pathname === "/planets") {
      await syncGeneratedPlanets(pool);
      const pub = await pool.query("select distinct scenario_id from scenario_version where status = 'PUBLISHED'");
      const ids: string[] = pub.rows.map((r: any) => r.scenario_id);
      const rpgIds = (base: string) => ids.filter((id) => id === base || new RegExp(`^${base}-s\\d+$`).test(id))
        .sort((a, b) => (a === base ? -1 : b === base ? 1 : a.localeCompare(b, "en", { numeric: true })));
      const out: any[] = planetCatalog.map((p) => {
        if (p.mode !== "rpg") {
          const sc = strategyScenarios[p.scenario_id] as any;
          return { ...p, available: !!sc, variants: sc ? (sc.variants?.length || 1) : 0, scenario_ids: sc ? [p.scenario_id] : [] };
        }
        const mine = rpgIds(p.scenario_id);
        return { ...p, available: mine.length > 0, variants: mine.length, scenario_ids: mine };
      });
      for (const g of await publishedGeneratedPlanets(pool)) {
        const sc = g.mode === "colony" ? (strategyScenarios[g.scenario_id] as any) : null;
        const mine = g.mode === "colony" ? (sc ? [g.scenario_id] : []) : rpgIds(g.scenario_id);
        out.push({ ...g.spec, mode: g.mode, scenario_id: g.scenario_id, generated: true, available: mine.length > 0, variants: g.mode === "colony" ? 1 : mine.length, scenario_ids: mine });
      }
      return send(res, 200, out);
    }

    // 새 행성 탐사: 시드로 행성을 만든다. 경영 행성은 바로, RPG 행성은 시나리오 생성 작업이 끝나면 나타난다.
    if (m === "POST" && url.pathname === "/planets/generate") {
      requireReviewer(req);
      const body = await readBody(req);
      const seed = Number.isInteger(body.seed) && body.seed > 0 && body.seed < 2 ** 31 ? body.seed : randomInt(1, 2 ** 31 - 1);
      if (body.mode !== undefined && body.mode !== "rpg" && body.mode !== "colony") throw new HttpError(400, "mode는 rpg 또는 colony");
      try {
        const r = await generatePlanet(pool, {
          seed, mode: body.mode, grammarVersion: grammar.grammar_version, baseCount: planetCatalog.length,
          baseIds: planetCatalog.map((p) => p.id), baseNames: planetCatalog.map((p) => String(p.name)),
          colonyBase: strategyScenarios["ice-outpost"], strategyScenarios,
        });
        return send(res, 202, r);
      } catch (e) {
        if (e instanceof PlanetLimitError) throw new HttpError(429, e.message);
        throw e;
      }
    }

    // 행성 입장: 입장할 때마다 새 시드로 이야기를 짜 맞춘다(인물·장소·시간제한이 매번 바뀐다). 화면 테마는 같은 시드로 클라이언트가 만든다.
    if (m === "POST" && parts[0] === "planets" && parts[2] === "enter" && parts.length === 3) {
      const cat = planetCatalog.find((p) => p.id === parts[1]);
      const gen = cat ? null : (await publishedGeneratedPlanets(pool)).find((g) => g.spec.id === parts[1]);
      const baseId = cat ? cat.scenario_id : gen?.scenario_id;
      if (!baseId || (cat ? cat.mode : gen!.mode) !== "rpg") throw new HttpError(404, "대화형 행성이 아니다");
      await pool.query("delete from scenario_version v where v.scenario_id ~ '-c[0-9]+$' and v.created_at < now() - interval '12 hours' and not exists (select 1 from scenario_instance i where i.scenario_version_id = v.id)");
      const skel = await pool.query(
        "select distinct on (scenario_id) scenario_id, data, texts from scenario_version where status = 'PUBLISHED' and scenario_id !~ '-c[0-9]+$' and (scenario_id = $1 or scenario_id ~ ('^' || $1 || '-s[0-9]+$')) order by scenario_id, version desc",
        [baseId],
      );
      if (!skel.rowCount) throw new HttpError(404, "이야기가 아직 없다");
      for (let tries = 0; tries < 8; tries++) {
        const seed = randomInt(1, 2 ** 31 - 1), row = skel.rows[seed % skel.rowCount!];
        const c = compose({ scenario: row.data, texts: row.texts }, seed);
        if (!c) continue;
        await pool.query(
          "insert into scenario_version (scenario_id, version, status, data, texts, validation_report, published_at) values ($1, 1, 'PUBLISHED', $2, $3, $4, now())",
          [c.scenario.scenario_id, c.scenario, c.texts, { source: "composed", base: row.scenario_id, seed }],
        );
        return send(res, 201, { scenario_id: c.scenario.scenario_id, seed, base: row.scenario_id });
      }
      throw new HttpError(500, "이야기를 짜지 못했다");
    }

    if (m === "GET" && url.pathname === "/review") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return void res.end(reviewPage);
    }

    if (parts[0] === "reviews") {
      requireReviewer(req);
      if (m === "GET" && parts.length === 1) {
        const r = await pool.query(
          `select id, scenario_id, version, data->>'premise' as premise, review, created_at
           from scenario_version where status = 'READY' order by id`,
        );
        return send(res, 200, r.rows.map((x) => ({ ...x, id: Number(x.id) })));
      }
      if (m === "GET" && parts[1] === "stats" && parts.length === 2) {
        const r = await pool.query(
          `select count(*) filter (where human_decision is not null) as decided,
                  count(*) filter (where human_decision is not null and coalesce((review->>'passed')::boolean, false) = (human_decision = 'approve')) as agree
           from scenario_version`,
        );
        const decided = Number(r.rows[0].decided);
        const agree = Number(r.rows[0].agree);
        return send(res, 200, { decided, agree, agreement_rate: decided ? agree / decided : null });
      }
      if (parts.length >= 2) {
        if (!/^\d+$/.test(parts[1])) throw new HttpError(400, "잘못된 version id");
        if (m === "GET" && parts.length === 2) {
          const r = await pool.query(
            `select id, scenario_id, version, status, data as scenario, texts, validation_report, review, human_decision, human_note
             from scenario_version where id = $1`,
            [parts[1]],
          );
          if (!r.rows[0]) throw new HttpError(404, "없는 버전");
          return send(res, 200, { ...r.rows[0], id: Number(r.rows[0].id) });
        }
        if (m === "POST" && parts[2] === "decision") {
          const body = await readBody(req);
          if (body.decision !== "approve" && body.decision !== "reject") throw new HttpError(400, "decision은 approve 또는 reject");
          const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
          const out = await decideReview(pool, Number(parts[1]), body.decision, str(body.reviewer, 80), str(body.note, 2000));
          if (out === "not_found") throw new HttpError(404, "없는 버전");
          if (out === "not_pending") throw new HttpError(409, "검토 대기 중인 버전이 아니다");
          return send(res, 200, out);
        }
      }
    }

    if (m === "GET" && url.pathname === "/scenarios") {
      const r = await pool.query(
        `select distinct on (scenario_id) scenario_id, version, data->>'premise' as premise, published_at
         from scenario_version where status = 'PUBLISHED' and scenario_id !~ '-c[0-9]+$' order by scenario_id, version desc`,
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
        case "move":
          moveTo(s, st, String(ev.player), String(ev.location));
          result = { location: String(ev.location) };
          break;
        case "vote":
          castVote(s, st, String(ev.player), String(ev.route));
          result = { votes: st.votes };
          break;
        case "clue":
          requireAt(s, st, String(ev.player), s.clues.find((c) => c.id === ev.clue)?.location ?? "", "이 단서");
          result = { granted: collectClue(s, st, String(ev.player), String(ev.clue)) };
          break;
        case "talk": {
          const target = s.npcs.find((n) => n.id === ev.npc);
          if (target) requireAt(s, st, String(ev.player), target.location, target.name);
          const r = startTalk(s, g, st, String(ev.player), String(ev.npc), Date.now());
          const npc = s.npcs.find((n) => n.id === r.npc)!;
          result = { npc: r.npc, name: npc.name, intro: introFor(row.texts, npc.intro_text, r.trust), secret: r.secret, gained: r.gained, trust: r.trust };
          break;
        }
        case "approach": {
          const target = s.npcs.find((n) => n.id === ev.npc);
          if (target) requireAt(s, st, String(ev.player), target.location, target.name);
          const r = approach(s, g, st, String(ev.player), String(ev.npc), String(ev.kind) as ApproachKind, Date.now());
          result = { ...r, name: target!.name };
          break;
        }
        case "allocate": {
          const r = allocate(s, g, st, ev.plan);
          result = { applied: r.applied, event: r.event, collapse: r.collapse && { text: r.collapse.text, route: r.collapse.meeting.route.id, route_name: r.collapse.meeting.route.name, epilogue: row.texts[r.collapse.meeting.route.epilogue_text_id] ?? null } };
          break;
        }
        case "talk_end":
          result = { released: endTalk(st, String(ev.player), String(ev.npc)) };
          break;
        case "meeting": {
          const choices = ev.choices ?? st.votes;
          if (typeof choices !== "object" || choices === null || Object.keys(choices).length === 0) throw new HttpError(400, "choices가 필요하거나 먼저 투표해야 한다");
          const r = resolveMeeting(s, g, st, choices);
          next = r.state;
          result = { route: r.route.id, route_name: r.route.name, epilogue: row.texts[r.route.epilogue_text_id] ?? null };
          break;
        }
        default:
          throw new HttpError(400, "type은 trust, clue, move, vote, talk, approach, allocate, talk_end, meeting 중 하나여야 한다");
      }
      // 이동·대화·조사는 하루를 쓴다. 시계가 0이 되면 회의가 자동으로 열린다.
      if (ev.type === "move" || ev.type === "talk" || ev.type === "clue" || ev.type === "approach" || ev.type === "allocate") {
        const days = ev.type === "approach" ? APPROACH_DAYS[String(ev.kind) as ApproachKind] : 1;
        let timeout = null;
        for (let i = 0; i < days && !timeout; i++) timeout = spendDay(s, g, st);
        if (timeout) {
          next = timeout.state;
          result = { ...result, timeout: { route: timeout.route.id, route_name: timeout.route.name, epilogue: row.texts[timeout.route.epilogue_text_id] ?? null } };
        }
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof TalkLockedError) throw new HttpError(409, e.message);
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
