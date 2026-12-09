-- #26 3단계(사용자 승인 2026-12-09): product_group 의 옛 임베딩 칸을 지우고 표를 압축한다.
-- 전제: 1단계(embedding-split.sql)로 29,726개가 product_embedding 에 복사됨을 확인(12-09, 원래_칸 = 새_표),
--       화면·수집 코드는 새 표만 쓴다(0509386 배포). 계획: docs/tasks/T-26.md
-- Supabase SQL Editor 에서 ①과 ②를 **따로** 실행한다(VACUUM 은 다른 명령과 한 번에 실행할 수 없다).

-- ① 옛 칸 지우기 — 이 칸을 쓰는 뷰·함수가 남아 있으면 오류로 멈춘다(그대로 두고 알릴 것)
alter table product_group drop column if exists embedding;
alter table product_group drop column if exists embedded_at;

-- ② 표 다시 쓰기(지운 칸의 공간·매일 수집으로 쌓인 빈 공간 회수). 수십 초 이내, 그동안 상품 조회가 잠깐 기다릴 수 있다.
-- vacuum full analyze product_group;

-- ③ 확인: 표 크기(12-09 정리 전: 본문 80MB, 전체 99MB)
-- select pg_size_pretty(pg_relation_size('product_group')) as 상품표_본문, pg_size_pretty(pg_total_relation_size('product_group')) as 상품표_전체;
