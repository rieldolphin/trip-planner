-- 함께 떠나요 여행 플래너 · Supabase 초기 설정
-- Supabase 대시보드 > SQL Editor 에 이 파일 내용을 전부 붙여 넣고 Run 을 누르세요.
-- 여러 번 실행해도 안전합니다.
--
-- 보안 구조:
--  * 표(trips, entries)는 브라우저에서 직접 읽거나 쓸 수 없습니다(RLS 켜짐, 정책 없음).
--  * 아래 함수들만 호출할 수 있고, 모든 함수는 "여행 ID"를 알아야만 동작합니다.
--  * 여행 ID는 추측할 수 없는 무작위 값(UUID)이라, 링크를 받은 사람만 그 여행에 접근합니다.

create table if not exists public.trips (
  id uuid primary key default gen_random_uuid(),
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.entries (
  id uuid primary key,
  trip_id uuid not null references public.trips(id) on delete cascade,
  kind text not null check (kind in ('item', 'check', 'cost')),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists entries_trip_idx on public.entries(trip_id);

alter table public.trips enable row level security;
alter table public.entries enable row level security;
revoke all on public.trips from anon, authenticated;
revoke all on public.entries from anon, authenticated;

-- 새 여행 만들기
create or replace function public.create_trip(p_data jsonb)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if pg_column_size(p_data) > 10000 then raise exception 'trip data too large'; end if;
  insert into trips(data) values (p_data) returning id into v_id;
  return v_id;
end $$;

-- 여행 하나와 그 안의 모든 항목 불러오기
create or replace function public.get_trip(p_trip uuid)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'trip', t.data || jsonb_build_object('id', t.id, 'updated_at', t.updated_at),
    'entries', coalesce(
      (select jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'data', e.data))
         from entries e where e.trip_id = t.id),
      '[]'::jsonb)
  )
  from trips t where t.id = p_trip
$$;

-- 여행 정보 수정
create or replace function public.update_trip(p_trip uuid, p_data jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if pg_column_size(p_data) > 10000 then raise exception 'trip data too large'; end if;
  update trips set data = p_data, updated_at = now() where id = p_trip;
end $$;

-- 여행 삭제 (항목도 함께 삭제)
create or replace function public.delete_trip(p_trip uuid)
returns void
language sql security definer set search_path = public
as $$ delete from trips where id = p_trip $$;

-- 일정·체크리스트·경비 항목 추가 또는 수정
create or replace function public.put_entry(p_trip uuid, p_id uuid, p_kind text, p_data jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from trips where id = p_trip) then raise exception 'trip not found'; end if;
  if pg_column_size(p_data) > 20000 then raise exception 'entry too large'; end if;
  if (select count(*) from entries where trip_id = p_trip) >= 3000
     and not exists (select 1 from entries where id = p_id) then
    raise exception 'too many entries';
  end if;
  insert into entries(id, trip_id, kind, data) values (p_id, p_trip, p_kind, p_data)
  on conflict (id) do update
    set data = excluded.data, kind = excluded.kind, updated_at = now()
    where entries.trip_id = p_trip;
  update trips set updated_at = now() where id = p_trip;
end $$;

-- 항목 삭제
create or replace function public.delete_entry(p_trip uuid, p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  delete from entries where id = p_id and trip_id = p_trip;
  update trips set updated_at = now() where id = p_trip;
end $$;

grant execute on function public.create_trip(jsonb) to anon, authenticated;
grant execute on function public.get_trip(uuid) to anon, authenticated;
grant execute on function public.update_trip(uuid, jsonb) to anon, authenticated;
grant execute on function public.delete_trip(uuid) to anon, authenticated;
grant execute on function public.put_entry(uuid, uuid, text, jsonb) to anon, authenticated;
grant execute on function public.delete_entry(uuid, uuid) to anon, authenticated;
