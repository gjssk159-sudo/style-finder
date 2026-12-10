-- #27 방문자 실시간 화면 (2026-12-10)
-- 방문 기록은 sf_track·sf_ping 함수로만 쓴다(표에는 읽기·쓰기 정책이 없어 직접 접근은 막힘).
-- 통계는 운영자 계정만 sf_owner_stats 로 읽는다. 운영자 본인 방문은 기록하지 않는다.
-- 개인정보: sid 는 브라우저마다 만든 무작위 번호, uid 는 로그인한 경우의 계정 번호(서버가 채움). 180일 지나면 지운다.

create table if not exists public.visit_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  sid text not null,
  uid uuid,
  kind text not null check (kind in ('visit', 'click')),
  ref text,      -- visit: 들어온 곳(도메인), click: 누른 상품의 브랜드
  device text    -- mobile | pc
);
create index if not exists visit_events_at on public.visit_events (at);
create index if not exists visit_events_sid_at on public.visit_events (sid, at);
alter table public.visit_events enable row level security;

create table if not exists public.visit_live (
  sid text primary key,
  uid uuid,
  device text,
  seen_at timestamptz not null default now()
);
alter table public.visit_live enable row level security;

-- 계정 목록은 여기 두 곳만(웹은 web/visits.js 의 OWNERS·NO_TRACK, app.js·index.html 은 NO_TRACK 과 같게).
-- 통계를 볼 수 있는 운영자(2계정)
create or replace function public.sf_owner_ids() returns uuid[]
language sql immutable
as $$
  select array['a102da6a-612b-40b1-9908-acd5225ea19b'::uuid, '635d59b5-b200-4d4a-9372-753bed57fa80'::uuid];
$$;
-- 통계에서 빼는 계정 = 운영자 + 공모전 제출용(d1a8c090…, 12-10 사용자 요청: 메뉴는 숨기고 방문·가입 수에도 넣지 않음)
create or replace function public.sf_excluded_ids() returns uuid[]
language sql immutable
as $$
  select public.sf_owner_ids() || array['d1a8c090-2565-47e9-a660-37c735c06e8b'::uuid];
$$;

create or replace function public.sf_is_owner() returns boolean
language sql stable set search_path = public
as $$
  select coalesce(auth.uid() = any(public.sf_owner_ids()), false);
$$;

create or replace function public.sf_is_excluded() returns boolean
language sql stable set search_path = public
as $$
  select coalesce(auth.uid() = any(public.sf_excluded_ids()), false);
$$;

-- 방문·클릭 한 건 기록 + 지금 접속 표시
create or replace function public.sf_track(p_sid text, p_kind text, p_ref text, p_device text) returns void
language plpgsql security definer set search_path = public
as $$
declare dev text := case when p_device in ('mobile', 'pc') then p_device end;
begin
  if public.sf_is_excluded() then return; end if;
  if p_sid is null or length(p_sid) not between 8 and 64 or p_kind not in ('visit', 'click') then return; end if;
  -- 한 브라우저가 1분에 30건 넘게 보내면 무시(장난 방지)
  if (select count(*) from visit_events where sid = p_sid and at > now() - interval '1 minute') >= 30 then return; end if;
  insert into visit_events (sid, uid, kind, ref, device) values (p_sid, auth.uid(), p_kind, left(p_ref, 120), dev);
  insert into visit_live (sid, uid, device, seen_at) values (p_sid, auth.uid(), dev, now())
    on conflict (sid) do update set seen_at = now(), uid = coalesce(excluded.uid, visit_live.uid), device = coalesce(excluded.device, visit_live.device);
  if random() < 0.01 then
    delete from visit_events where at < now() - interval '180 days';
    delete from visit_live where seen_at < now() - interval '1 day';
  end if;
end;
$$;

