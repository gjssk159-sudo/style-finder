# 현황 — 최종 확인: 2026-12-08(화)
> 덮어쓰기 문서. 지금 상태만 6KB 이하로 쓴다(`wc -c docs/STATUS.md`). 지난 일은 `docs/buildlog/`에. `/wrap`이 갱신한다.

## 0. 한 줄
초대 기반으로 운영 중인 모바일 우선 PWA(https://myselectshop.vercel.app). AI 탭에 "사진으로 내 폴더에서 비슷한 옷 찾기"(#25, 12-26 개선: 글로 찾기 뺌·네모로 부분 고르기·옷 종류 8가지로 거름(DB 함수 match_products_v2, supabase/match-v2.sql 적용됨)·1등보다 0.09 넘게 낮으면 뺌·색 계열 가산, 무료·기기 안 분석)를 올렸고, 추천 브랜드는 10곳으로 늘림.

## 1. 다음 첫 작업
12-10 배포: 방문 통계(#27) — Mypage → 운영 → 방문 통계(운영자 2계정만 봄, 공모전 계정은 기록만 제외, 사람 단위로 셈, 30초 새로고침). DB는 supabase/visits.sql(적용됨). 보는 사람은 sf_owner_ids()+visits.js OWNERS, 기록 제외는 sf_excluded_ids()+visits.js NO_TRACK·app.js·index.html 같이.
12-09 배포: PC 메뉴 갇힘·뒤로가기·랭킹 PC 표시(#28, c4bf1b9). 다음은 #27 방문자 실시간 화면(사용자 방식 승인 — 방문 기록 표 SQL은 사용자가 SQL Editor에 붙여넣기).
12-08 배포 완료: 첫 화면 속도(34aea6b)·필터 초기화(2149c30)·글로 찾기 거르기(151561e).
#26 [T-26](tasks/T-26.md) 1·3단계 끝(12-09). 하루 쉰 뒤 첫 화면 재기 + 12-10 새벽 수집 로그에서 새 표(product_embedding) 채움 확인. 그다음 #24 자체 제작 화면 쇼핑몰 자동 판별(등록 함수가 목록 화면의 "Load More" 버튼을 보면 `platform=load_more`로). 시작 전 `supabase/functions/register-brand/` 와 `src/adapters/load-more.js` 를 읽는다.
안전망: `npm run check`·`npm run ui-smoke`(14)·`node scripts/ui-touch.mjs`(148, 약 10분·백그라운드)·`test:taxonomy`·`test:search`·`test:first-seen`·`test:shop-signals`.

## 2. ▶ 사용자 할 일
- 방문 통계: 12-09 켜고 배포 완료(f7e9c5d). 운영자 계정 2개(gmail·naver) 제외
- 참고: 회원 sf***@gmail.com(9-23 가입, 브랜드 77개)은 사용자도 누구인지 모름 → 다른 사람 가입자일 수 있음
- 없음 (선택: 안 쓰는 Google AI Studio 지출 한도 "tryon-test-500won"과 `.env`의 `GEMINI_API_KEY`는 지워도 됨 — 가상 피팅 취소로 쓰지 않음)

## 3. 안 되는 것 — 정직하게
- 서버가 쉬다 깬 첫 조회: 12-09 임베딩 분리·압축 뒤 아직 "하루 쉰 상태"로는 못 재 봄.
- 방문 통계는 12-09부터 쌓임(그 전 방문 수는 알 수 없음). 무료라 최근 1개월만 보임.
- 상품 사진 임베딩(사진 찾기용 숫자)이 31,921개 중 23,220개만 계산됨. 매일 새벽 수집 뒤 최대 8천 개씩 자동으로 채워져 12-05 새벽이면 거의 끝. 그 전엔 분석 안 된 상품이 찾기 결과에 안 나옴.
- 글로 찾기는 AI가 영어만 알아들어 한국어 옷 낱말 사전(`web/vfind.js` `DICT`)으로 바꿔 넣는다. 사전에 없는 말(예: "꾸안꾸", 브랜드명)은 무시됨. 사용자 제보가 오면 낱말을 더한다.
- 찾기 결과 위쪽에 품절 상품이 섞인다("품절 제외"로 뺄 수 있음).
- 자체 제작 화면 쇼핑몰은 등록해도 자동 판별이 안 된다 → 사람이 `platform=load_more`로 바꿔야 수집(#24).
- 첫 수집부터 있던 흔적 없는 상품은 등록 일시를 모른다 → 최신순 맨 아래(D-16 ④).
- 협업 필터링 추천은 사용자 3명뿐이라 비중 6%(D-15).
- 이 PC는 `vcruntime140_1.dll`이 없어 로컬 Node에서 임베딩 모델이 안 돈다 → 모델 시험은 브라우저(Playwright)로.
- 휴대폰 실기기(특히 아이폰 사파리)는 에이전트가 직접 확인 못 함.

## 4. 어디에 뭐가 있나
| 무엇 | 어디(경로·URL) | 상태 |
|---|---|---|
| 규약 | `AGENTS.md` | 유효 |
| 할 일 | `docs/TASKS.md` | 유효 |
| 결정 | `docs/DECISIONS.md`(D-13 화보·D-14/15 추천·D-16 최신순) | 유효 |
| 작업 일지 | `docs/buildlog/2026-12.md` | 유효 |
| 사진·글 찾기 화면 | `web/vfind.js`(모델 로드·한→영 사전·후보 재정렬·AI 화면 사진 격자) | 배포됨 |
| 상품 임베딩 계산 | `src/embed.js`, `src/lib/embed-model.js`(MobileCLIP S0 fp16) | 매일 수집 단계 |
| 임베딩 DB·검색 함수 | `supabase/embedding.sql`(halfvec(512), `match_products`) | 운영 적용됨 |
| 수동 임베딩 | `.github/workflows/embed.yml`(Actions에서 실행) | 유효 |
| 계획 | `docs/tasks/T-25.md` | #25 완료 |
| 대시보드 화보 사진 | `web/index.html` 머리 `window.HERO_PICS` | 유효 |
| 브랜드 스타일 태그 | `web/brand-styles.json` | 유효 |
| 매일 수집 | `.github/workflows/collect.yml`(KST 05:00) | 12-04 성공 |
| 저장소 | https://github.com/gjssk159-sudo/style-finder | 유효 |
