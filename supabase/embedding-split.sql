-- #26 1단계(사용자 승인 2026-12-09): 사진 찾기용 숫자(임베딩)를 product_group 에서 새 표 product_embedding 으로 복사.
-- 왜: 진단(2026-12-09) 상품 표 본문 80MB 중 임베딩 29MB(36%) — 첫 화면 조회가 읽는 양을 줄이려고. 계획: docs/tasks/T-26.md
-- 이 단계는 복사만 한다. product_group 의 embedding·embedded_at 칸은 지우지 않는다(3단계에서 따로 승인).
-- 여러 번 실행해도 안전하다(있으면 건너뜀·덮어씀).

create table if not exists product_embedding (
  id          bigint primary key references product_group(id) on delete cascade, -- 상품이 지워지면 같이 지워짐
  embedding   extensions.halfvec(512) not null,
  embedded_at timestamptz
);

-- 읽기는 상품 표와 같이 누구나(사진 찾기 화면이 anon/로그인 키로 읽음). 쓰기는 정책 없음 = service 키(수집 단계)만.
alter table product_embedding enable row level security;
drop policy if exists pe_select on product_embedding;
create policy pe_select on product_embedding for select using (true);

-- 지금까지 계산한 임베딩 복사(이미 있으면 최신으로 덮어씀)
insert into product_embedding (id, embedding, embedded_at)
select id, embedding, embedded_at from product_group where embedding is not null
on conflict (id) do update set embedding = excluded.embedding, embedded_at = excluded.embedded_at;

-- 화면이 부르는 함수: 이름·입력·출력은 그대로, 안쪽만 새 표를 본다
create or replace function match_products(q extensions.halfvec(512), brand_ids text[], k int default 30)
returns table (id bigint, similarity double precision)
language sql stable security invoker
set search_path = public, extensions
as $$
  select e.id, 1 - (e.embedding <=> q) as similarity
  from product_embedding e
  join product_group g on g.id = e.id
  where g.brand_id = any (brand_ids)
    and g.min_price > 0
  order by e.embedding <=> q
  limit least(greatest(k, 1), 60);
$$;

grant execute on function match_products(extensions.halfvec, text[], int) to anon, authenticated;

-- 확인용: 두 숫자가 같으면 복사 완료
select (select count(*) from product_group where embedding is not null) as 원래_칸, (select count(*) from product_embedding) as 새_표;
