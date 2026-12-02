// #25 사진으로 내 폴더에서 비슷한 옷 찾기.
// 올린 사진은 서버로 보내지 않는다 — 휴대폰(브라우저) 안에서 AI 모델(MobileCLIP S0 fp16, 약 23MB, 처음 한 번만 받음)로
// 512개 숫자(임베딩)로 바꾼 뒤, DB 함수 match_products 로 내 폴더 브랜드 상품 중 가장 닮은 것을 찾는다.
// 상품 쪽 임베딩은 매일 수집 뒤 같은 모델로 계산해 둔다(src/embed.js, src/lib/embed-model.js) — 모델·정규화가 같아야 비교가 맞다.
(() => {
  const $ = (id) => document.getElementById(id);
  const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
  const MODEL_ID = 'Xenova/mobileclip_s0';
  let ready = null;

  function load(onProgress) {
    if (!ready) {
      ready = (async () => {
        const T = await import(LIB);
        T.env.allowLocalModels = false;
        const files = {};
        const progress_callback = (p) => {
          if (p.status !== 'progress' || !p.total) return;
          files[p.file] = [p.loaded, p.total];
          const [l, t] = Object.values(files).reduce((s, [a, b]) => [s[0] + a, s[1] + b], [0, 0]);
          onProgress && onProgress(Math.round((l / t) * 100));
        };
        const processor = await T.AutoProcessor.from_pretrained(MODEL_ID, { progress_callback });
        const model = await T.CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, { dtype: 'fp16', progress_callback }); // q8은 결과가 망가짐(src/lib/embed-model.js 참고)
        return { T, processor, model };
      })().catch((e) => { ready = null; throw e; });
    }
    return ready;
  }

  async function embed(file, onProgress) {
    const { T, processor, model } = await load(onProgress);
    const image = await T.RawImage.fromBlob(file);
    const { image_embeds } = await model(await processor(image));
    const a = Array.from(image_embeds.data);
    const n = Math.hypot(...a) || 1;
    return a.map((x) => x / n);
  }

  function setState(text, busy) {
    const s = $('vfState');
    if (!s) return;
    s.textContent = text;
    s.hidden = !text;
    $('vfDrop').classList.toggle('busy', !!busy);
  }

  async function onPick(file) {
    if (!file) return;
    if (typeof currentUser === 'undefined' || !currentUser) { setState('로그인하면 내 폴더에서 찾을 수 있습니다.'); return; }
    if (!myFolderIds.length) { setState('내 폴더에 브랜드를 먼저 담아 주십시오.'); return; }
    const url = URL.createObjectURL(file);
    $('vfPreview').src = url;
    $('vfPreview').hidden = false;
    try {
      setState('AI 준비 중… (처음 한 번만 약 23MB를 받습니다)', true);
      const run = window.__vfindStub || embed; // 화면 검사에서는 23MB 모델 대신 가짜 계산
      const v = await run(file, (pct) => setState(`AI 준비 중… ${pct}% (처음 한 번만 약 23MB)`, true));
      setState('비슷한 옷을 찾는 중…', true);
      const { data, error } = await sb.rpc('match_products', { q: JSON.stringify(v), brand_ids: myFolderIds, k: 40 });
      if (error) throw error;
      const ids = (data || []).map((r) => r.id);
      if (!ids.length) { setState('아직 비슷한 상품을 찾지 못했습니다. 상품 사진 분석이 끝나는 대로 더 많이 찾아 드립니다.'); return; }
      setState('');
      if (window.hideAiView) window.hideAiView();
      if (window.showCurated) window.showCurated('사진으로 찾은 상품', ids);
      const chips = $('chips');
      if (chips) chips.scrollIntoView({ block: 'start' });
    } catch (e) {
      setState('찾지 못했습니다. 잠시 뒤 다시 해 주십시오. (' + String(e && e.message || e).slice(0, 60) + ')');
    }
  }

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'vfFile') { onPick(e.target.files && e.target.files[0]); e.target.value = ''; }
  });
  window.vfindEmbed = embed; // 시험용
})();
