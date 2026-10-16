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
시드 → 골격 → NPC → 루트·규칙 → 본문 → 정적 검사 → 시뮬레이션 → 품질 심사 → 게시 또는 사람 검토
                         ▲                              │ 실패하면 오류 목록과 함께 routes 단계부터 재생성 (3회 실패 시 REJECTED)
                         └──────────────────────────────┘
```

생성기는 세 가지다. 이름은 `GENERATOR` 환경 변수로 고른다.

| 값 | 설명 | 필요한 환경 변수 |
|---|---|---|
| `mock` (기본) | 모델을 부르지 않고 골든 샘플의 구조를 시드마다 조금 바꿔 내는 시험용 | 없음 |
| `anthropic` | Anthropic Messages API | `ANTHROPIC_API_KEY`, `WEAVING_MODEL`(기본 `claude-sonnet-5-5`) |
| `openai` | OpenAI 호환 `/chat/completions`. Ollama(로컬), Groq, OpenRouter, Gemini의 OpenAI 호환 엔드포인트 등 | `WEAVING_MODEL`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`(로컬은 불필요) |

`openai` 예시 (엔드포인트 주소와 무료 한도 조건은 바뀔 수 있으니 각 서비스 문서로 확인한다):

```sh
# Ollama (내 컴퓨터에서 실행, 무료)
GENERATOR=openai WEAVING_MODEL=llama3.1 OPENAI_BASE_URL=http://localhost:11434/v1 npm run worker
# Gemini의 OpenAI 호환 엔드포인트
GENERATOR=openai WEAVING_MODEL=<모델> OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai OPENAI_API_KEY=<키> npm run worker
```

`response_format`을 지원하지 않는 서버는 `WEAVING_JSON_MODE=off`로 끈다. 프롬프트에 스키마와 골든 샘플이 들어가 입력이 1만 토큰 안팎이므로, 로컬 모델은 컨텍스트 길이를 충분히 늘려서 쓴다(Ollama는 기본값이 작다). 작은 모델은 구조가 틀리는 일이 많지만, 검증이 오류 목록과 함께 3번까지 다시 만들게 하므로 통과율과 재시도 횟수로 모델을 비교할 수 있다.

## 은하 지도와 행성

`/`는 은하 지도다. 행성마다 게임 방식이 정해져 있다(`planets/planets.json`): RPG(라엘, 서리숨, 마른 우물, 떠도는 시장), 경영·방어(하임 전초), 실시간 슈팅(엠버 분화구), 3D TPS(녹슨 평원), 잠수 모험(타이드 해구). 착륙할 때마다 무작위 시드가 정해지고, 그 시드가 이야기와 화면 테마(색, 하늘, 지형, 인물 그림, 입자)와 배경음(음계, 빠르기, 음색, 선율)을 통째로 바꾼다. 테마·배경음은 공용 `src/api/theme.js`(시드 → 팔레트·장면·초상·BGM, 외부 에셋 없음)가 만든다. RPG 행성은 `POST /planets/:id/enter`가 게시된 이야기 하나를 뼈대로 시드에 맞게 짜 맞춘다(`src/pipeline/composer.ts`: 인물·장소 이름과 조사, 나이, 시간제한을 바꾸고 검증·시뮬레이션을 통과한 것만 쓴다, id는 `<base>-c<seed>`이며 목록에는 안 나오고 12시간 뒤 안 쓰인 것은 지워진다). 줄거리 자체는 뼈대 이야기들 중 하나이므로, 완전히 새로운 줄거리는 시나리오 생성 파이프라인(실제 모델)이 만든다. `GET /planets`가 행성별 방식과 변형 목록을 돌려준다. 화면 연출과 효과음은 공용 `src/api/fx.js`(브라우저에서 합성, 외부 에셋 없음)를 쓴다.

### 행성 생성기

은하 지도의 '🔭 새 행성 탐사' 버튼(또는 `POST /planets/generate {seed?, mode?}`)이 시드로 행성(이름, 방식, 분위기)을 만든다. 경영 행성(`colony`)은 얼음 행성 틀을 시드로 비틀어 규칙 기반으로 바로 만들고, RPG 행성(`rpg`)은 시나리오 생성 파이프라인에 시드를 넣어 게시되면 지도에 나타난다(워커가 켜져 있어야 함). 생성기가 mock이면 RPG 이야기는 샘플을 변형한 것이고, 실제 모델(`GENERATOR=openai|anthropic`)을 연결하면 새 이야기가 만들어진다. `REVIEW_TOKEN`이 설정돼 있으면 탐사에 토큰이 필요하다. 탐사 중인 행성은 5개, 만들어진 행성은 40개까지다. 슈팅·TPS·잠수 행성은 아직 생성하지 않는다.

## 내장 시나리오

