-- 모델 호출별 토큰·지연 기록. 단계(stage)와 심사(review) 호출을 모두 남긴다.
create table generation_usage (
  id             bigserial primary key,
  job_id         bigint not null references generation_job(id),
  stage          text not null,
  model          text not null,
  input_tokens   int,
  output_tokens  int,
  ms             int not null,
  ok             boolean not null default true,
  created_at     timestamptz not null default now()
);
create index generation_usage_job_idx on generation_usage (job_id);
