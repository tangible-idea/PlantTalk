-- 서버(Worker / Node)가 secret(service_role) 키로 심전도를 읽고 정리할 수 있게 한다. 기기(anon)는 여전히 INSERT 만.
grant select, insert, update, delete on table public.ecg_batches to service_role;
grant usage, select on sequence public.ecg_batches_id_seq to service_role;