`scenarios/*.json`(`{scenario, texts, variants?}`)은 사람이 직접 쓴 시나리오다. API가 시작될 때 검증을 통과하고 DB에 없는 것만 PUBLISHED로 자동 등록한다(LLM 호출 없음). 새 시나리오는 파일만 추가하면 된다. 현재: `rael-heart-01`(개척 마을), `frost-breath-01`(얼음 위성), `dry-well-01`(사막 정거장), `drifting-market-01`(떠도는 상선 도시)와 각각의 변형. 파이프라인 자동 생성은 이후에 이 형식을 그대로 만들어 내게 연결한다.

같은 번들에 `variants: [overlay, ...]`를 두면 시드마다 내용이 다른 변형을 만든다. overlay는 `{ premise?, conflict?, npcs?, clues?, routes?, texts }`이고, `conflict`는 부분 병합, `npcs`/`clues`/`routes`는 `{<id>: 부분 객체}`로 깊게 병합한다(배열은 통째로 교체, `revealed_by`도 통째로 교체). `texts`는 기본 texts 위에 덮어쓰며 새 키를 추가해도 된다. `expandBundle(raw)`가 기본(`scenario_id` 그대로)과 변형 k(2부터, `<base>-s<k>`)를 펼치고, 전개된 시나리오마다 따로 검증·시뮬레이션해서 DB에 없는 id만 등록한다. 한 변형이 실패해도 나머지는 등록되고 로그만 남는다. 변형은 이름과 장소는 유지한 채 반전(누가 거짓말을 하는가), 비밀·소원·두려움, 단서 위치와 해금 조건, 시계와 회의 날짜, 루트 요구 조건, 인트로·후일담을 새로 쓴다.

## 품질 심사와 사람 검토

검증을 통과한 시나리오는 품질 심사를 거친다. 항목은 갈등 명료성, 대가(모든 답에 대가가 있는가), NPC 깊이, 후일담, 새로움(이미 게시된 시나리오와의 유사도)이고, 각 0~1점이며 평균이 종합 점수다. 종합 점수는 모델이 아니라 코드가 계산한다. `mock` 생성기는 규칙 기반 심사만 하고, `anthropic`/`openai`는 모델에게 같은 채점표로 심사를 시킨다.

| 환경 변수 | 설명 |
|---|---|
| `REVIEW_MODE` | `auto`(기본): 기준 이상이면 바로 게시, 미달이면 사람 검토. `human`: 모두 사람 검토 |
| `REVIEW_MIN_SCORE` | 자동 게시 기준 (기본 0.7) |
| `REVIEW_TOKEN` | 설정하면 검토 API가 `Authorization: Bearer <토큰>`을 요구한다 (api 서비스) |

심사기가 실패하면 게시하지 않고 오류와 함께 사람 검토로 보낸다. 검토 화면은 `http://localhost:8080/review`(토큰을 쓰면 `?token=...`)이고, 게시/반려한 결과는 심사 점수와 함께 기록되어 `GET /reviews/stats`에서 일치율을 볼 수 있다. 일치율이 충분히 높아지면 `REVIEW_MODE=auto`로 사람 검토를 줄이는 근거가 된다.

## 실행

```sh
docker compose up --build          # db, api, worker
curl -XPOST localhost:8080/seeds -H 'content-type: application/json' -d '{"theme":"ice colony"}'
curl localhost:8080/jobs/1         # PUBLISHED가 될 때까지 상태 확인
curl localhost:8080/scenarios
```

Docker 없이 실행하려면 PostgreSQL을 직접 띄우고 `DATABASE_URL=postgres://... npm run api` / `npm run worker`를 각각 실행한다. 마이그레이션은 시작할 때 자동으로 적용된다.

### 웹에서 플레이

API 서버를 띄우고 브라우저로 `http://localhost:8080/`을 열면 게시된 시나리오를 골라 바로 플레이할 수 있다(별도 빌드 없음). 장소 이동, NPC 대화(대화할수록 신뢰도 상승, 상한 있음), 단서 조사, 마을 회의 결말까지 한 판이 돌아간다. 장소를 옮겨야 그곳의 NPC와 대화하고 단서를 조사할 수 있다. 마을 회의 전에 각자 투표하고 "회의 확정"으로 결말을 낸다. 이동·대화·조사는 하루씩 쓰고 시계가 0이 되면 회의가 자동으로 열린다(투표가 없으면 대체 결말). 장소 그림과 NPC 초상은 `asset_tag`로 고르는 코드 그림이고, BGM은 브라우저가 만들어 내는 소리라 별도 에셋이 없다(화면의 BGM 켜기). 대화는 주제를 고를 수 있다(목표에 공감·두려움 달래기·도와주기는 NPC마다 한 번씩 신뢰도를 올리고, 비밀 캐묻기는 조건이 안 되면 신뢰도가 깎인다. 도와주기는 이틀이 든다). 결말 뒤에는 성적표가 나오고 다른 선택으로 다시 할 수 있다. 화면 위쪽은 위에서 본 지도다. WASD/방향키(또는 지도 누르기)로 캐릭터를 직접 움직이고, 다른 장소로 넘어가면 하루가 가며, NPC 근처에서 E로 대화한다. 아래 "마을 경영"에서는 하루 일손 3명을 채굴·숲 보호·교역에 나눠 배치하고 하루를 보낸다(채굴은 출력을 올리지만 숲을 상하게 하고, 유지비와 사건이 있으며, 숲 건강이 0이 되면 대체 결말로 끝난다). 규칙은 `schema/grammar.v0.1.json`의 `sim` 항목이다. 시작하면 나오는 초대 링크로 두 번째 플레이어(`p2`)가 같은 세션에 들어올 수 있고, 새로고침해도 세션이 유지된다. 시나리오가 없으면 `POST /seeds`로 만든 뒤 워커를 돌린다. 클라이언트는 `src/api/play.html` 한 파일이다.

