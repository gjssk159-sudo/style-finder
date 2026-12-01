-- #25 사진으로 비슷한 옷 찾기: 상품 사진 임베딩(MobileCLIP S0, 512칸, 길이 1) 저장 + 내 폴더 브랜드 안에서 가장 닮은 상품 찾기.
-- 사용자 승인(2026-12-01). 기존 데이터는 건드리지 않는다(칸 추가만).
-- 저장: halfvec(16비트) — 2.8만 개 × 512칸 × 2바이트 ≈ 29MB.
-- 인덱스는 두지 않는다: 내 폴더 브랜드로 먼저 거르면 많아야 수만 개라 전부 비교해도 빠르고, 근사 인덱스(HNSW)는
--   거르기와 같이 쓰면 결과가 덜 나오는 문제가 있다.

create extension if not exists vector with schema extensions;

alter table product_group add column if not exists embedding extensions.halfvec(512);
alter table product_group add column if not exists embedded_at timestamptz; -- 계산한 시각(사진이 바뀌면 다시 계산하려고)

-- q: 올린 사진의 임베딩, brand_ids: 내 폴더 브랜드, k: 몇 개
-- product_group 읽기 정책(RLS)을 그대로 따른다(security invoker).
create or replace function match_products(q extensions.halfvec(512), brand_ids text[], k int default 30)
returns table (id bigint, similarity double precision)
language sql stable security invoker
set search_path = public, extensions
as $$
  select g.id, 1 - (g.embedding <=> q) as similarity
  from product_group g
  where g.embedding is not null
    and g.brand_id = any (brand_ids)
    and g.min_price > 0
  order by g.embedding <=> q
  limit least(greatest(k, 1), 60);
$$;

grant execute on function match_products(extensions.halfvec, text[], int) to anon, authenticated;
