# 현황 — 최종 확인: 2026-12-01(월)
> 덮어쓰기 문서. 지금 상태만 6KB 이하로 쓴다(`wc -c docs/STATUS.md`). 지난 일은 `docs/buildlog/`에. `/wrap`이 갱신한다.

## 0. 한 줄
초대 기반으로 운영 중인 모바일 우선 PWA(https://myselectshop.vercel.app). 홈 대시보드·추천·최신순 기준을 다듬었고, 가상 피팅(여러 벌 한 번에) 품질 시험까지 함.

## 1. 다음 첫 작업
#23 가상 피팅 — 무료 시험(Gemini 웹)에서 모자·상의·하의·신발 4벌 한 번에 입히기 성공. 실제 기능은 유료 API 선불 충전(최소 8,000원)이 있어야 해서 사용자 결정 대기. 그 전에 할 수 있는 것: 화면(전신사진 올리기·위시리스트에서 4칸 고르기)과 서버 함수 뼈대를 만들고 API는 꺼 둔 채로 두기.
안전망: `npm run check`·`npm run ui-smoke`(14)·`node scripts/ui-touch.mjs`(138, 약 10분·백그라운드)·`test:taxonomy`·`test:search`·`test:first-seen`·`test:shop-signals`.

## 2. ▶ 사용자 할 일
- (선택) 가상 피팅을 실제 기능으로 하려면 Google AI Studio(https://ai.studio/projects)에서 선불 충전. 지출 한도 "tryon-test-500won"(Gemini API, 월 500원)이 걸려 있어 그 이상은 멈춤. 시험 스크립트도 최대 8장(`scripts/tryon-test.mjs`).

## 3. 안 되는 것 — 정직하게
- 자체 제작 화면 쇼핑몰은 등록해도 자동 판별이 안 된다. 지금은 사람이 보고 `platform=load_more`(더 보기 화면 어댑터)로 바꿔야 수집됨(#24). 예: thisisneverthat(12-01 새벽 수집 579개 정상).
- "더 보기" 어댑터와 첫 수집부터 있던 흔적 없는 상품은 등록 일시를 모른다 → 최신순 맨 아래(D-16 ④).
- 협업 필터링 추천은 사용자 3명뿐이라 비중 6%(D-15). 사용자가 늘수록 커짐.
- 휴대폰 실기기(특히 아이폰 사파리)로는 인트로 위치·카드 모서리를 에이전트가 직접 확인 못 함.

## 4. 어디에 뭐가 있나
| 무엇 | 어디(경로·URL) | 상태 |
|---|---|---|
| 규약 | `AGENTS.md` | 유효 |
| 할 일 | `docs/TASKS.md` | 유효 |
| 결정 | `docs/DECISIONS.md`(D-13 화보 사진·D-14/15 추천·D-16 최신순) | 유효 |
| 작업 일지 | `docs/buildlog/2026-12.md`, `2026-11.md` | 유효 |
| 대시보드 화보 사진 목록 | `web/index.html` 머리 `window.HERO_PICS`(Unsplash 무료) | 유효 |
| 브랜드 스타일 태그 | `web/brand-styles.json`(새 브랜드 등록 시 한 줄 추가) | 유효 |
| 최신순 바로잡기 | `src/fix-unknown-listed.js`, 백업 `data/backup/first-seen-20261127-1153.json` | 1회 적용 끝 |
| 매일 수집 | `.github/workflows/collect.yml`(KST 05:00) | 11-28~12-01 연속 성공 |
| 저장소 | https://github.com/gjssk159-sudo/style-finder | 유효 |
