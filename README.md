# Space Weaving

AI가 시나리오를 자동으로 생성·검증·게시하는 확장형 우주 게임의 MVP 저장소.

핵심 가설: 사람은 시나리오의 "문법"(스키마, 상태 변수, 규칙, 품질 기준)을 만들고, AI가 그 안에서 시나리오를 데이터로 생성하며, 서버가 검증을 통과한 것만 게시한다.

## 서비스 구성

| 서비스 | 하는 일 | 실행 |
|---|---|---|
| `db` | PostgreSQL 16. 시드, 작업 큐, 시나리오 버전, 플레이 세션 | `docker compose up db` |
| `worker` | 대기열에서 작업을 가져와 4단계로 생성하고, 검증을 통과하면 게시 | `npm run worker` |
| `api` | 시드 등록, 작업 조회, 게시된 시나리오 조회, 플레이 세션 | `npm run api` |

```
시드 → 골격 → NPC → 루트·규칙 → 본문 → 정적 검사 → 시뮬레이션 → 게시
                         ▲                              │ 실패하면 오류 목록과 함께 routes 단계부터 재생성 (3회 실패 시 REJECTED)
                         └──────────────────────────────┘
```

생성기는 두 가지다. `GENERATOR=mock`(기본)은 모델을 부르지 않고 골든 샘플의 구조를 시드마다 조금 바꿔 내는 시험용이다. `GENERATOR=anthropic`은 Messages API로 단계마다 JSON을 생성한다(`ANTHROPIC_API_KEY`, `WEAVING_MODEL` 필요).

## 실행

```sh
docker compose up --build          # db, api, worker
curl -XPOST localhost:8080/seeds -H 'content-type: application/json' -d '{"theme":"ice colony"}'
curl localhost:8080/jobs/1         # PUBLISHED가 될 때까지 상태 확인
curl localhost:8080/scenarios
```

Docker 없이 실행하려면 PostgreSQL을 직접 띄우고 `DATABASE_URL=postgres://... npm run api` / `npm run worker`를 각각 실행한다. 마이그레이션은 시작할 때 자동으로 적용된다.

### API

| 메서드 경로 | 설명 |
|---|---|
| `GET /health` | DB 연결 확인 |
| `POST /seeds` | `{theme, tone?, pressure?, ...}`로 생성 작업 등록 → `{seed_id, job_id}` |
| `GET /jobs/:id` | 작업 상태, 단계, 오류, 검증 리포트 |
| `GET /scenarios`, `GET /scenarios/:id` | 게시된 최신 버전 목록과 본문 |
| `POST /scenarios/:id/sessions` | `{players:["p1","p2"]}`로 플레이 세션 생성 |
| `GET /sessions/:id` | 세션 상태 |
| `POST /sessions/:id/events` | `{type:"trust"\|"clue"\|"meeting", ...}`를 서버가 판정해 적용 |

`trust` 이벤트는 개발용이다. 신뢰도를 올리는 실제 행동(부탁 수행, 대화)은 아직 시나리오 데이터에 없다.

## 개발

```sh
npm install
npm test                                              # DB 없이 41개 (통합 테스트 6개는 건너뜀)
DATABASE_URL=postgres://... npm test                  # 전체 47개 (테스트가 테이블을 비운다: 개발용 DB에만 쓴다)
```

Node 22.18 이상의 타입 제거 실행을 쓰므로 빌드 단계가 없다.

## 구조

- `schema/` 시나리오 JSON Schema와 문법(허용 변수·효과·에셋 태그)
- `samples/` 골든 샘플 (라엘 시나리오)
- `src/core/` 실행기, 정적 검사기, 시뮬레이터
- `src/pipeline/` 작업 큐, 생성기, 단계 실행, 워커
- `src/api/` HTTP API
- `db/migrations/` SQL 마이그레이션

로드맵은 이슈 목록을 본다.
