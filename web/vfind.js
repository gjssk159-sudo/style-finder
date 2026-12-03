// #25 사진이나 글 묘사로 내 폴더에서 비슷한 옷 찾기.
// 올린 사진·적은 글은 서버로 보내지 않는다 — 휴대폰(브라우저) 안에서 AI 모델(MobileCLIP S0)로
// 512개 숫자(임베딩)로 바꾼 뒤, DB 함수 match_products 로 내 폴더 브랜드 상품 중 가장 닮은 것을 찾는다.
// 상품 쪽 임베딩은 매일 수집 뒤 같은 모델로 계산해 둔다(src/embed.js, src/lib/embed-model.js) — 모델·정규화가 같아야 비교가 맞다.
// 글 모델은 영어만 알아들어서, 한국어 옷 낱말은 아래 사전(KO)으로 영어로 바꿔 넣는다.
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
  const loadText = once(async (onProgress) => {
    const T = await getLib();
    const progress_callback = progressOf(onProgress);
    const tokenizer = await T.AutoTokenizer.from_pretrained(MODEL_ID, { progress_callback });
    const model = await T.CLIPTextModelWithProjection.from_pretrained(MODEL_ID, { dtype: 'q8', progress_callback }); // 글 쪽 q8은 fp16과 결과가 거의 같고 절반 크기(약 43MB)
    return { tokenizer, model };
  });

  const unit = (data) => { const a = Array.from(data); const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };

  async function embed(file, onProgress) {
    const { T, processor, model } = await loadVision(onProgress);
    const image = await T.RawImage.fromBlob(file);
    const { image_embeds } = await model(await processor(image));
    return unit(image_embeds.data);
  }

  async function embedText(english, onProgress) {
    const { tokenizer, model } = await loadText(onProgress);
    const { text_embeds } = await model(tokenizer([english], { padding: 'max_length', truncation: true }));
    return unit(text_embeds.data);
  }

  // 한국어 옷 낱말 → 영어. 긴 낱말부터 맞춘다(예: "숏패딩"이 "패딩"보다 먼저).
  const KO = {
    // 색
    '검정색': 'black', '검은색': 'black', '검정': 'black', '검은': 'black', '블랙': 'black', '흰색': 'white', '하얀': 'white', '흰': 'white', '화이트': 'white',
    '회색': 'gray', '그레이': 'gray', '차콜': 'charcoal', '네이비': 'navy', '남색': 'navy', '하늘색': 'light blue', '스카이': 'sky blue', '파란': 'blue', '파랑': 'blue', '블루': 'blue',
    '빨간': 'red', '빨강': 'red', '레드': 'red', '버건디': 'burgundy', '와인': 'burgundy', '분홍': 'pink', '핑크': 'pink', '노란': 'yellow', '노랑': 'yellow', '옐로우': 'yellow',
    '초록': 'green', '녹색': 'green', '그린': 'green', '카키': 'khaki', '올리브': 'olive', '베이지': 'beige', '아이보리': 'ivory', '크림': 'cream', '갈색': 'brown', '브라운': 'brown',
    '카멜': 'camel', '오렌지': 'orange', '주황': 'orange', '보라': 'purple', '퍼플': 'purple', '민트': 'mint', '실버': 'silver', '은색': 'silver', '골드': 'gold', '금색': 'gold',
    '연청': 'light wash denim', '중청': 'mid blue denim', '진청': 'dark indigo denim', '흑청': 'black denim',
    // 소재·무늬
    '데님': 'denim', '니트': 'knit', '울': 'wool', '모직': 'wool', '캐시미어': 'cashmere', '가죽': 'leather', '레더': 'leather', '스웨이드': 'suede', '코듀로이': 'corduroy', '골덴': 'corduroy',
    '플리스': 'fleece', '후리스': 'fleece', '나일론': 'nylon', '린넨': 'linen', '코튼': 'cotton', '면': 'cotton', '시어링': 'shearling', '퍼': 'fur', '벨벳': 'velvet', '새틴': 'satin', '트위드': 'tweed', '메쉬': 'mesh', '시스루': 'sheer',
    '스트라이프': 'striped', '줄무늬': 'striped', '체크': 'plaid check', '도트': 'polka dot', '땡땡이': 'polka dot', '꽃무늬': 'floral', '플로럴': 'floral', '카모': 'camouflage', '밀리터리': 'military',
    '그래픽': 'graphic print', '로고': 'logo', '레터링': 'lettering print', '무지': 'plain solid', '퀼팅': 'quilted', '누빔': 'quilted', '워싱': 'washed', '빈티지': 'vintage', '자수': 'embroidered', '프린팅': 'printed',
    // 핏·모양
    '오버사이즈': 'oversized', '오버핏': 'oversized', '세미와이드': 'relaxed', '와이드': 'wide leg', '슬림': 'slim', '스트레이트': 'straight', '크롭': 'cropped', '루즈': 'loose', '부츠컷': 'bootcut',
    '롱': 'long', '숏': 'short', '미니': 'mini', '미디': 'midi', '맥시': 'maxi', '하이넥': 'high neck', '터틀넥': 'turtleneck', '폴라': 'turtleneck', '브이넥': 'v-neck', '라운드넥': 'crewneck', '크루넥': 'crewneck',
    '반팔': 'short sleeve', '반소매': 'short sleeve', '긴팔': 'long sleeve', '긴소매': 'long sleeve', '민소매': 'sleeveless', '나시': 'sleeveless', '두꺼운': 'thick', '얇은': 'thin', '경량': 'lightweight', '집업': 'zip-up', '후드': 'hooded',
    // 옷 종류
    '숏패딩': 'short down puffer jacket', '롱패딩': 'long down puffer coat', '패딩조끼': 'padded vest', '패딩베스트': 'padded vest', '패딩': 'down puffer jacket', '다운': 'down', '코트': 'coat', '트렌치': 'trench coat',
    '자켓': 'jacket', '재킷': 'jacket', '점퍼': 'jacket', '블레이저': 'blazer', '바람막이': 'windbreaker', '블루종': 'blouson jacket', '항공점퍼': 'bomber jacket', '야상': 'field jacket', '무스탕': 'shearling jacket',
    '트랙탑': 'track jacket', '져지': 'track jacket', '청자켓': 'denim jacket', '가디건': 'cardigan', '카디건': 'cardigan', '조끼': 'vest', '베스트': 'vest',
    '후드집업': 'zip-up hoodie', '후드티': 'hoodie', '후디': 'hoodie', '맨투맨': 'sweatshirt', '스웨트셔츠': 'sweatshirt', '티셔츠': 't-shirt', '티': 't-shirt', '셔츠': 'shirt', '남방': 'shirt', '블라우스': 'blouse',
    '스웨터': 'sweater', '폴로': 'polo shirt', '청바지': 'denim jeans', '바지': 'pants', '팬츠': 'pants', '슬랙스': 'slacks trousers', '조거': 'jogger pants', '카고': 'cargo pants', '반바지': 'shorts', '쇼츠': 'shorts',
    '치마': 'skirt', '스커트': 'skirt', '원피스': 'dress', '드레스': 'dress', '레깅스': 'leggings', '청': 'denim',
    '운동화': 'sneakers', '스니커즈': 'sneakers', '부츠': 'boots', '구두': 'leather shoes', '로퍼': 'loafers', '샌들': 'sandals', '슬리퍼': 'slippers', '신발': 'shoes',
    '백팩': 'backpack', '배낭': 'backpack', '토트백': 'tote bag', '에코백': 'canvas tote bag', '크로스백': 'crossbody bag', '숄더백': 'shoulder bag', '가방': 'bag',
    '볼캡': 'baseball cap', '야구모자': 'baseball cap', '캡': 'baseball cap', '비니': 'beanie', '버킷햇': 'bucket hat', '벙거지': 'bucket hat', '모자': 'hat',
    '머플러': 'scarf', '목도리': 'scarf', '장갑': 'gloves', '양말': 'socks', '벨트': 'belt', '선글라스': 'sunglasses', '안경': 'glasses', '지갑': 'wallet',
    // 분위기
    '스트릿': 'streetwear', '고프코어': 'gorpcore outdoor', '아웃도어': 'outdoor', '미니멀': 'minimal', '아메카지': 'americana workwear', '워크웨어': 'workwear', '캐주얼': 'casual', '포멀': 'formal tailored', '스포티': 'sporty', '프레피': 'preppy',
  };
  const KEYS = Object.keys(KO).sort((a, b) => b.length - a.length);

  // 돌려주는 값: 영어 문장(못 알아들은 한국어는 버림). 알아들은 말이 하나도 없으면 ''.
  function toEnglish(raw) {
    const s = String(raw || '').toLowerCase().trim();
    const out = [];
    let i = 0, latin = '';
    const flush = () => { if (latin.trim()) out.push(latin.trim()); latin = ''; };
    while (i < s.length) {
      const ch = s[i];
      if (/[a-z0-9\-/]/.test(ch) || (ch === ' ' && latin)) { latin += ch; i++; continue; }
      flush();
      const k = /[가-힣]/.test(ch) && KEYS.find((key) => s.startsWith(key, i));
      if (k) { out.push(KO[k]); i += k.length; } else i++;
    }
    flush();
    return out.length ? 'a photo of ' + out.join(' ') : '';
  }

  function setState(text, busy) {
    const s = $('vfState');
    if (!s) return;
    s.textContent = text;
    s.hidden = !text;
    $('vfDrop').classList.toggle('busy', !!busy);
    const f = $('vfTextForm');
    if (f) f.classList.toggle('busy', !!busy);
  }

  function canSearch() {
    if (typeof currentUser === 'undefined' || !currentUser) { setState('로그인하면 내 폴더에서 찾을 수 있습니다.'); return false; }
    if (!myFolderIds.length) { setState('내 폴더에 브랜드를 먼저 담아 주십시오.'); return false; }
    return true;
  }

  async function search(makeVector, title, size) {
    try {
      setState(`AI 준비 중… (처음 한 번만 약 ${size}MB를 받습니다)`, true);
      const v = await makeVector((pct) => setState(`AI 준비 중… ${pct}% (처음 한 번만 약 ${size}MB)`, true));
      setState('비슷한 옷을 찾는 중…', true);
      const { data, error } = await sb.rpc('match_products', { q: JSON.stringify(v), brand_ids: myFolderIds, k: 40 });
      if (error) throw error;
      const ids = (data || []).map((r) => r.id);
      if (!ids.length) { setState('아직 비슷한 상품을 찾지 못했습니다. 상품 사진 분석이 끝나는 대로 더 많이 찾아 드립니다.'); return; }
      setState('');
      if (window.hideAiView) window.hideAiView();
      if (window.showCurated) window.showCurated(title, ids);
      const chips = $('chips');
      if (chips) chips.scrollIntoView({ block: 'start' });
    } catch (e) {
      setState('찾지 못했습니다. 잠시 뒤 다시 해 주십시오. (' + String((e && e.message) || e).slice(0, 60) + ')');
    }
  }

  function onPick(file) {
    if (!file || !canSearch()) return;
    $('vfPreview').src = URL.createObjectURL(file);
    $('vfPreview').hidden = false;
    const run = window.__vfindStub || embed; // 화면 검사에서는 모델 대신 가짜 계산
    search((p) => run(file, p), '사진으로 찾은 상품', 23);
  }

  function onText(raw) {
    const q = String(raw || '').trim();
    if (!q || !canSearch()) return;
    const english = toEnglish(q);
    if (!english) { setState('알아듣지 못했습니다. "검정 숏패딩", "베이지 니트", "와이드 청바지"처럼 색과 옷 종류를 적어 주십시오.'); return; }
    const run = window.__vfindTextStub || embedText;
    search((p) => run(english, p), `"${q.slice(0, 20)}" 글로 찾은 상품`, 43);
  }

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'vfFile') { onPick(e.target.files && e.target.files[0]); e.target.value = ''; }
  });
  document.addEventListener('submit', (e) => {
    if (e.target && e.target.id === 'vfTextForm') { e.preventDefault(); const q = $('vfText'); q.blur(); onText(q.value); }
  });
  window.vfindEmbed = embed; // 시험용
  window.vfindToEnglish = toEnglish; // 시험용
})();
