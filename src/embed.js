// #25 상품 사진 임베딩 채우기: 임베딩이 아직 없는 상품만 골라 사진을 받아 계산해 저장한다(매일 적재 뒤, GitHub Actions).
// #26: 임베딩은 product_group 이 아니라 별도 표 product_embedding 에 둔다(상품 표를 가볍게 — supabase/embedding-split.sql).
// 모델·정규화는 화면(web/vfind.js)과 같아야 비교가 맞다 → src/lib/embed-model.js (MobileCLIP S0 fp16, 512칸, 길이 1).
// 실행: node src/embed.js [--max=8000] [--concurrency=4]
//   --max: 한 번에 계산할 최대 개수(처음 2.8만 개는 며칠에 나눠 채운다). 사진을 못 받는 상품은 건너뛰고 다음 날 다시 시도.
import { getSupabaseAdmin } from './lib/supabase.js';
import { embedImage, loadModel } from './lib/embed-model.js';

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? Number(a.split('=')[1]) : d; };
const MAX = arg('max', 8000);
const CONC = arg('concurrency', 4);
const sb = getSupabaseAdmin();

// 작은 사진으로 받기(모델 입력은 256px) — 사진 중계(wp.com)를 먼저, 안 되면 원래 주소
const small = (u) => { try { const x = new URL(u); return `https://i0.wp.com/${x.host}${x.pathname}${x.search}${x.search ? '&' : '?'}w=320`; } catch { return u; } };

async function targets() {
  const rows = [];
  for (let from = 0; rows.length < MAX; from += 1000) {
    const { data, error } = await sb.from('product_group').select('id,image,product_embedding(id)')
      .is('product_embedding', null).gt('min_price', 0) // 새 표에 줄이 없는 상품만(anti-join).not('image', 'is', null).neq('image', '')
      .order('id', { ascending: false }).range(from, from + 999);
    if (error) throw new Error('대상 조회 실패: ' + error.message);
    rows.push(...data.filter((r) => /^https?:/i.test(r.image)));
    if (data.length < 1000) break;
  }
  return rows.slice(0, MAX);
}

const t0 = Date.now();
await loadModel();
const list = await targets();
console.log(`임베딩 계산 대상: ${list.length}개 (최대 ${MAX})`);
let ok = 0, fail = 0, i = 0;
async function worker() {
  while (i < list.length) {
    const r = list[i++];
    try {
      let v;
      try { v = await embedImage(small(r.image)); } catch { v = await embedImage(r.image); }
      const { error } = await sb.from('product_embedding').upsert({ id: r.id, embedding: JSON.stringify(v), embedded_at: new Date().toISOString() });
      if (error) throw error;
      ok++;
    } catch { fail++; }
    if ((ok + fail) % 500 === 0) console.log(`  ${ok + fail}/${list.length} (성공 ${ok}, 실패 ${fail}) ${((Date.now() - t0) / 60000).toFixed(1)}분`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log(`완료: 성공 ${ok}개, 실패 ${fail}개, ${((Date.now() - t0) / 60000).toFixed(1)}분`);
