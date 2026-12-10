// 쇼핑몰 상품 목록에 섞여 있는 "상품이 아닌 것"(개인 결제창, 배송비, 포장·쇼핑백 추가 등)을 거른다.
// 2026-12-10 사용자 제보: OHOTORO "교환 배송비"(3,000원)가 상품으로 보임. 같은 날 DB에서 개인결제창 6건·쇼핑백 1건도 찾음.
// 진짜 상품을 잘못 거르지 않게 이름이 분명한 것만, 포장·쇼핑백은 값이 싼 것(1만 원 이하)만 거른다.
const ALWAYS = [
  /개인\s*결제/,
  /결제\s*(창|페이지|용)/,
  /(추가|차액|부분)\s*결제/,
  /(교환|반품|왕복|추가|도서\s*산간|제주)\s*(배송|택배)\s*(비|료)/,
  /^\s*(배송|택배)\s*(비|료)/,
  /(배송|택배)\s*(비|료)\s*(결제|추가)/,
  /^\s*(test|테스트|임시)\s*(상품)?\s*$/i,
];
const CHEAP = [
  /(선물|기프트)\s*포장/,
  /쇼핑\s*백|shopping\s*bag/i,
  /포장\s*(박스|비)/,
];

export function isNotProduct(item) {
  const t = String(item?.title || '');
  if (ALWAYS.some((re) => re.test(t))) return true;
  const price = Number(item?.price ?? item?.min_price ?? Infinity);
  return price <= 10000 && CHEAP.some((re) => re.test(t));
}