### API

| 메서드 경로 | 설명 |
|---|---|
| `GET /health` | DB 연결 확인 |
| `POST /seeds` | `{theme, tone?, pressure?, ...}`로 생성 작업 등록 → `{seed_id, job_id}` |
| `GET /jobs/:id` | 작업 상태, 단계, 오류, 검증 리포트 |
| `GET /scenarios`, `GET /scenarios/:id` | 게시된 최신 버전 목록과 본문 |
| `POST /scenarios/:id/sessions` | `{players:["p1","p2"]}`로 플레이 세션 생성 |
| `GET /sessions/:id` | 세션 상태 |
| `GET /review`, `GET /reviews`, `GET /reviews/:id`, `POST /reviews/:id/decision`, `GET /reviews/stats` | 사람 검토 화면과 API |
| `POST /sessions/:id/events` | `{type:"trust"\|"clue"\|"move"\|"vote"\|"talk"\|"approach"\|"allocate"\|"talk_end"\|"meeting", ...}`를 서버가 판정해 적용 |

`talk`(`{player, npc}`)은 NPC 소개 문구와 신뢰도 상승분(대화 1회 +5, 플레이어·NPC별 6회까지), 그리고 비밀 공개 조건(신뢰도 또는 단서)을 만족했을 때의 비밀을 돌려준다. 한 NPC와는 한 번에 한 플레이어만 대화할 수 있어서 다른 플레이어가 잡고 있으면 409이고, 잠금은 60초 뒤 자동으로 풀리거나 `talk_end`로 푼다. 잠금은 세션 상태에 저장되므로 재접속해도 유지된다.

`move`(`{player, location}`)로 장소를 옮기고, `vote`(`{player, route}`)로 회의 선택을 정한다. `meeting`은 `choices` 없이 부르면 저장된 투표로 결말을 낸다. `talk`와 `clue`는 플레이어가 해당 장소에 있어야 한다.

`trust` 이벤트는 개발용이다. 신뢰도를 올리는 실제 행동(부탁 수행, 대화)은 아직 시나리오 데이터에 없다.

## 개발

```sh
npm install
npm test                                              # DB 없이 실행 (통합 테스트는 건너뜀)
DATABASE_URL=postgres://... npm test                  # 통합 테스트 포함 (테스트가 테이블을 비운다: 개발용 DB에만 쓴다)
```

Node 22.18 이상의 타입 제거 실행을 쓰므로 빌드 단계가 없다.

## 구조

- `schema/` 시나리오 JSON Schema와 문법(허용 변수·효과·에셋 태그)
- `samples/` 골든 샘플 (라엘 시나리오)
- `src/core/` 실행기, 정적 검사기, 시뮬레이터
- `src/pipeline/` 작업 큐, 생성기, 단계 실행, 워커
- `src/api/` HTTP API
- `db/migrations/` SQL 마이그레이션

- `docs/eval-report.md` 일괄 평가 결과

## 생성 품질 관리

- 모델 호출마다 토큰·지연을 `generation_usage` 테이블에 남긴다. `npm run eval`이 호출 수, 토큰, 지연, (`WEAVING_PRICE_IN`/`WEAVING_PRICE_OUT`=백만 토큰당 달러를 주면) 비용, 사람 검토와의 일치율을 함께 출력한다.
- 본문(texts) 단계가 재시도 한도까지 실패하면 사람이 써 둔 기본 문구(`src/pipeline/fallback.ts`)로 채우고 반드시 사람 검토(`/review`)로 보낸다.
- NPC 소개 본문은 신뢰도 25 이상이면 `<intro_text>.warm`, 50 이상이면 `<intro_text>.close` 변형이 나온다(없으면 기본 문구).

로드맵은 이슈 목록을 본다.

### TPS 행성 (녹슨 평원)

`/strategy/tps`는 three.js(`src/strategy/vendor/three.module.min.js`, MIT, 서버가 `/strategy/three.js`로 내려줌)로 그린 로우폴리 3D 슈팅이다. 에셋 파일 없이 도형만 쓰고 지형·바위·하늘·색은 시드로 만든다(시나리오 `rust-tps`의 변형 3개: 모래언덕/첨탑/메사). 화면에 `?debug=1`을 붙이면 fps·삼각형 수·드로우콜·해상도 배율이 보인다. 프레임이 느리면 렌더 해상도를 자동으로 낮춘다.
