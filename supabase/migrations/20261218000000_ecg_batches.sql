-- PlantTalk 심전도 저장 테이블. Supabase 대시보드 > SQL Editor 에 붙여넣고 실행한다.
-- 한 행 = 한 기기의 BATCH_SECONDS 초 분량 샘플 (기본 250Hz x 1초 = 250개, 단위 mV, 전극 떨어짐은 -1)

create table if not exists public.ecg_batches (
  id          bigint generated always as identity primary key,
  device_id   text        not null,
  started_at  timestamptz not null,           -- 첫 샘플 시각 (UTC)
  sample_rate smallint    not null,           -- Hz
  leads_off   smallint    not null default 0, -- 전극이 떨어진 샘플 수
  samples     smallint[]  not null,           -- mV, 전극 떨어짐 = -1
  created_at  timestamptz not null default now()
);

create index if not exists ecg_batches_device_time on public.ecg_batches (device_id, started_at desc);

-- 기기는 anon key 로 INSERT 만 할 수 있다. 읽기는 대시보드나 service_role 로.
alter table public.ecg_batches enable row level security;

drop policy if exists "devices can insert ecg" on public.ecg_batches;
create policy "devices can insert ecg" on public.ecg_batches
  for insert to anon
  with check (
    char_length(device_id) <= 32
    and sample_rate between 50 and 1000
    and cardinality(samples) <= 5000
  );

-- 확인용: 최근 10초 파형을 한 줄씩 펼쳐 보기
-- select b.device_id,
--        b.started_at + (s.i - 1) * (interval '1 second' / b.sample_rate) as t,
--        s.mv
-- from public.ecg_batches b,
--      unnest(b.samples) with ordinality as s(mv, i)
-- where b.device_id = 'ecg-01'
-- order by b.started_at desc, s.i
-- limit 2500;
