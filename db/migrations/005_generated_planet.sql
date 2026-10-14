-- 시드로 만들어진 행성. rpg 행성은 시나리오 생성 작업이 게시되면 PUBLISHED가 되고,
-- colony(경영) 행성은 규칙 기반으로 바로 만들어진다.
create table generated_planet (
  id           bigserial primary key,
  planet_id    text not null unique,
  mode         text not null check (mode in ('rpg', 'colony')),
  spec         jsonb not null,
  strategy     jsonb,
  job_id       bigint references generation_job(id),
  scenario_id  text,
  status       text not null default 'PENDING' check (status in ('PENDING', 'PUBLISHED', 'FAILED')),
  created_at   timestamptz not null default now()
);
