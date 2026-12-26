// #25 사진으로 내 폴더에서 비슷한 옷 찾기. (글로 찾기는 12-23 사용자 결정으로 뺌 — 홈 검색과 겹치고 결과가 엉터리)
// 올린 사진은 서버로 보내지 않는다 — 휴대폰(브라우저) 안에서 AI 모델(MobileCLIP S0)로
// 512개 숫자(임베딩)로 바꾼 뒤, DB 함수 match_products 로 내 폴더 브랜드 상품 중 가장 닮은 것을 찾는다.
// 상품 쪽 임베딩은 매일 수집 뒤 같은 모델로 계산해 둔다(src/embed.js, src/lib/embed-model.js) — 모델·정규화가 같아야 비교가 맞다.
// 정확도를 올리는 장치(12-23): ① 사진에서 찾을 부분만 네모로 잘라 계산 ② 고른 옷 종류로만 찾기(match_products_v2)
// ③ 1등과 많이 차이 나는 것은 빼서 억지로 채우지 않기 ④ 고른 부분의 색을 사진에서 읽어 상품 사진 색과 비교(다를수록 뒤로, 아주 다르면 뺌) ⑤ 이름이 같은 상품은 하나만.
(() => {
  const $ = (id) => document.getElementById(id);
  const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
  const MODEL_ID = 'Xenova/mobileclip_s0';

  // 실패하면 다음에 다시 받도록 기억을 지우는 한 번만 실행
  const once = (get) => { let p = null; return (...a) => (p ||= get(...a).catch((e) => { p = null; throw e; })); };
  const getLib = once(async () => { const T = await import(LIB); T.env.allowLocalModels = false; return T; });
  const progressOf = (onProgress) => {
    const files = {};
    return (p) => {
      if (p.status !== 'progress' || !p.total) return;
      files[p.file] = [p.loaded, p.total];
      const [l, t] = Object.values(files).reduce((s, [a, b]) => [s[0] + a, s[1] + b], [0, 0]);
      if (onProgress) onProgress(Math.round((l / t) * 100));
    };
  };
  const loadVision = once(async (onProgress) => {
    const T = await getLib();
    const progress_callback = progressOf(onProgress);
    const processor = await T.AutoProcessor.from_pretrained(MODEL_ID, { progress_callback });
    const model = await T.CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, { dtype: 'fp16', progress_callback }); // q8은 사진 결과가 망가짐(src/lib/embed-model.js 참고)
    return { T, processor, model };
  });

  const unit = (data) => { const a = Array.from(data); const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };

  async function embed(blob, onProgress) {
    const { T, processor, model } = await loadVision(onProgress);
    const image = await T.RawImage.fromBlob(blob);
    const { image_embeds } = await model(await processor(image));
    return unit(image_embeds.data);
  }

  // ── 색(12-26 개선): 이름에 적힌 색이 아니라 사진에서 직접 읽는다(모자는 72%가 이름에 색이 없음 — 실측 12-26).
  // 대표색 = 가장자리(배경)와 다른 픽셀 중 비슷한 색끼리 묶은 가장 큰 덩어리의 평균(Lab, 사람 눈에 가까운 색 공간).
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lab = (r, g, b) => {
    const R = lin(r), G = lin(g), B = lin(b);
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047), y = f(R * 0.2126 + G * 0.7152 + B * 0.0722), z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function mainLab(px, w, h) {
    const at = (x, y) => { const i = (y * w + x) * 4; return lab(px[i], px[i + 1], px[i + 2]); };
    const border = [];
    for (let x = 0; x < w; x++) border.push(at(x, 0), at(x, h - 1));
    for (let y = 0; y < h; y++) border.push(at(0, y), at(w - 1, y));
    const bg = [0, 1, 2].map((k) => border.map((p) => p[k]).sort((a, b) => a - b)[border.length >> 1]);
    const all = [], fg = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = at(x, y); all.push(p); if (dE(p, bg) > 14) fg.push(p); }
    const pts = fg.length >= all.length * 0.05 ? fg : all;
    const bins = new Map();
    for (const p of pts) { const k = p.map((v) => Math.round(v / 12)).join(); const o = bins.get(k) || { n: 0, s: [0, 0, 0] }; o.n++; for (let m = 0; m < 3; m++) o.s[m] += p[m]; bins.set(k, o); }
    let best = null;
    for (const k of bins.keys()) {
      const [a, c, d] = k.split(',').map(Number); let n = 0; const s = [0, 0, 0];
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let l = -1; l <= 1; l++) { const o = bins.get([a + i, c + j, d + l].join()); if (o) { n += o.n; for (let m = 0; m < 3; m++) s[m] += o.s[m]; } }
      if (!best || n > best.n) best = { n, c: s.map((v) => v / n) };
    }
    return best ? best.c : null;
  }
  // 그림(canvas·img) → 대표색. 작게 줄여(최대 48px) 계산한다.
  function labOf(src) {
    const k = Math.min(1, 48 / Math.max(src.width || src.naturalWidth, src.height || src.naturalHeight));
    const w = Math.max(1, Math.round((src.width || src.naturalWidth) * k)), h = Math.max(1, Math.round((src.height || src.naturalHeight) * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0, w, h);
    return mainLab(g.getImageData(0, 0, w, h).data, w, h);
  }
  // 상품 사진 작은 썸네일(64px)을 받아 대표색 계산. 썸네일 서버(wp.com)가 다른 사이트 읽기를 허용한다(Access-Control-Allow-Origin: *).
  const labCache = new Map();
  function productLab(url) {
    if (!/^https?:/i.test(url || '')) return Promise.resolve(null);
    if (labCache.has(url)) return labCache.get(url);
    const p = new Promise((res) => {
      let u; try { const x = new URL(url); u = `https://i0.wp.com/${x.host}${x.pathname}${x.search}${x.search ? '&' : '?'}w=64&quality=75&strip=all`; } catch { res(null); return; }
      const im = new Image(); im.crossOrigin = 'anonymous';
      const t = setTimeout(() => res(null), 5000);
      im.onload = () => { clearTimeout(t); try { res(labOf(im)); } catch { res(null); } };
      im.onerror = () => { clearTimeout(t); res(null); };
      im.src = u;
    });
    labCache.set(url, p);
    return p;
  }

  // ── 걸러서 줄 세우기
  // 이름이 같은 상품은 하나만, 1등보다 많이 낮은 것은 빼고, 색이 다를수록 뒤로·아주 다르면 뺀다.
  // 색 무게 0.006/ΔE: 빨간 방울 비니로 찾을 때 파랑·검정·네이비가 위에서 빠지는 값(실측 12-26). ΔE = 색 차이(0~100, 20 넘으면 다른 색으로 보임).
  const KEEP_GAP = 0.09;   // 1등 점수에서 이만큼 넘게 낮으면 "닮지 않음"으로 보고 뺀다(실측 2026-12-23)
  const MIN_TOP = 0.55;    // 1등조차 이보다 낮으면 "비슷한 상품이 없습니다"
  const COLOR_W = 0.006, FAR = 40, UNKNOWN = 30;
  const normTitle = (t) => String(t || '').toLowerCase().replace(/[\s\-_/()[\].,]+/g, '');
  function rank(rows, qLab) {
    const seen = new Set(), list = [];
    for (const r of rows.slice().sort((a, b) => b.similarity - a.similarity)) {
      const k = normTitle(r.title) || 'id' + r.id;
      if (seen.has(k)) continue;
      seen.add(k);
      const d = qLab && r.lab ? dE(qLab, r.lab) : UNKNOWN;
      list.push({ id: r.id, sim: r.similarity, d, s: r.similarity - (qLab ? COLOR_W * Math.min(d, 60) : 0) });
    }
    if (!list.length) return [];
    const top = list[0].sim;
    if (top < MIN_TOP) return [];
    let keep = list.filter((r) => r.sim >= top - KEEP_GAP);
    if (qLab) { const near = keep.filter((r) => r.d <= FAR); if (near.length >= 6) keep = near; } // 색이 아주 다른 것은 뺀다(비슷한 색이 6개 이상 있을 때)
    return keep.sort((a, b) => b.s - a.s).slice(0, 40).map((r) => r.id);
  }
  window.vfindRank = rank; // 시험용
  window.vfindLab = (rgb) => lab(...rgb); // 시험용

  // ── 화면 상태
  let file = null, img = null, kind = null;
  let box = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 }; // 사진 안 비율(0~1)

  function setState(text, busy) {
    const s = $('vfState');
    if (!s) return;
    s.textContent = text;
    s.hidden = !text;
    const st = $('vfStage');
    if (st) st.classList.toggle('busy', !!busy);
  }

  function canSearch() {
    if (typeof currentUser === 'undefined' || !currentUser) { setState('로그인하면 내 폴더에서 찾을 수 있습니다.'); return false; }
    if (!myFolderIds.length) { setState('내 폴더에 브랜드를 먼저 담아 주십시오.'); return false; }
    return true;
  }

  // 사진이 칸 안에 실제로 그려진 자리(object-fit: contain 이라 위아래나 양옆이 빈다)
  function imgRect() {
    const c = $('vfCrop').getBoundingClientRect();
    const iw = img ? img.naturalWidth : 1, ih = img ? img.naturalHeight : 1;
    const k = Math.min(c.width / iw, c.height / ih) || 1;
    const w = iw * k, h = ih * k;
    return { left: (c.width - w) / 2, top: (c.height - h) / 2, w, h, cl: c.left, ct: c.top };
  }
  function drawBox() {
    const r = imgRect(), b = $('vfBox');
    b.style.left = r.left + box.x * r.w + 'px'; b.style.top = r.top + box.y * r.h + 'px';
    b.style.width = box.w * r.w + 'px'; b.style.height = box.h * r.h + 'px';
  }

  // 네모 끌기: 안쪽을 끌면 옮기고, 모서리를 끌면 크기 바꾸기. 손가락·마우스 모두(pointer)
  let drag = null;
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest && e.target.closest('#vfBox');
    if (!b) return;
    e.preventDefault();
    const h = e.target.dataset && e.target.dataset.h;
    drag = { h: h || 'move', sx: e.clientX, sy: e.clientY, start: { ...box }, r: imgRect() };
    try { b.setPointerCapture(e.pointerId); } catch {}
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.sx) / drag.r.w, dy = (e.clientY - drag.sy) / drag.r.h, s = drag.start, MIN = 0.12;
    const cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    let { x, y, w, h } = s;
    if (drag.h === 'move') { x = cl(s.x + dx, 0, 1 - s.w); y = cl(s.y + dy, 0, 1 - s.h); }
    else {
      if (drag.h.includes('w')) { x = cl(s.x + dx, 0, s.x + s.w - MIN); w = s.x + s.w - x; }
      if (drag.h.includes('e')) { w = cl(s.w + dx, MIN, 1 - s.x); }
      if (drag.h.includes('n')) { y = cl(s.y + dy, 0, s.y + s.h - MIN); h = s.y + s.h - y; }
      if (drag.h.includes('s')) { h = cl(s.h + dy, MIN, 1 - s.y); }
    }
    box = { x, y, w, h };
    drawBox();
  });
  const endDrag = () => { drag = null; };
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', () => { if (img && !$('vfStage').hidden) drawBox(); });

  // 고른 부분만 잘라 그림으로(긴 쪽 최대 640px — 모델은 256px로 줄여 보므로 충분)
  function cropCanvas() {
    const sx = box.x * img.naturalWidth, sy = box.y * img.naturalHeight, sw = box.w * img.naturalWidth, sh = box.h * img.naturalHeight;
    const k = Math.min(1, 640 / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
    c.getContext('2d', { willReadFrequently: true }).drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }

  function reset() {
    const pv = $('vfPreview');
    if (pv.src.startsWith('blob:')) URL.revokeObjectURL(pv.src);
    pv.removeAttribute('src');
    file = null; img = null; kind = null;
    $('vfStage').hidden = true; $('vfDrop').hidden = false;
    for (const b of $('vfKinds').querySelectorAll('[data-kind]')) b.setAttribute('aria-checked', 'false');
    $('vfGo').disabled = true;
    setState('');
  }

  function onPick(f) {
    if (!f || !canSearch()) return;
    file = f;
    const pv = $('vfPreview');
    if (pv.src.startsWith('blob:')) URL.revokeObjectURL(pv.src);
    pv.onload = () => { img = pv; box = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 }; drawBox(); };
    pv.src = URL.createObjectURL(f);
    $('vfDrop').hidden = true; $('vfStage').hidden = false;
    setState(kind ? '' : '찾을 옷 종류를 골라 주십시오.');
    // 모델을 미리 받아 두면 "찾기"를 눌렀을 때 바로 된다
    if (!window.__vfindStub) loadVision().catch(() => {});
  }

  async function onGo() {
    if (!file || !kind || !canSearch()) return;
    if (!img || !img.naturalWidth) { setState('사진을 여는 중입니다. 잠시 뒤 다시 눌러 주십시오.'); return; }
    const T = window.StyleFinderTaxonomy;
    const cats = T ? T.expandSelection(kind) : [];
    const label = $('vfKinds').querySelector(`[data-kind="${kind}"]`).textContent;
    try {
      setState('AI 준비 중… (처음 한 번만 약 23MB를 받습니다)', true);
      const c = cropCanvas();
      const qLab = labOf(c);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
      const run = window.__vfindStub || embed; // 화면 검사에서는 모델 대신 가짜 계산
      const v = await run(blob, (pct) => setState(`AI 준비 중… ${pct}% (처음 한 번만 약 23MB)`, true));
      setState('비슷한 옷을 찾는 중…', true);
      const { data, error } = await sb.rpc('match_products_v2', { q: JSON.stringify(v), brand_ids: myFolderIds, cats: cats.length ? cats : null, k: 100 });
      if (error) throw error;
      const rows = data || [];
      // 후보 상품의 이름·사진을 받아 같은 이름 겹침을 빼고, 사진에서 색을 읽는다
      setState('색을 맞춰 보는 중…', true);
      const { data: info } = rows.length ? await sb.from('product_group').select('id,title,image').in('id', rows.map((r) => r.id)) : { data: [] };
      const byId = new Map((info || []).map((x) => [x.id, x]));
      await Promise.all(rows.map(async (r) => { const x = byId.get(r.id) || {}; r.title = x.title; r.lab = await productLab(x.image); }));
      const ids = rank(rows, qLab);
      if (!ids.length) { setState(`내 폴더의 ${label} 중에는 닮은 상품이 없습니다. 네모를 옷에 맞게 줄이거나 다른 종류를 골라 보십시오.`); return; }
      setState('');
      if (window.hideAiView) window.hideAiView();
      if (window.showCurated) window.showCurated(`사진과 닮은 ${label}`, ids);
      const chips = $('chips');
      if (chips) chips.scrollIntoView({ block: 'start' });
    } catch (e) {
      setState('찾지 못했습니다. 잠시 뒤 다시 해 주십시오. (' + String((e && e.message) || e).slice(0, 60) + ')');
    }
  }

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'vfFile') { onPick(e.target.files && e.target.files[0]); e.target.value = ''; }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest) return;
    if (e.target.closest('#vfClear')) { reset(); return; } // 올린 사진 지우기(12-10 사용자 요청)
    const k = e.target.closest('#vfKinds [data-kind]');
    if (k) {
      kind = k.dataset.kind;
      for (const b of $('vfKinds').querySelectorAll('[data-kind]')) b.setAttribute('aria-checked', String(b === k));
      $('vfGo').disabled = false;
      setState('');
      return;
    }
    if (e.target.closest('#vfGo')) onGo();
  });
  // AI 화면 머리 배경: 내 폴더 최근 상품 사진 16장(브랜드를 번갈아 골라 한 브랜드만 몰리지 않게). 폴더가 바뀌면 다시 채운다.
  const escAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let mosaicSig = '';
  async function fillMosaic() {
    const m = $('aiMosaic');
    if (!m || typeof myFolderIds === 'undefined' || !myFolderIds.length) return;
    const sig = myFolderIds.slice().sort().join(',');
    if (sig === mosaicSig) return;
    mosaicSig = sig;
    const { data, error } = await sb.from('product_group').select('image,brand_id').in('brand_id', myFolderIds).gt('min_price', 0).eq('in_stock', true)
      .not('image', 'is', null).neq('image', '').not('image', 'like', '%echosting.cafe24.com/thumb/%').order('first_seen_at', { ascending: false }).limit(80);
    if (error) throw error;
    const by = new Map();
    for (const x of data || []) { if (!/^https?:/i.test(x.image || '')) continue; if (!by.has(x.brand_id)) by.set(x.brand_id, []); by.get(x.brand_id).push(x.image); }
    const lists = [...by.values()], pick = [];
    for (let i = 0; pick.length < 16 && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && pick.length < 16) pick.push(l[i]);
    if (!pick.length) { mosaicSig = ''; return; }
    const src = (u) => (typeof thumbUrl === 'function' ? thumbUrl(u) : u);
    m.innerHTML = Array.from({ length: 16 }, (_, i) => `<img src="${escAttr(src(pick[i % pick.length]))}" alt="" decoding="async">`).join('');
  }
  const aiView = $('aiView');
  if (aiView) new MutationObserver(() => { if (!aiView.hidden) fillMosaic().catch(() => { mosaicSig = ''; }); }).observe(aiView, { attributes: true, attributeFilter: ['hidden'] });

  window.vfindEmbed = embed; // 시험용
})();