-- 화면을 보고 있는 동안 1분마다 "아직 있음" 표시
create or replace function public.sf_ping(p_sid text, p_device text) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if public.sf_is_excluded() then return; end if;
  if p_sid is null or length(p_sid) not between 8 and 64 then return; end if;
  insert into visit_live (sid, uid, device, seen_at)
    values (p_sid, auth.uid(), case when p_device in ('mobile', 'pc') then p_device end, now())
    on conflict (sid) do update set seen_at = now(), uid = coalesce(excluded.uid, visit_live.uid);
end;
$$;

-- 운영자 전용 통계 한 번에(한국 시간 기준)
create or replace function public.sf_owner_stats() returns jsonb
language plpgsql security definer set search_path = public, auth
as $$
declare
  today date := (now() at time zone 'Asia/Seoul')::date;
  t0 timestamptz := (today::timestamp at time zone 'Asia/Seoul');
  w0 timestamptz := ((today - 6)::timestamp at time zone 'Asia/Seoul');
  owners uuid[] := public.sf_excluded_ids();
  r jsonb;
begin
  if not public.sf_is_owner() then raise exception 'forbidden'; end if;
  -- 사람 세기(12-10): 같은 브라우저는 1명, 한 번이라도 로그인한 브라우저는 그 계정으로 묶어서
  -- 같은 계정이 휴대폰·PC로 여러 번 들어와도 1명. 빼는 계정의 기록은 처음부터 제외.
  with ev0 as (
    select e.at, e.kind, e.ref, e.device, e.uid,
           coalesce((select max(x.uid::text) from visit_events x where x.sid = e.sid and x.uid is not null), e.sid) as pk
    from visit_events e
    where e.at >= w0
  ), ev as (
    select * from ev0 where pk <> all(owners::text[])  -- 로그인 전 기록도 그 사람이 빼는 계정이면 같이 뺌
  ), live as (
    select coalesce(uid::text, sid) as pk, uid from visit_live
    where seen_at > now() - interval '2 minutes' and (uid is null or uid <> all(owners))
  )
  select jsonb_build_object(
    'now', now(),
    'live', (select count(distinct pk) from live),
    'live_members', (select count(distinct uid) from live),
    'today', (select count(distinct pk) from ev where at >= t0),
    'today_members', (select count(distinct uid) from ev where at >= t0),
    'today_views', (select count(*) from ev where kind = 'visit' and at >= t0),
    'week', (select count(distinct pk) from ev),
    'days', (select jsonb_agg(jsonb_build_object('d', to_char(d.day, 'MM.DD'), 'n', coalesce(v.n, 0)) order by d.day)
             from (select (today - g) as day from generate_series(0, 6) g) d
             left join (select (at at time zone 'Asia/Seoul')::date as day, count(distinct pk) as n
                        from ev group by 1) v on v.day = d.day),
    'devices', (select coalesce(jsonb_object_agg(coalesce(device, '?'), n), '{}'::jsonb)
                from (select device, count(distinct pk) as n from ev group by 1) x),
    'refs', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n) order by n desc), '[]'::jsonb)
             from (select coalesce(nullif(ref, ''), '직접 입력·앱') as k, count(distinct pk) as n
                   from ev where kind = 'visit' group by 1 order by 2 desc limit 5) x),
    'brands', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n) order by n desc), '[]'::jsonb)
               from (select ref as k, count(*) as n from ev
                     where kind = 'click' and ref is not null group by 1 order by 2 desc limit 5) x),
    'users_total', (select count(*) from auth.users where id <> all(owners)),
    'users_week', (select count(*) from auth.users where id <> all(owners) and created_at >= w0),
    'recent_users', (select coalesce(jsonb_agg(jsonb_build_object('e', e, 'at', c) order by c desc), '[]'::jsonb)
                     from (select regexp_replace(coalesce(email, '?'), '^(.{2})[^@]*', '\1***') as e, created_at as c
                           from auth.users where id <> all(owners) order by created_at desc limit 5) x)
  ) into r;
  return r;
end;
$$;

revoke all on function public.sf_owner_stats() from public, anon;
grant execute on function public.sf_owner_stats() to authenticated;
grant execute on function public.sf_track(text, text, text, text) to anon, authenticated;
grant execute on function public.sf_ping(text, text) to anon, authenticated;
