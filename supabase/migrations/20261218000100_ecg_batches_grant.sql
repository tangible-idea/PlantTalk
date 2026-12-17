-- 이 프로젝트는 새 테이블에 anon 권한을 자동으로 주지 않는다. 기기(anon/publishable key)에는 INSERT 만 준다.
-- 어떤 행을 넣을 수 있는지는 RLS 정책("devices can insert ecg")이 따로 제한한다. SELECT 는 주지 않는다.
grant insert on table public.ecg_batches to anon;
grant usage on sequence public.ecg_batches_id_seq to anon;
