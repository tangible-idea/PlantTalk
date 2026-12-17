-- 식물 전기 신호 (AD8232 를 식물에 연결). 펌웨어: firmware-ecg
--   plant_signal_chunks : 10초 묶음. 10Hz 로 정리한 신호(mV)와 통계. 추이 그래프용
--   plant_signal_events : 기준선에서 크게 벗어난 반응. 시작 3초 전부터의 파형을 함께 저장

create table if not exists public.plant_signal_chunks (
  id          bigint generated always as identity primary key,
  device_id   text        not null,
  started_at  timestamptz not null,          -- 첫 샘플 시각 (UTC)
  sample_rate real        not null,          -- Hz (기본 10)
  samples     smallint[]  not null,          -- mV (0.1초 평균, 50/60Hz 전원 잡음 상쇄)
  mean_mv     real        not null,
  min_mv      smallint    not null,
  max_mv      smallint    not null,
  baseline_mv real        not null,          -- 천천히 따라가는 기준선 (약 30초)
  noise_mv    real        not null,          -- 평소 흔들림 크기 (기준선과의 차이 평균)
  leads_off   real        not null default 0, -- AD8232 전극 떨어짐 신호 비율 0~1 (식물은 저항이 커서 자주 뜰 수 있음)
  created_at  timestamptz not null default now()
);
create index if not exists plant_signal_chunks_device_time on public.plant_signal_chunks (device_id, started_at desc);

create table if not exists public.plant_signal_events (
  id           bigint generated always as identity primary key,
  device_id    text        not null,
  started_at   timestamptz not null,         -- 반응이 시작된 시각 (UTC)
  duration_ms  integer     not null,
  peak_mv      real        not null,         -- 기준선 대비 가장 크게 벗어난 값 (부호 있음)
  baseline_mv  real        not null,
  threshold_mv real        not null,         -- 감지에 쓴 문턱값
  sample_rate  real        not null,
  pre_samples  smallint    not null,         -- samples 중 시작 전 구간 길이
  samples      smallint[]  not null,         -- mV, 시작 전 3초 + 반응 구간
  created_at   timestamptz not null default now()
);
create index if not exists plant_signal_events_device_time on public.plant_signal_events (device_id, started_at desc);

-- 기기(anon/publishable key)는 INSERT 만, 서버(service_role)는 읽기/정리
alter table public.plant_signal_chunks enable row level security;
alter table public.plant_signal_events enable row level security;

drop policy if exists "devices can insert chunks" on public.plant_signal_chunks;
create policy "devices can insert chunks" on public.plant_signal_chunks
  for insert to anon
  with check (char_length(device_id) <= 32 and cardinality(samples) <= 1000);

drop policy if exists "devices can insert events" on public.plant_signal_events;
create policy "devices can insert events" on public.plant_signal_events
  for insert to anon
  with check (char_length(device_id) <= 32 and cardinality(samples) <= 2000 and duration_ms between 0 and 600000);

grant insert on table public.plant_signal_chunks, public.plant_signal_events to anon;
grant usage on sequence public.plant_signal_chunks_id_seq, public.plant_signal_events_id_seq to anon;
grant select, insert, update, delete on table public.plant_signal_chunks, public.plant_signal_events to service_role;
grant usage, select on sequence public.plant_signal_chunks_id_seq, public.plant_signal_events_id_seq to service_role;
