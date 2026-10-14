-- 품질 심사(AI/규칙)와 사람 검토 결과. 심사 점수와 사람 판단의 일치율로 자동 게시 전환 시점을 판단한다.
alter table scenario_version
  add column review         jsonb,
  add column human_decision text check (human_decision in ('approve', 'reject')),
  add column human_note     text,
  add column reviewer       text,
  add column decided_at     timestamptz;

create index scenario_version_ready_idx on scenario_version (id) where status = 'READY';
