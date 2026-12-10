// 모바일 앱 껍데기: 하단 탭바, 필터 바텀시트, AI 서비스 화면.
// app.js의 기존 기능(로그인/마이페이지/브랜드 등록/내 폴더)을 그대로 불러다 쓰고, 화면 배치만 바꾼다.
(function () {
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const mq = window.matchMedia('(max-width: 700px)');

  // ── 정렬 선택: 모바일에선 검색창 아래 줄(필터 버튼 옆)로, PC에선 원래 필터 줄로 ──
  const sortEl = $('sort');
  const sortHome = document.createComment('sort-home');
  sortEl.parentNode.insertBefore(sortHome, sortEl);
  const stockEl = $('inStock').closest('label');
  const stockHome = document.createComment('stock-home');
  stockEl.parentNode.insertBefore(stockHome, stockEl);
  function placeSort() {
    if (mq.matches) { $('sortSlot').appendChild(sortEl); $('stockSlot').appendChild(stockEl); }
    else { sortHome.parentNode.insertBefore(sortEl, sortHome.nextSibling); stockHome.parentNode.insertBefore(stockEl, stockHome.nextSibling); }
  }
  placeSort();
  (mq.addEventListener ? mq.addEventListener('change', placeSort) : mq.addListener(placeSort));

  // ── 필터 바텀시트 ──
  const box = document.querySelector('.filter-box');
  const dim = $('sheetDim');
  box.insertAdjacentHTML('afterbegin',
    '<div class="sheet-head"><b id="sheetTitle">필터</b><button type="button" class="sheet-reset">초기화</button><button type="button" class="sheet-x" aria-label="닫기">' +
    '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>');
  box.insertAdjacentHTML('beforeend', '<button type="button" class="sheet-cta">결과 보기</button>');
  const TITLES = { filter: '필터', color: '색상', size: '사이즈' };
  function openFilter(mode) {
    mode = TITLES[mode] ? mode : 'filter';
    box.dataset.mode = mode;
    $('sheetTitle').textContent = TITLES[mode];
    box.scrollTop = 0;
    box.classList.add('open'); dim.hidden = false; root.classList.add('sheet-open');
  }
  function closeFilter() {
    if ($('brandComboList').classList.contains('open')) { closeBrandCombo(); $('brandInput').blur(); }
    box.classList.remove('open'); dim.hidden = true; root.classList.remove('sheet-open'); countFilters();
  }

  // 브랜드 찾기: 검색칸을 누르면 키보드가 올라와도 검색칸과 목록이 가려지지 않게
  // 시트를 지금 보이는 화면(키보드 위) 크기에 맞추고 다른 필터는 잠깐 숨긴다. 고르거나 닫으면 원래대로.
  const brandList = $('brandComboList');
  const vv = window.visualViewport;
  function fitBrandMode() {
    if (!box.classList.contains('brand-mode') || !vv) { box.style.removeProperty('--vv-top'); box.style.removeProperty('--vv-h'); return; }
    box.style.setProperty('--vv-top', vv.offsetTop + 'px');
    box.style.setProperty('--vv-h', vv.height + 'px');
  }
  function syncBrandMode() {
    const on = mq.matches && box.classList.contains('open') && brandList.classList.contains('open');
    if (on !== box.classList.contains('brand-mode')) {
      if (on) modeAt = Date.now();
      box.classList.toggle('brand-mode', on);
      $('sheetTitle').textContent = on ? '브랜드' : (TITLES[box.dataset.mode] || '필터');
      box.scrollTop = 0;
    }
    fitBrandMode();
  }
  new MutationObserver(syncBrandMode).observe(brandList, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(syncBrandMode).observe(box, { attributes: true, attributeFilter: ['class'] });
  if (vv) { vv.addEventListener('resize', fitBrandMode); vv.addEventListener('scroll', fitBrandMode); }
  // 검색칸을 누른 그 탭의 click은 화면이 바뀐 뒤에 도착해서 엉뚱한 곳(바깥·목록 항목)을 누른 것이 된다 → 그 한 번은 무시
  let modeAt = 0;
  window.addEventListener('click', (e) => {
    if (Date.now() - modeAt < 500 && e.target !== $('brandInput')) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  $('filterBtn').addEventListener('click', () => openFilter('filter'));
  document.querySelectorAll('.tool-chip').forEach((b) => b.addEventListener('click', () => openFilter(b.dataset.open)));
  dim.addEventListener('click', closeFilter);
  box.querySelector('.sheet-x').addEventListener('click', closeFilter);
  box.querySelector('.sheet-cta').addEventListener('click', closeFilter);
  box.querySelector('.sheet-reset').addEventListener('click', () => {
    const mode = box.dataset.mode;
    if (mode === 'color') colorSel = [];
    else if (mode === 'size') { pendingSize = ''; $('size').value = ''; }
    else { $('brand').value = ''; $('brandInput').value = ''; $('priceMin').value = ''; $('priceMax').value = ''; colorSel = []; pendingSize = ''; $('size').value = ''; } // 필터 화면의 초기화는 색상·사이즈까지 전부
    currentPage = 1;
    closeColorPanel();
    renderColorPanel();
    countFilters();
    syncSizeChips();
    buildFolderCard();
    go();
  });

  // 사이즈: 선택 상자 대신 칩으로(원래 선택 상자는 그대로 두고 값만 맞춘다)
  const sizeEl = $('size');
  sizeEl.insertAdjacentHTML('afterend', '<div id="sizeChips"></div>');
  const sizeChips = $('sizeChips');
  // 사이즈를 옷 / 신발 / 그 밖(바지 허리·모자 등)으로 나눠 보여 준다(#13 — 한 줄로 쫙 나열돼 찾기 불편)
  function sizeGroup(v) {
    const s = v.trim().toUpperCase();
    if (/^(EU|US|UK|IT|JP)\s?\d/.test(s) || /MM$/.test(s)) return 'shoe';
    if (/^\d{3}$/.test(s) && +s >= 200 && +s <= 320) return 'shoe'; // 250, 265 … (mm)
    if (/^\d+(\/\d+)?$/.test(s) && parseFloat(s) <= 7) return 'wear'; // 0~7, 0/1, 2/3
    if (/^\d|^EA$/.test(s)) return 'etc';
    return 'wear'; // XS·S·M·L·XL·OS·ONE SIZE·S/M …
  }
  const SIZE_GROUPS = [['wear', '옷 사이즈'], ['shoe', '신발 사이즈'], ['etc', '그 밖의 사이즈 (바지 허리·모자 등)']];
  function buildSizeChips() {
    const opts = [...sizeEl.options].filter((o) => o.value);
    const by = { wear: [], shoe: [], etc: [] };
    opts.forEach((o) => by[sizeGroup(o.value)].push(o));
    // 신발: 250 같은 mm 먼저, 그다음 EU·IT·US… 끼리 숫자 순(US4 → US10)
    const shoeKey = (v) => { const m = v.toUpperCase().match(/^([A-Z]*)\s?([\d.]+)/); return m ? [m[1], parseFloat(m[2])] : [v, 0]; };
    by.shoe.sort((a, b) => { const [pa, na] = shoeKey(a.value), [pb, nb] = shoeKey(b.value); return pa === pb ? na - nb : pa.localeCompare(pb); });
    const h = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const used = SIZE_GROUPS.filter(([k]) => by[k].length);
    sizeChips.innerHTML = used.map(([k, title]) =>
      (used.length > 1 ? '<p class="size-group-h">' + title + '</p>' : '') +
      by[k].map((o) => '<button type="button" data-v="' + h(o.value) + '">' + h(o.textContent) + '</button>').join('')).join('');
    syncSizeChips();
  }
  function syncSizeChips() {
    const cur = sizeEl.value || (typeof pendingSize !== 'undefined' ? pendingSize : '');
    sizeChips.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
  }
  sizeChips.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const same = b.classList.contains('on');
    sizeEl.value = same ? '' : b.dataset.v;
    sizeEl.dispatchEvent(new Event('change', { bubbles: true }));
    syncSizeChips();
  });
  new MutationObserver(buildSizeChips).observe(sizeEl, { childList: true });
  buildSizeChips();

  // 필터 시트 맨 아래 버튼에 지금 결과 개수를 보여준다
  const cta = box.querySelector('.sheet-cta');
  function syncCta() {
    const m = ($('meta').textContent || '').match(/([\d,]+)\s*개/);
    cta.textContent = m ? '상품 ' + m[1] + '개 보기' : '결과 보기';
  }
  new MutationObserver(syncCta).observe($('meta'), { childList: true, characterData: true, subtree: true });
  syncCta();

  // 내 폴더 카드: 폴더에 담긴 브랜드를 한 줄로 보여주고, 누르면 그 브랜드만 본다
  const fCard = $('fCard'), fcRow = $('fcRow'), brandSel = $('brand');
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function buildFolderCard() {
    const brands = [...brandSel.options].filter((o) => o.value).map((o) => o.value);
    const folders = typeof myFolders !== 'undefined' ? myFolders : [];
    fCard.hidden = typeof currentUser === 'undefined' || !currentUser || (folders.length === 0 && brands.length === 0);
    const cur = brandSel.value;
    // 폴더가 여러 개면 위쪽 탭으로 바로 바꿀 수 있게(비어 있는 폴더에서도 다른 폴더로 돌아올 수 있어야 한다)
    $('fcTabs').innerHTML = folders.length > 1
      ? folders.map((f) => '<button type="button" class="fc-tab' + (f.id === currentFolderId ? ' on' : '') + '" data-f="' + f.id + '">' + esc(f.name) + '</button>').join('')
      : '<button type="button" class="fc-tab on">' + esc((folders[0] && folders[0].name) || '내 폴더') + '</button>';
    if (brands.length === 0) {
      fcRow.innerHTML = '<div class="fc-empty"><span>이 폴더는 비어 있습니다.</span><button type="button" data-manage="1">브랜드 담기</button></div>';
      return;
    }
    // 네모 안 글자: 기호를 빼고 앞 두 글자("(I)AMT" → IA, "AFTER PRAY" → AF, "소요" → 소요)
    const initials = (n) => ((n.match(/[0-9A-Za-z가-힣ぁ-んァ-ン一-龥]/g) || [n.trim().charAt(0)]).slice(0, 2).join('') || '?').toUpperCase();
    fcRow.innerHTML = '<button type="button" class="fb' + (cur ? '' : ' on') + '" data-b=""><i>전체</i><span>' + brands.length + '</span></button>' +
      brands.map((n) => '<button type="button" class="fb' + (n === cur ? ' on' : '') + '" data-b="' + esc(n) + '"><i>' + esc(initials(n)) + '</i><span>' + esc(n) + '</span></button>').join('');
  }
  $('fcTabs').addEventListener('click', async (e) => {
    const t = e.target.closest('.fc-tab'); if (!t || !t.dataset.f) return;
    await switchFolder(Number(t.dataset.f));
    buildFolderCard();
  });
  fcRow.addEventListener('click', (e) => {
    if (e.target.closest('[data-manage]')) { folderDialog.showModal(); renderFolderList(); return; }
    const b = e.target.closest('.fb'); if (!b) return;
    pickBrand(b.dataset.b);
    setTimeout(buildFolderCard, 0);
  });
  $('fcManage').addEventListener('click', () => { folderDialog.showModal(); renderFolderList(); });
  new MutationObserver(buildFolderCard).observe(brandSel, { childList: true });
  box.addEventListener('change', () => setTimeout(() => { buildFolderCard(); syncSizeChips(); }, 0));
  box.addEventListener('click', () => setTimeout(() => { buildFolderCard(); syncSizeChips(); }, 80));
  folderDialog.addEventListener('close', () => setTimeout(buildFolderCard, 100));
  buildFolderCard();
  setTimeout(buildFolderCard, 1500);
  setTimeout(buildFolderCard, 4000);

  // 지금 걸려 있는 필터 개수를 필터 버튼에 표시
  function countFilters() {
    let n = 0;
    if ($('brand').value) n++;
    if ($('priceMin').value || $('priceMax').value) n++;
    const c = $('filterCnt');
    c.textContent = n || '';
    c.hidden = !n;
    $('filterBtn').classList.toggle('on', n > 0);
    let cn = 0;
    try { cn = colorSel.length; } catch {}
    const sz0 = $('size').value || (typeof pendingSize !== 'undefined' ? pendingSize : '');
    n += (cn > 0) + !!sz0; // 색상·사이즈도 필터 안에서 고르므로 필터 개수에 센다
    c.textContent = n || '';
    c.hidden = !n;
    $('filterBtn').classList.toggle('on', n > 0);
    $('colorChip').textContent = cn ? '색상 ' + cn : '색상';
    $('colorChip').classList.toggle('on', cn > 0);
    const sz = $('size').value || (typeof pendingSize !== 'undefined' ? pendingSize : '');
    $('sizeChip').textContent = sz || '사이즈';
    $('sizeChip').classList.toggle('on', !!sz);
  }
  box.addEventListener('input', () => setTimeout(countFilters, 0));
  box.addEventListener('change', () => setTimeout(countFilters, 0));
  box.addEventListener('click', () => setTimeout(countFilters, 50));
  $('meta').addEventListener('click', () => setTimeout(() => { countFilters(); buildFolderCard(); }, 50)); // 개수 줄에서 ×로 조건을 뺐을 때
  setTimeout(countFilters, 1500);
  setTimeout(countFilters, 4000);

  // ── 탭 이동 ──
  const tabs = document.querySelectorAll('.tabbar button');
  function setTab(name) { tabs.forEach((b) => b.classList.toggle('on', b.dataset.tab === name)); }
  // ── 전체 화면(AI·마이·위시리스트) 열고 닫기 + 뒤로가기(#28, 2026-12-09 제보) ──
  // 1) 열 때 브라우저 기록을 한 칸 남겨서 뒤로가기가 사이트를 나가지 않고 화면만 닫게 한다(마이 → 위시리스트는 한 칸 더).
  // 2) PC는 아래 탭바가 없어 전체 화면이 메뉴까지 덮으면 갇힌다 → 위쪽 메뉴 줄 아래에서 열고, 닫으면 보던 위치로 돌아온다.
  let depth = 0, ignorePops = 0, savedY = 0;
  const anyOpen = () => !$('aiView').hidden || !$('myView').hidden || !$('cartView').hidden;
  function enterView(extra) {
    if (!anyOpen()) {
      history.pushState({ sfView: 1 }, '', location.href); depth = 1; // 먼저 기록 — 홈 칸에 지금 스크롤 위치가 남도록
      if (!mq.matches) { // PC: 메뉴 줄이 보이게 맨 위로 올리고 그 아래에서 연다
        savedY = window.scrollY;
        window.scrollTo(0, 0);
        const tb = document.querySelector('.topbar');
        root.style.setProperty('--view-top', Math.round(tb ? tb.getBoundingClientRect().bottom + 12 : 0) + 'px');
      }
    } else if (extra) { history.pushState({ sfView: 2 }, '', location.href); depth++; }
  }
  function hideViews() {
    const was = anyOpen();
    $('aiView').hidden = true;
    $('cartView').hidden = true;
    $('myView').hidden = true;
    root.classList.remove('ai-open');
    setTab('home');
    if (was && !mq.matches) window.scrollTo(0, savedY);
  }
  function showAi(noPush) {
    if (noPush !== true) enterView();
    $('cartView').hidden = true;
    $('myView').hidden = true;
    $('aiView').hidden = false;
    root.classList.add('ai-open');
    setTab('ai');
    $('aiView').scrollTop = 0;
  }
  function hideAi() { // 화면의 닫기 버튼·홈 탭·로고 등: 바로 닫고, 남겨 둔 기록 칸도 되돌린다
    hideViews();
    if (depth > 0) { ignorePops++; history.go(-depth); depth = 0; }
  }
  function showCart() { // #15 위시리스트 화면(AI 화면과 같은 전체 화면 방식, 마이 → 위시리스트에서 연다)
    cartFromMy = !$('myView').hidden;
    enterView(cartFromMy);
    $('aiView').hidden = true;
    $('myView').hidden = true;
    root.classList.add('ai-open');
    setTab('my');
    window.showCartView();
  }
  let cartFromMy = false;
  function closeCart() { // 마이에서 열었으면 마이로 돌아간다
    if (cartFromMy && depth >= 2) { history.back(); return; } // popstate가 마이를 다시 보여 준다
    if (cartFromMy) showMy(true); else hideAi();
  }
  function showMy(noPush) { // #17 마이 화면(전체 화면)
    if (noPush !== true) enterView();
    $('aiView').hidden = true;
    $('cartView').hidden = true;
    $('myView').hidden = false;
    root.classList.add('ai-open');
    setTab('my');
    $('myView').scrollTop = 0;
  }
  window.addEventListener('popstate', () => {
    if (ignorePops > 0) { ignorePops--; if (window.syncUrl) window.syncUrl(); return; } // hideAi가 스스로 되돌린 것
    if (depth <= 0) return;
    depth--;
    if (depth >= 1 && !$('cartView').hidden && cartFromMy) showMy(true); // 위시리스트 → 마이
    else { depth = 0; hideViews(); }
  });
  window.showMyView = showMy;
  window.openCartTab = showCart;
  window.showAiView = showAi;
  window.hideAiView = hideAi;
  const go2 = {
    home() { closeFilter(); hideAi(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
    ai() { closeFilter(); showAi(); },
    add() { closeFilter(); openAddDialog(); },
    folder() { closeFilter(); folderDialog.showModal(); renderFolderList(); },
    my() { closeFilter(); if (currentUser) openMyPage(); else openAuthDialog(); },
  };
  tabs.forEach((b) => b.addEventListener('click', () => go2[b.dataset.tab]()));
  // 고른 칸 표시: 창(내 폴더·브랜드 등록·마이)을 여는 칸도 열려 있는 동안 굵게, 닫으면 지금 화면(AI 또는 홈)으로
  tabs.forEach((b) => b.addEventListener('click', () => { if (['folder', 'add', 'my'].includes(b.dataset.tab)) setTab(b.dataset.tab); }));
  const backTab = () => setTimeout(() => { if (!document.querySelector('dialog[open]')) setTab(!$('aiView').hidden ? 'ai' : (!$('cartView').hidden || !$('myView').hidden) ? 'my' : 'home'); }, 0);
  ['folderDialog', 'addDialog', 'pwDialog', 'authDialog', 'aboutDialog', 'newsDialog'].forEach((id) => $(id).addEventListener('close', backTab));
  document.querySelectorAll('.nav-ai').forEach((b) => b.addEventListener('click', showAi));
  $('aiBack').addEventListener('click', hideAi);
  $('cartNavBtn').addEventListener('click', () => { closeFilter(); showCart(); });
  $('myWish').addEventListener('click', () => { closeFilter(); showCart(); });
  $('cartClose').addEventListener('click', closeCart);
  $('myView').addEventListener('click', (e) => { // 마이 메뉴
    const k = e.target.closest('[data-my]')?.dataset.my;
    if (k === 'wish') showCart();
    else if (k === 'folder') { folderDialog.showModal(); renderFolderList(); }
    else if (k === 'add') openAddDialog();
    else if (k === 'news') openNews();
    else if (k === 'about') aboutDialog.showModal();
    else if (k === 'qa') toggleQa(true);
    else if (k === 'pw') openPwSheet();
    else if (k === 'stats') window.openStats && window.openStats();
  });
  { // 위시리스트 맨 위에서 아래로 끌면 닫힌다(끄는 만큼 따라 내려옴)
    const cv = $('cartView'); let y0 = null, dy = 0;
    cv.addEventListener('touchstart', (e) => { y0 = cv.scrollTop <= 0 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
    cv.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = e.touches[0].clientY - y0; if (dy > 0) { cv.style.transition = 'none'; cv.style.transform = 'translateY(' + dy + 'px)'; } }, { passive: true });
    cv.addEventListener('touchend', () => { if (y0 == null) return; y0 = null; cv.style.transition = ''; cv.style.transform = ''; if (dy > 90) closeCart(); });
  }
  // #16·#20 홈 위 넘겨 보는 카드: 신상 카드는 최신순으로(계절 카드는 dash.js에서 처리)
  $('heroTrack').addEventListener('click', (e) => {
    const k = e.target.closest('[data-hero]')?.dataset.hero;
    if (k === 'ai') showAi();
    else if (k === 'recent') { const s = $('sort'); s.value = 'recent'; s.dispatchEvent(new Event('change')); $('chips').scrollIntoView({ block: 'start' }); }
  });
  // 로고를 누르면 검색·필터·카테고리를 모두 처음 상태로(앱 쪽 초기화 + 새 화면 요소들도 같이 맞춘다)
  const baseReset = window.resetAll;
  window.resetAll = function () {
    closeFilter();
    hideAi();
    const r = baseReset.apply(this, arguments);
    syncSizeChips();
    countFilters();
    setTimeout(() => { buildFolderCard(); countFilters(); }, 50);
    window.scrollTo({ top: 0 });
    return r;
  };
  document.addEventListener('filters-reset', () => { syncSizeChips(); countFilters(); buildFolderCard(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (box.classList.contains('open')) closeFilter();
    else if (!$('aiView').hidden) hideAi();
  });

  // ── 시트·창이 열려 있는 동안: 뒤 화면은 움직이지 않게, 아래로 끌면 닫히게, 바깥을 누르면 닫히게 ──
  // 가장 위에 열려 있는 창(대화상자 > 필터 시트 > 질문 패널 > AI 화면)
  function activeSheet() {
    const ds = document.querySelectorAll('dialog[open]');
    if (ds.length) return ds[ds.length - 1];
    if (box.classList.contains('open')) return box;
    const qa = document.getElementById('qaPanel');
    if (qa && qa.classList.contains('open')) return qa;
    if (!$('aiView').hidden) return $('aiView');
    return null;
  }
  function syncLock() { root.classList.toggle('scroll-lock', !!activeSheet()); }
  new MutationObserver(syncLock).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'class', 'hidden'] });
  syncLock();

  // 손가락이 움직이는 방향으로 실제로 스크롤될 칸이 창 안에 있는지
  function canScrollWithin(target, sheet, dy) {
    for (let el = target; el && el.nodeType === 1 && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
        if (dy > 0 && el.scrollTop > 0) return true;
        if (dy < 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
      }
      if (el === sheet) break;
    }
    return false;
  }
  const HANDLE_ZONE = 56; // 시트 윗부분(손잡이·제목) 높이: 여기서 끌면 어디서든 시트가 내려간다
  const CLOSE_DIST = 110; // 이만큼 끌면 닫힌다
  let drag = null;
  function dismiss(sheet) {
    if (sheet === box) closeFilter();
    else if (sheet.tagName === 'DIALOG') { sheet.close(); if (sheet.id === 'folderDialog' && typeof go === 'function') go(); }
  }
  document.addEventListener('touchstart', (e) => {
    drag = null;
    if (e.touches.length !== 1) return;
    const sheet = activeSheet();
    if (!sheet || !mq.matches || !(sheet === box || sheet.tagName === 'DIALOG')) { if (sheet) drag = { sheet, startY: e.touches[0].clientY, startX: e.touches[0].clientX, can: false, on: false }; return; }
    const t = e.touches[0], rect = sheet.getBoundingClientRect();
    const inside = t.clientY >= rect.top && t.clientY <= rect.bottom && t.clientX >= rect.left && t.clientX <= rect.right;
    const inHandle = inside && t.clientY - rect.top <= HANDLE_ZONE;
    // 본문이 맨 위에 붙어 있을 때 아래로 끌어도 시트가 내려간다(본문이 더 올라갈 데가 없을 때만)
    const atTop = inside && !canScrollWithin(e.target, sheet, 1);
    drag = { sheet, startY: t.clientY, startX: t.clientX, lastY: t.clientY, lastT: Date.now(), v: 0, can: inHandle || atTop, on: false };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    const sheet = activeSheet();
    if (!sheet) return;
    const t = e.touches[0];
    if (drag && drag.on) {
      e.preventDefault();
      const dy = Math.max(0, t.clientY - drag.startY), now = Date.now();
      drag.v = (t.clientY - drag.lastY) / Math.max(1, now - drag.lastT); drag.lastY = t.clientY; drag.lastT = now;
      drag.sheet.style.transform = 'translateY(' + dy + 'px)';
      return;
    }
    const dy = t.clientY - (drag ? drag.startY : t.clientY), dx = t.clientX - (drag ? drag.startX : t.clientX);
    if (drag && drag.can && dy > 6 && Math.abs(dy) > Math.abs(dx)) {
      drag.on = true; drag.sheet.style.transition = 'none';
      e.preventDefault();
      return;
    }
    if (Math.abs(dx) > Math.abs(dy)) return; // 가로로 미는 건 그대로 둔다
    // 창 바깥이거나, 창 안에서도 더 스크롤될 데가 없으면 뒤 화면이 따라 움직이지 않게 막는다
    const rect = sheet.getBoundingClientRect();
    const outside = t.clientY < rect.top || t.clientY > rect.bottom || t.clientX < rect.left || t.clientX > rect.right;
    if (outside || !canScrollWithin(e.target, sheet, dy)) { if (e.cancelable) e.preventDefault(); }
  }, { passive: false });
  function endDrag() {
    if (!drag || !drag.on) { drag = null; return; }
    const d = drag; drag = null;
    const dist = d.lastY - d.startY;
    d.sheet.style.transition = 'transform .22s ease';
    if (dist > CLOSE_DIST || (d.v > 0.6 && dist > 40)) {
      d.sheet.style.transform = 'translateY(100%)';
      setTimeout(() => { dismiss(d.sheet); d.sheet.style.transform = ''; d.sheet.style.transition = ''; }, 200);
    } else {
      d.sheet.style.transform = '';
      setTimeout(() => { d.sheet.style.transition = ''; }, 240);
    }
  }
  document.addEventListener('touchend', endDrag, { passive: true });
  document.addEventListener('touchcancel', endDrag, { passive: true });

  // 어두운 바깥을 누르면 닫힌다(안에서 누르고 바깥에서 뗀 경우는 제외)
  ['addDialog', 'folderDialog', 'aboutDialog', 'authDialog', 'pwDialog', 'newsDialog', 'rankDialog', 'forYouDialog'].forEach((id) => {
    const dlg = $(id); if (!dlg) return;
    let downOutside = false;
    const outsideOf = (e) => { const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
    dlg.addEventListener('pointerdown', (e) => { downOutside = e.target === dlg && outsideOf(e); });
    dlg.addEventListener('click', (e) => {
      if (downOutside && e.target === dlg && outsideOf(e)) { dismiss(dlg); }
      downOutside = false;
    });
  });
})();
