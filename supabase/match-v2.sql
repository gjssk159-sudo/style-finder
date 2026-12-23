-- #25 사진 찾기 개선(사용자 승인 2026-12-23): 옷 종류로 거르고, 색 맞추기에 쓸 색·종류를 같이 돌려준다.
-- 기존 match_products 는 그대로 둔다(이전 화면이 아직 부를 수 있음). 새 화면은 match_products_v2 를 부른다.
-- cats: 고른 옷 종류의 카테고리 id 목록(null 이면 거르지 않음 — 사진만 올렸을 때 종류를 짐작하는 용도)
-- 벡터 색인이 없어 전부 비교한다(내 폴더 상품 약 2만 개, 기존 함수와 같은 방식).
-- 여러 번 실행해도 안전하다.

create or replace function match_products_v2(q extensions.halfvec(512), brand_ids text[], cats text[] default null, k int default 60)
returns table (id bigint, similarity double precision, categories text[], colors text[])
language sql stable security invoker
set search_path = public, extensions
as $$
  select e.id, 1 - (e.embedding <=> q) as similarity, g.categories, g.colors
  from product_embedding e
  join product_group g on g.id = e.id
  where g.brand_id = any (brand_ids)
    and g.min_price > 0
    and (cats is null or g.categories && cats)
  order by e.embedding <=> q
  limit least(greatest(k, 1), 100);
$$;

grant execute on function match_products_v2(extensions.halfvec, text[], text[], int) to anon, authenticated;

-- 확인용: 함수가 생겼으면 1
select count(*) as 새_함수 from pg_proc where proname = 'match_products_v2';
