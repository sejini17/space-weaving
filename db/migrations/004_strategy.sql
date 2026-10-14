-- 턴제 전략 시뮬 게임 상태. 시나리오 정의는 scenarios/strategy/*.json 에서 읽는다.
create table strategy_game (
  id           uuid primary key default gen_random_uuid(),
  scenario_id  text not null,
  state        jsonb not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
