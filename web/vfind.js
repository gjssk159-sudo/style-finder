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

  // 한국어 옷 설명 → 영어 문장 + 상품 이름에서 찾을 낱말.
  // 낱말을 종류별로 나눠 "a photo of a <색> <모양> <옷>, with <디테일>" 순서로 다시 짠다.
  // 예) "반집업 형태의 검정색 후드" → "a photo of a black half-zip hoodie"
  //     "후드 달린 카키 코트, 주머니 많은" → "a photo of a khaki coat with hood and pockets"
  // 긴 낱말부터 맞춘다(예: "반집업"이 "집업"보다 먼저). "로고 없는"처럼 뒤에 "없는/없이/빼고"가 오면 그 낱말은 뺀다.
  const DICT = {
    color: {
      '검정색': 'black', '검은색': 'black', '검정': 'black', '검은': 'black', '블랙': 'black', '흰색': 'white', '하얀색': 'white', '하얀': 'white', '흰': 'white', '화이트': 'white', '오프화이트': 'off white',
      '회색': 'gray', '그레이': 'gray', '차콜': 'charcoal', '멜란지': 'heather gray', '네이비': 'navy', '남색': 'navy', '하늘색': 'light blue', '스카이': 'sky blue', '파란색': 'blue', '파란': 'blue', '파랑': 'blue', '블루': 'blue',
      '빨간색': 'red', '빨간': 'red', '빨강': 'red', '레드': 'red', '버건디': 'burgundy', '와인': 'burgundy', '분홍색': 'pink', '분홍': 'pink', '핑크': 'pink', '노란색': 'yellow', '노란': 'yellow', '노랑': 'yellow', '옐로우': 'yellow',
      '초록색': 'green', '초록': 'green', '녹색': 'green', '그린': 'green', '카키': 'khaki', '올리브': 'olive', '베이지': 'beige', '아이보리': 'ivory', '크림': 'cream', '갈색': 'brown', '브라운': 'brown',
      '카멜': 'camel', '오렌지': 'orange', '주황': 'orange', '보라색': 'purple', '보라': 'purple', '퍼플': 'purple', '민트': 'mint', '실버': 'silver', '은색': 'silver', '골드': 'gold', '금색': 'gold',
      '연청': 'light wash', '중청': 'mid blue', '진청': 'dark indigo', '흑청': 'black wash',
    },
    mod: {
      // 소재·무늬
      '데님': 'denim', '니트': 'knit', '울': 'wool', '모직': 'wool', '캐시미어': 'cashmere', '가죽': 'leather', '레더': 'leather', '스웨이드': 'suede', '코듀로이': 'corduroy', '골덴': 'corduroy',
      '플리스': 'fleece', '후리스': 'fleece', '나일론': 'nylon', '린넨': 'linen', '코튼': 'cotton', '면': 'cotton', '시어링': 'shearling', '벨벳': 'velvet', '새틴': 'satin', '트위드': 'tweed', '메쉬': 'mesh', '시스루': 'sheer',
      '스트라이프': 'striped', '줄무늬': 'striped', '체크': 'plaid', '도트': 'polka dot', '땡땡이': 'polka dot', '꽃무늬': 'floral', '플로럴': 'floral', '카모': 'camouflage', '밀리터리': 'military',
      '그래픽': 'graphic', '레터링': 'lettering', '무지': 'plain', '퀼팅': 'quilted', '누빔': 'quilted', '워싱': 'washed', '빈티지': 'vintage', '자수': 'embroidered', '프린팅': 'printed', '배색': 'color block', '투톤': 'two-tone',
      '케이블': 'cable knit', '꽈배기': 'cable knit', '골지': 'ribbed', '와플': 'waffle', '헤링본': 'herringbone', '페이즐리': 'paisley', '아가일': 'argyle', '노르딕': 'nordic pattern', '레오파드': 'leopard', '호피': 'leopard',
      // 핏·모양·길이
      '오버사이즈': 'oversized', '오버핏': 'oversized', '세미와이드': 'relaxed', '와이드': 'wide', '슬림': 'slim', '스트레이트': 'straight', '크롭': 'cropped', '루즈': 'loose', '부츠컷': 'bootcut', '박시': 'boxy', '테이퍼드': 'tapered',
      '롱': 'long', '숏': 'short', '미니': 'mini', '미디': 'midi', '맥시': 'maxi', '하이넥': 'high neck', '터틀넥': 'turtleneck', '폴라': 'turtleneck', '목폴라': 'turtleneck', '브이넥': 'v-neck', '라운드넥': 'crewneck', '크루넥': 'crewneck', '모크넥': 'mock neck', '스탠드넥': 'stand collar',
      '반팔': 'short sleeve', '반소매': 'short sleeve', '긴팔': 'long sleeve', '긴소매': 'long sleeve', '민소매': 'sleeveless', '나시': 'sleeveless', '두꺼운': 'thick', '도톰한': 'thick', '얇은': 'thin', '경량': 'lightweight', '헤비': 'heavyweight',
      '반집업': 'half-zip', '하프집업': 'half-zip', '하프 집업': 'half-zip', '풀집업': 'full-zip', '집업': 'zip-up', '지퍼': 'zip-up', '반오픈': 'half-zip', '더블': 'double-breasted', '싱글': 'single-breasted', '라글란': 'raglan', '노카라': 'collarless',
      '하이웨이스트': 'high-waisted', '로우라이즈': 'low-rise', '플리츠': 'pleated', '주름': 'pleated', '핀턱': 'pintuck', '셔링': 'shirred', '프릴': 'ruffled', '찢어진': 'ripped', '디스트로이드': 'distressed', '패디드': 'padded', '다운': 'down',
      '퍼': 'fur',
    },
    detail: { // "with ..." 로 붙는 것
      '카라': 'collar', '칼라': 'collar', '포켓': 'pockets', '주머니': 'pockets', '단추': 'buttons', '버튼': 'buttons', '스냅': 'snap buttons', '스트링': 'drawstring', '끈': 'drawstring', '밴딩': 'elastic waistband',
      '로고': 'logo', '와펜': 'patch', '패치': 'patch', '프린트': 'print', '털': 'fur trim', '레이스': 'lace', '리본': 'ribbon', '스티치': 'contrast stitching', '절개': 'paneling', '트임': 'slit',
    },
    item: {
      '숏패딩': 'short puffer jacket', '롱패딩': 'long puffer coat', '패딩조끼': 'puffer vest', '패딩베스트': 'puffer vest', '패딩': 'puffer jacket', '코트': 'coat', '트렌치': 'trench coat', '피코트': 'pea coat', '더플': 'duffle coat', '발마칸': 'balmacaan coat',
      '자켓': 'jacket', '재킷': 'jacket', '점퍼': 'jacket', '블레이저': 'blazer', '바람막이': 'windbreaker', '아노락': 'anorak', '블루종': 'blouson', '항공점퍼': 'bomber jacket', '야상': 'field jacket', '무스탕': 'shearling jacket',
      '코치자켓': 'coach jacket', '워크자켓': 'work jacket', '트러커': 'trucker jacket', '트랙탑': 'track jacket', '져지': 'track jacket', '청자켓': 'denim jacket', '가디건': 'cardigan', '카디건': 'cardigan', '조끼': 'vest', '베스트': 'vest',
      '롱슬리브티': 'long sleeve t-shirt', '롱슬리브': 'long sleeve t-shirt', '긴팔티': 'long sleeve t-shirt', '반팔티': 'short sleeve t-shirt', '숏슬리브': 'short sleeve t-shirt',
      '슬리브리스': 'sleeveless top', '나시티': 'sleeveless top', '탱크탑': 'tank top', '폴라티': 'turtleneck top', '목폴라티': 'turtleneck top', '터틀넥티': 'turtleneck top', '스웻팬츠': 'sweatpants', '트레이닝팬츠': 'sweatpants', '트레이닝바지': 'sweatpants', '니트조끼': 'sweater vest', '니트베스트': 'sweater vest',
      '후드집업': 'zip-up hoodie', '후드티': 'hoodie', '후디': 'hoodie', '맨투맨': 'sweatshirt', '스웨트셔츠': 'sweatshirt', '티셔츠': 't-shirt', '티': 't-shirt', '셔츠': 'shirt', '남방': 'shirt', '블라우스': 'blouse',
      '스웨터': 'sweater', '폴로': 'polo shirt', '청바지': 'jeans', '바지': 'pants', '팬츠': 'pants', '슬랙스': 'trousers', '조거': 'jogger pants', '카고': 'cargo pants', '반바지': 'shorts', '쇼츠': 'shorts',
      '치마': 'skirt', '스커트': 'skirt', '원피스': 'dress', '드레스': 'dress', '레깅스': 'leggings', '청': 'denim',
      '운동화': 'sneakers', '스니커즈': 'sneakers', '부츠': 'boots', '구두': 'leather shoes', '로퍼': 'loafers', '샌들': 'sandals', '슬리퍼': 'slippers', '신발': 'shoes',
      '백팩': 'backpack', '배낭': 'backpack', '토트백': 'tote bag', '에코백': 'canvas tote bag', '크로스백': 'crossbody bag', '숄더백': 'shoulder bag', '가방': 'bag',
      '볼캡': 'baseball cap', '야구모자': 'baseball cap', '캡': 'baseball cap', '비니': 'beanie', '버킷햇': 'bucket hat', '벙거지': 'bucket hat',
      '머플러': 'scarf', '목도리': 'scarf', '장갑': 'gloves', '양말': 'socks', '선글라스': 'sunglasses', '안경': 'glasses', '지갑': 'wallet',
      '후드': 'hoodie', '모자': 'hat', '벨트': 'belt', // 다른 옷 이름이 같이 있으면 디테일(DUAL)
    },
    vibe: {
      '스트릿': 'streetwear', '고프코어': 'gorpcore', '아웃도어': 'outdoor', '미니멀': 'minimal', '아메카지': 'americana', '워크웨어': 'workwear', '캐주얼': 'casual', '포멀': 'formal', '스포티': 'sporty', '프레피': 'preppy',
    },
  };
  // 상품 이름에서도 찾을 다른 표기(영어 낱말은 자동으로 들어간다)
  const ALSO = { 'long sleeve t-shirt': ['long sleeve', 'longsleeve', 'l/s', '롱슬리브', '긴팔'], 'short sleeve t-shirt': ['short sleeve', 's/s', '반팔', '숏슬리브', 'tee'], 'sleeveless top': ['sleeveless', 'tank', '나시', '민소매', '슬리브리스'], 'turtleneck top': ['turtleneck', '터틀넥', '폴라'], sweatpants: ['sweat pants', 'sweatpant', 'jogger', '스웻팬츠', '트레이닝'], gray: ['grey', '그레이', '회색'], pockets: ['pocket', 'pkt', '포켓', '주머니'], 'half-zip': ['half zip', 'halfzip', '하프집', '반집업', '하프 집업', 'quarter zip', '1/4 zip'], hoodie: ['hood', '후드', '후디'], 'puffer jacket': ['down', 'puffer', '패딩', '다운'], 'short puffer jacket': ['down', 'puffer', '패딩', '숏'], jeans: ['denim', 'jean', '데님', '청바지'], 't-shirt': ['tee', '티셔츠'], sweatshirt: ['sweat', 'crewneck', '맨투맨'], trousers: ['slacks', '슬랙스'], 'zip-up': ['zip', '집업'], 'knit sweater': ['knit', 'sweater', '니트', '스웨터'], 'denim jeans': ['denim', 'jean', '데님'], 'fleece jacket': ['fleece', '플리스', '후리스'], 'fur jacket': ['fur', '퍼'], 'leather jacket': ['leather', '가죽', '레더'], 'down jacket': ['down', '다운', '패딩'] };
  // 옷 이름 없이 "베이지 니트"처럼 소재만 말하면 그 소재가 곧 옷 종류
  const MOD_ITEM = { '니트': 'knit sweater', '데님': 'denim jeans', '플리스': 'fleece jacket', '후리스': 'fleece jacket', '퍼': 'fur jacket', '가죽': 'leather jacket', '레더': 'leather jacket', '다운': 'down jacket' };
  const DUAL = { '후드': 'hood', '모자': 'hood', '벨트': 'belt' }; // "후드 달린 코트" → coat with hood
  const ENTRIES = [];
  for (const [kind, m] of Object.entries(DICT)) for (const [ko, en] of Object.entries(m)) ENTRIES.push({ ko, en, kind });
  ENTRIES.sort((a, b) => b.ko.length - a.ko.length);
  const NEG = /^\s*(?:이|가|은|는|이나|가나)?\s*(?:없는|없이|없고|빼고|말고|제외)/;
  const norm = (x) => String(x).toLowerCase().replace(/[\s\-_/]+/g, '');

  // 돌려주는 값: { prompt: 영어 문장('' = 못 알아들음), kws: 상품 이름에서 찾을 낱말 묶음들 }
  function parse(raw) {
    const s = String(raw || '').toLowerCase().trim();
    const got = [], negs = []; let i = 0, latin = '';
    const flush = () => { if (latin.trim()) got.push({ ko: latin.trim(), en: latin.trim(), kind: 'latin' }); latin = ''; };
    while (i < s.length) {
      const ch = s[i];
      if (/[a-z0-9\-/]/.test(ch) || (ch === ' ' && latin)) { latin += ch; i++; continue; }
      flush();
      const e = /[가-힣]/.test(ch) && ENTRIES.find((x) => s.startsWith(x.ko, i));
      if (!e) { i++; continue; }
      i += e.ko.length;
      if (NEG.test(s.slice(i))) { negs.push(e); continue; } // "로고 없는" → 뺌(이름에 있으면 결과에서도 뺀다)
      if (!got.some((g) => g.en === e.en && g.kind === e.kind)) got.push({ ...e }); // 사본: 아래에서 종류를 바꿀 수 있다
    }
    flush();
    const altsOf = (g) => { // 같은 영어로 바뀌는 한국어 표기 + 영어 + ALSO + 영어 복수형의 단수(pockets → pocket)
      const set = new Set([g.en, g.ko, ...(ALSO[g.en] || [])]);
      if (/^[a-z]{4,}s$/.test(g.en)) set.add(g.en.slice(0, -1));
      if (g.kind !== 'latin') for (const x of ENTRIES) if (x.en === g.en) set.add(x.ko);
      return [...set].filter((x) => norm(x).length >= 2);
    };
    const neg = negs.flatMap(altsOf).map(norm);
    if (!got.length) return { prompt: '', kws: [], neg, catText: '' };
    const of = (k) => got.filter((g) => g.kind === k);
    if (!of('item').length) { const m = got.find((g) => g.kind === 'mod' && MOD_ITEM[g.ko]); if (m) { m.kind = 'item'; m.en = MOD_ITEM[m.ko]; } }
    let items = of('item').filter((g, _, all) => !all.some((o) => o !== g && o.en.length > g.en.length && o.en.includes(g.en))); // "롱슬리브 티셔츠" → t-shirt 중복 빼기
    const details = of('detail').map((g) => g.en);
    // "후드 달린 코트"처럼 다른 옷이 있으면 후드·모자·벨트는 옷이 아니라 디테일
    if (items.some((g) => !DUAL[g.ko])) for (const g of items.filter((x) => DUAL[x.ko])) { details.unshift(DUAL[g.ko]); items = items.filter((x) => x !== g); }
    const mods = of('mod').map((g) => g.en).filter((m) => !items.some((it) => it.en.includes(m))); // "zip-up zip-up hoodie" 방지
    const head = [...of('color').map((g) => g.en), ...mods, ...of('latin').map((g) => g.en), ...items.map((g) => g.en)].join(' ') || 'clothing';
    const vibe = of('vibe').map((g) => g.en);
    const prompt = 'a photo of a ' + head + (details.length ? ' with ' + details.join(' and ') : '') + (vibe.length ? ', ' + vibe.join(' ') + ' style' : '');
    // 상품 이름 맞추기: 같은 영어로 바뀌는 한국어 표기 + 영어 + ALSO
    const words = got.flatMap((g) => (g.kind === 'latin' ? g.en.split(/ +/).filter((w) => w.length >= 3).map((w) => ({ ko: w, en: w, kind: 'latin' })) : [g]));
    const kws = words.filter((g) => g.kind !== 'vibe').map((g) => {
      const raw = altsOf(g);
      return { kind: g.kind, alts: raw.map(norm), raw };
    }).filter((k) => k.alts.length);
    // 사이트 분류(카테고리)로 거를 때 쓸 글: 옷 종류(+모양) 낱말만 — "후드 달린 코트"를 후드티가 아니라 코트로
    const catText = items.length ? [...of('mod').map((g) => g.ko), ...items.map((g) => g.ko)].join(' ') : '';
    return { prompt, kws, neg, catText };
  }
  const toEnglish = (raw) => parse(raw).prompt;

  // 후보를 상품 이름과도 맞춰 다시 줄 세운다 — 설명한 낱말이 이름에 들어 있으면 위로.
  // 사진 닮음 점수 차이는 보통 0.01 안쪽이다. 모양·디테일(반집업·카라 등)이 설명의 핵심이라 가장 크게,
  // 옷 종류 다음, 색은 작게 더한다. 설명한 낱말이 이름에 모두 들어 있으면 덤을 준다.
  // 말하지 않은 뚜렷한 모양(목폴라·하이넥·후드 등)이 이름에 있으면 뒤로 민다 — "롱슬리브"에 목폴라 티가 섞이던 문제(2026-12-08 제보).
  const WEIGHT = { detail: 0.05, mod: 0.04, color: 0.04, latin: 0.03, item: 0.02 };
  const DISTINCT = ['turtleneck', '터틀넥', '목폴라', '폴라티', '폴라넥', 'highneck', '하이넥', 'mockneck', '모크넥', 'hood', '후드', 'henley', '헨리넥'].map(norm);
  function score(r, kws) {
    const t = norm(r.title || '');
    const hit = kws.filter((k) => k.alts.some((a) => t.includes(a)));
    const asked = kws.flatMap((k) => k.alts);
    const unasked = DISTINCT.some((d) => t.includes(d) && !asked.some((a) => a.includes(d) || d.includes(a)));
    return r.similarity + hit.reduce((s, k) => s + (WEIGHT[k.kind] || 0.01), 0) + (kws.length > 1 && hit.length === kws.length ? 0.02 : 0) - (unasked ? 0.06 : 0);
  }

  // 글로 찾기 후보 = AI가 고른 60개 + 사이트 분류로 "옷 종류·색이 맞는" 상품(최대 300개) + 이름에 구체적 낱말(모양·디테일)이 든 상품.
  // 이름·분류로 찾은 것은 저장된 사진 임베딩으로 닮음 점수를 여기서 계산한다.
  // 그다음 걸러서 줄 세운다: 옷 종류(4) > 색(2) > 디테일이 이름에 있음(1) 순으로 단계를 매겨, 높은 단계가 12개 이상이면 그 단계만 보여 준다.
  // (예: "포켓이 달린 그레이 롱슬리브" → 회색·긴팔티·이름에 포켓 → 회색·긴팔티 → … 순, 다른 색이나 다른 옷은 충분하면 아예 빠진다)
  const orOf = (k) => k.raw.map((x) => 'title.ilike.*' + x.replace(/[\s\-_/]+/g, '*').replace(/[,()*]+$/, '') + '*').join(',');
  const overlap = (a, b) => (a || []).some((x) => b.includes(x));
  async function textCandidates(v, P, rows) {
    const { kws } = P;
    const T = window.StyleFinderTaxonomy;
    const cats = T && P.catText ? T.expandSelection(T.parseQuery(P.catText).categories) : [];
    const colors = T ? T.parseQuery(P.raw).colors : [];
    const pick = kws.find((k) => k.kind === 'mod' || k.kind === 'detail' || k.kind === 'latin') || kws.find((k) => k.kind === 'item');
    const item = kws.find((k) => k.kind === 'item' && k !== pick);
    const pool = new Map(rows.map((r) => [r.id, { id: r.id, similarity: r.similarity }]));
    const SEL = 'id,title,colors,categories';
    const base = () => sb.from('product_group').select(SEL + ',product_embedding!inner(embedding)').in('brand_id', myFolderIds).gt('min_price', 0); // #26 임베딩은 별도 표
    const queries = [];
    if (cats.length || colors.length) {
      let q = base();
      if (cats.length) q = q.overlaps('categories', cats);
      if (colors.length) q = q.overlaps('colors', colors);
      queries.push(q.limit(300));
    }
    if (pick && item) queries.push(base().or(`and(or(${orOf(pick)}),or(${orOf(item)}))`).limit(60));
    if (pick) queries.push(base().or(orOf(pick)).limit(40));
    for (const { data } of await Promise.all(queries)) {
      for (const x of data || []) {
        if (pool.has(x.id) && pool.get(x.id).title != null) continue;
        const pe = Array.isArray(x.product_embedding) ? x.product_embedding[0] : x.product_embedding;
        let e = pe && pe.embedding; if (typeof e === 'string') { try { e = JSON.parse(e); } catch { continue; } }
        if (!Array.isArray(e) || e.length !== v.length) continue;
        let d = 0, n = 0; for (let i = 0; i < e.length; i++) { d += e[i] * v[i]; n += e[i] * e[i]; }
        pool.set(x.id, { id: x.id, similarity: d / (Math.sqrt(n) || 1), title: x.title, colors: x.colors, categories: x.categories });
      }
    }
    const need = [...pool.values()].filter((r) => r.title == null).map((r) => r.id);
    if (need.length) {
      const { data } = await sb.from('product_group').select(SEL).in('id', need);
      for (const x of data || []) { const p = pool.get(x.id); if (p) Object.assign(p, { title: x.title, colors: x.colors, categories: x.categories }); }
    }
    const details = kws.filter((k) => k.kind === 'detail');
    const list = [...pool.values()]
      .filter((r) => !P.neg.some((n) => norm(r.title || '').includes(n))) // "목폴라 없는" → 이름에 목폴라가 있으면 뺀다
      .map((r) => {
        const t = norm(r.title || '');
        const tier = ((!cats.length || overlap(r.categories, cats)) ? 4 : 0) + ((!colors.length || overlap(r.colors, colors)) ? 2 : 0)
          + (details.every((k) => k.alts.some((a) => t.includes(a))) ? 1 : 0);
        return { id: r.id, tier, s: score(r, kws) };
      });
    const level = [7, 6, 4, 0].find((lv) => list.filter((r) => r.tier >= lv).length >= 12) ?? 0;
    return list.filter((r) => r.tier >= level).sort((a, b) => b.tier - a.tier || b.s - a.s);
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

  async function search(makeVector, title, size, P) {
    try {
      setState(`AI 준비 중… (처음 한 번만 약 ${size}MB를 받습니다)`, true);
      const v = await makeVector((pct) => setState(`AI 준비 중… ${pct}% (처음 한 번만 약 ${size}MB)`, true));
      setState('비슷한 옷을 찾는 중…', true);
      const { data, error } = await sb.rpc('match_products', { q: JSON.stringify(v), brand_ids: myFolderIds, k: P ? 60 : 40 });
      if (error) throw error;
      let ids = (data || []).map((r) => r.id);
      if (P) { // 글로 찾기: 후보를 넓혀 옷 종류·색으로 거르고 상품 이름과 맞춰 다시 줄 세우고 40개만
        ids = (await textCandidates(v, P, data || [])).slice(0, 40).map((x) => x.id);
      }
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
    const pv = $('vfPreview');
    if (pv.src.startsWith('blob:')) URL.revokeObjectURL(pv.src);
    pv.src = URL.createObjectURL(file);
    pv.hidden = false;
    $('vfClear').hidden = false;
    const run = window.__vfindStub || embed; // 화면 검사에서는 모델 대신 가짜 계산
    search((p) => run(file, p), '사진으로 찾은 상품', 23);
  }

  function onText(raw) {
    const q = String(raw || '').trim();
    if (!q || !canSearch()) return;
    const P = parse(q);
    const english = P.prompt;
    if (!english) { setState('알아듣지 못했습니다. "반집업 형태의 검정색 후드"처럼 색·모양·옷 종류를 적어 주십시오.'); return; }
    const run = window.__vfindTextStub || embedText;
    search((p) => run(english, p), `"${q.slice(0, 20)}" 글로 찾은 상품`, 43, { ...P, raw: q });
  }

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'vfFile') { onPick(e.target.files && e.target.files[0]); e.target.value = ''; }
  });
  // 올린 사진 지우기(12-10 사용자 요청): 미리보기와 안내 글을 비우고 처음 상태로
  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('#vfClear')) return;
    const pv = $('vfPreview');
    if (pv.src.startsWith('blob:')) URL.revokeObjectURL(pv.src);
    pv.removeAttribute('src'); pv.hidden = true;
    $('vfClear').hidden = true;
    setState('');
  });
  document.addEventListener('submit', (e) => {
    if (e.target && e.target.id === 'vfTextForm') { e.preventDefault(); const q = $('vfText'); q.blur(); onText(q.value); }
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
  window.vfindToEnglish = toEnglish; // 시험용
  window.vfindParse = parse; // 시험용
})();
