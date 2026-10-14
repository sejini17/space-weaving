-- 시나리오 생성 파이프라인 최소 스키마 (설계 문서 9절의 작업 상태 모델)

create table grammar_version (
  version     text primary key,
  grammar     jsonb not null,
  created_at  timestamptz not null default now()
);

create table scenario_seed (
  id          bigserial primary key,
  seed        jsonb not null,
  source      text not null default 'human' check (source in ('human', 'ai', 'user')),
  created_at  timestamptz not null default now()
);

create table generation_job (
  id                   bigserial primary key,
  seed_id              bigint not null references scenario_seed(id),
  content_type         text not null default 'scenario',
  priority             int not null default 3,
  status               text not null default 'QUEUED'
    check (status in ('QUEUED', 'GENERATING', 'VALIDATING', 'READY', 'PUBLISHED', 'RETRY_WAIT', 'FAILED', 'REJECTED')),
  stage                text not null default 'skeleton'
    check (stage in ('skeleton', 'npcs', 'routes', 'texts')),
  draft                jsonb not null default '{}',
  input_version        text not null,
  attempt_count        int not null default 0,
  stage_attempts       int not null default 0,
  validation_attempts  int not null default 0,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  available_at         timestamptz not null default now(),
  result_reference     bigint,
  validation_report    jsonb,
  error_code           text,
  error_message        text
);
create index generation_job_claim_idx on generation_job (priority, id) where status in ('QUEUED', 'RETRY_WAIT');

create table scenario_version (
  id                 bigserial primary key,
  scenario_id        text not null,
  version            int not null,
  status             text not null check (status in ('READY', 'PUBLISHED', 'REJECTED')),
  data               jsonb not null,
  texts              jsonb not null,
  validation_report  jsonb,
  job_id             bigint references generation_job(id),
  created_at         timestamptz not null default now(),
  published_at       timestamptz,
  unique (scenario_id, version)
);

create table scenario_instance (
  id                   uuid primary key default gen_random_uuid(),
  scenario_version_id  bigint not null references scenario_version(id),
  state                jsonb not null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
