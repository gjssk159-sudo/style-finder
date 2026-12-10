// style-finder 프론트엔드. 백엔드 서버 없음 — 브라우저에서 Supabase에 직접 쿼리.
// 보안은 RLS(supabase/schema.sql)가 담당: 내 폴더(user_brands)는 로그인한 나만 보고 고치고,
// brands/product_group/offer는 다 같이 읽지만 쓰기는 서비스 롤(수집 파이프라인)만 가능.

// 상품 클릭 후 뒤로가기(bfcache 복원)하면 iOS가 자체적으로 스크롤을 0으로 리셋해버리는 게
// 진짜 원인이었음(실측 확인됨). pageshow에서 우리가 다시 옮겨도 iOS가 그 뒤에 또 0으로
// 되돌리는 경쟁이 계속 있었는데, 'manual'로 바꾸면 브라우저가 스크롤 복원 자체를 안 건드리고
// 전적으로 우리(pageshow 핸들러)에게 맡긴다 — 애초에 싸울 상대가 없어짐.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

// "로그인 상태 유지" 체크박스 값에 따라 세션 토큰을 localStorage(껐다 켜도 유지)
// 또는 sessionStorage(탭 닫으면 삭제)에 쓴다. 체크 여부 자체는 항상 localStorage에 기억.
const REMEMBER_KEY = 'auth_remember';
function setRememberLogin(remember) {
  try { localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0'); } catch {}
}
function shouldRemember() {
  try { return localStorage.getItem(REMEMBER_KEY) !== '0'; } catch { return true; }
}
const hybridStorage = {
  getItem: (key) => localStorage.getItem(key) ?? sessionStorage.getItem(key),
  setItem: (key, value) => {
    (shouldRemember() ? localStorage : sessionStorage).setItem(key, value);
    (shouldRemember() ? sessionStorage : localStorage).removeItem(key);
  },
  removeItem: (key) => { localStorage.removeItem(key); sessionStorage.removeItem(key); },
};

const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,    // 세션을 저장 → 앱 다시 열어도 로그인 유지
    autoRefreshToken: true,  // 토큰 만료 전에 자동 갱신
    storage: hybridStorage,
    detectSessionInUrl: false,
  },
});
let currentUser = null;
let myFolderIds = []; // 현재 보고 있는 폴더(내 폴더 또는 공유받은 폴더)에 있는 brand_id 목록
let allBrands = [];   // "내 폴더" 다이얼로그용 전체 브랜드 목록
// 여러 개를 동시에 고를 수 있다. 각 원소는 그룹 id(그 그룹 전체) 또는 카테고리 id(하나)
try { history.scrollRestoration = 'manual'; } catch {} // 스크롤 복원은 아래 restoreScrollIfMatching이 직접 처리
let catSel = [];
let curated = null; // #20 대시보드에서 골라 준 상품만 보기 { label, ids } — 조건 표의 ×나 로고로 풀림
window.showCurated = (label, ids) => { curated = ids && ids.length ? { label, ids: ids.slice(0, 60) } : null; currentPage = 1; go(); };
let colorSel = []; // 선택한 색상 id들
let pendingSize = ''; // URL에서 복원한 사이즈 — 사이즈 옵션이 아직 안 채워진 부팅 중에도 검색/주소에 유지하려고 따로 들고 있음
const getSize = () => document.getElementById('size').value || pendingSize;
let renderSeq = 0; // 응답이 뒤바뀌어 도착해도(예: 칩을 빠르게 여러 번 누를 때) 마지막 요청 결과만 그리게 함
let myFolders = [];        // 로그인한 사람의 폴더 목록 [{id,name,share_id}] (최대 3개)
let currentFolderId = null; // 지금 검색에 쓰이는 폴더 id
let sharedView = null;      // 공유 링크로 남의 폴더를 보는 중이면 {id,name,share_id,user_id}
let bootComplete = false;   // 부팅 흐름이 스크롤 복원 여부를 판단하기 전까지, 초기 세션 감지 이벤트가 go()로 화면을 덮어쓰지 않게 막는 플래그
const PAGE_SIZE = 60;
let currentPage = 1; // 1부터 시작
let lastTotal = 0;
// 전체 개수는 상품 목록과 따로 센다(같이 세면 서버가 4~8초 걸리거나 시간 초과 — 2026-12-08 실측).
// 'exact' 정확한 수 / 'approx' 어림수(정확히 세다 시간 초과) / 'wait' 아직 세는 중
let totalState = 'exact';
const countCache = new Map(); // 같은 조건을 다시 볼 때 개수를 바로 보여 주기

// "müdule"/"jabbérwocky"처럼 발음기호 들어간 브랜드명을 "mudule"/"jabberwocky"로 쳐도 찾게.
const foldAccents = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// 브랜드명 abc 순 정렬, 숫자로 시작하는 브랜드는 맨 아래로.
function compareBrandNames(a, b) {
  const ad = /^[0-9]/.test(a);
  const bd = /^[0-9]/.test(b);
  if (ad !== bd) return ad ? 1 : -1;
  return a.localeCompare(b, 'en', { sensitivity: 'base' });
}

// 카테고리 태그마다 같은 이름은 항상 같은 색이 나오도록(리로드해도 안 바뀌게) 해시로 고정 배정.
const TAG_PALETTE = [
  { bg: '#fdece3', fg: '#a8532f' },
  { bg: '#eaf0fb', fg: '#3b5998' },
  { bg: '#eef7ee', fg: '#3a7d3a' },
  { bg: '#f7eefb', fg: '#7c4a9e' },
  { bg: '#fdf6e0', fg: '#93720f' },
  { bg: '#fdeef1', fg: '#a83a5c' },
];
function tagColor(label) {
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return TAG_PALETTE[h % TAG_PALETTE.length];
}

// window.prompt()/confirm()은 카카오톡·네이버 인앱 브라우저 등 일부 환경에서 아예 안 뜨는 경우가 있어서,
// 폴더 생성/이름변경/삭제처럼 실제 입력이 필요한 곳은 직접 만든 dialog 기반 헬퍼로 대체.
function askText(title, defaultValue) {
  return new Promise((resolve) => {
    const dlg = document.getElementById('promptDialog');
    document.getElementById('promptTitle').textContent = title;
    const input = document.getElementById('promptInput');
    input.value = defaultValue || '';
    const okBtn = document.getElementById('promptOkBtn');
    const cancelBtn = document.getElementById('promptCancelBtn');
    const finish = (value) => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onKeydown);
      dlg.removeEventListener('cancel', onCancel);
      dlg.close();
      resolve(value);
    };
    const onOk = () => finish(input.value.trim());
    const onCancel = () => finish(null);
    const onKeydown = (e) => { if (e.key === 'Enter') onOk(); };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('keydown', onKeydown);
    dlg.addEventListener('cancel', onCancel);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

function askConfirm(message) {
  return new Promise((resolve) => {
    const dlg = document.getElementById('confirmDialog');
    document.getElementById('confirmMessage').textContent = message;
    const okBtn = document.getElementById('confirmOkBtn');
    const cancelBtn = document.getElementById('confirmCancelBtn');
    const finish = (value) => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onCancel);
      dlg.close();
      resolve(value);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onCancel);
    dlg.showModal();
  });
}

function askAlert(message) {
  return new Promise((resolve) => {
    const dlg = document.getElementById('confirmDialog');
    document.getElementById('confirmMessage').textContent = message;
    const okBtn = document.getElementById('confirmOkBtn');
    const cancelBtn = document.getElementById('confirmCancelBtn');
    cancelBtn.style.display = 'none';
    const finish = () => {
      okBtn.removeEventListener('click', onOk);
      dlg.removeEventListener('cancel', onOk);
      cancelBtn.style.display = '';
      dlg.close();
      resolve();
    };
    const onOk = () => finish();
    okBtn.addEventListener('click', onOk);
    dlg.addEventListener('cancel', onOk);
    dlg.showModal();
  });
}

const won = (n) => (n == null ? '' : '₩' + n.toLocaleString('ko-KR'));

// ---------------- 인증 (이메일 + 비밀번호) ----------------
function renderAuthArea() {
  const el = document.getElementById('authArea');
  if (currentUser) {
    el.innerHTML = `
      <button class="my-btn" onclick="openMyPage()"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M4.8 20c.9-3.7 3.6-5.6 7.2-5.6s6.3 1.9 7.2 5.6"/></svg>Mypage</button>`;
  } else {
    el.innerHTML = '<button onclick="openAuthDialog()">로그인</button>';
  }
  updateQaState();
}

let authMode = 'signin'; // 'signin' | 'signup'

function resetAuthMsg() {
  const msg = document.getElementById('authMsg');
  msg.className = '';
  msg.style.display = 'none';
  msg.textContent = '';
}

function openAuthDialog() {
  authMode = 'signin';
  updateAuthDialogMode();
  document.getElementById('authEmail').value = '';
  document.getElementById('authPassword').value = '';
  document.getElementById('authRemember').checked = shouldRemember();
  resetAuthMsg();
  authDialog.showModal();
}

function toggleAuthMode() {
  authMode = authMode === 'signin' ? 'signup' : 'signin';
  resetAuthMsg();
  updateAuthDialogMode();
}

function updateAuthDialogMode() {
  document.getElementById('authDialogTitle').textContent = authMode === 'signin' ? '로그인' : '회원가입';
  document.getElementById('authSubmitBtn').textContent = authMode === 'signin' ? '로그인' : '회원가입';
  document.getElementById('authForgotLink').style.display = authMode === 'signin' ? '' : 'none';
  document.getElementById('authToggleText').innerHTML = authMode === 'signin'
    ? '계정이 없으신가요? <button class="linklike" onclick="toggleAuthMode()">회원가입</button>'
    : '이미 계정이 있으신가요? <button class="linklike" onclick="toggleAuthMode()">로그인</button>';
}

async function requestPasswordReset() {
  const email = document.getElementById('authEmail').value.trim();
  const msg = document.getElementById('authMsg');
  if (!email) { msg.className = 'warn'; msg.style.display = 'block'; msg.textContent = '이메일을 먼저 입력해 주십시오.'; return; }
  msg.className = '';
  msg.style.display = 'block';
  msg.textContent = '전송 중…';
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  if (error) { msg.className = 'warn'; msg.textContent = error.message; return; }
  msg.className = 'ok';
  msg.textContent = '비밀번호 재설정 메일을 보냈습니다. 메일함을 확인해 주십시오.';
}

// ---------------- 마이페이지 / 문의(Q&A) ----------------
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function showMsg(id, kind, text) {
  const el = document.getElementById(id);
  el.className = kind;
  el.textContent = text;
  el.style.display = text ? 'block' : 'none';
}
// 등록된 브랜드 / 내가 추가한 브랜드 현황 (브랜드 목록은 부팅 때 이미 받아둠)
function brandStats() {
  const mine = currentUser ? allBrands.filter((b) => b.added_by === currentUser.id).length : 0;
  return { total: allBrands.length, mine };
}
function renderBrandStats() {
  const s = brandStats();
  const fmtN = (n) => n.toLocaleString('ko-KR');
  const all = document.getElementById('statAll');
  const mine = document.getElementById('statMine');
  if (all) all.textContent = fmtN(s.total);
  if (mine) mine.textContent = fmtN(s.mine);
  const checked = document.getElementById('statChecked');
  if (checked) checked.textContent = fmtN(allBrands.filter((b) => myFolderIds.includes(b.id)).length);
}
function openAddDialog() {
  addDialog.showModal();
}
function openMyPage() { // #17 마이: 전체 화면
  if (!currentUser) { openAuthDialog(); return; }
  const em = currentUser.email || '';
  document.getElementById('myEmail').textContent = em;
  document.getElementById('myName').textContent = em.split('@')[0];
  document.getElementById('myAv').textContent = (em.match(/[0-9A-Za-z가-힣]/) || ['?'])[0].toUpperCase();
  document.getElementById('myBrandN').textContent = myFolderIds.length;
  document.getElementById('myFolderN').textContent = myFolders.length;
  if (window.showMyView) window.showMyView();
}
function openPwSheet() {
  document.getElementById('myNewPw').value = '';
  document.getElementById('myNewPw2').value = '';
  showMsg('myMsg', '', '');
  if (!pwDialog.open) pwDialog.showModal();
}
async function signOutFromMy() {
  if (window.hideAiView) window.hideAiView();
  await signOut();
}
// 오른쪽 아래 Q&A 버튼 → 패널 열기/닫기
function updateQaState() {
  const panel = document.getElementById('qaPanel');
  if (!panel) return;
  panel.classList.toggle('authed', !!currentUser);
  if (currentUser && panel.classList.contains('open') && panel.dataset.view === 'mine') loadMyQuestions();
}
const QA_TITLES = { home: '', compose: '질문하기', mine: '내 질문' };
function setQaView(v) {
  const panel = document.getElementById('qaPanel');
  panel.dataset.view = v;
  document.getElementById('qaPageTitle').textContent = QA_TITLES[v] || '';
  for (const b of panel.querySelectorAll('.qa-tabs button')) b.classList.toggle('on', b.dataset.v === v || (v === 'compose' && b.dataset.v === 'home'));
  const body = panel.querySelector('.qa-body'); if (body) body.scrollTop = 0;
  if (v === 'mine' && currentUser) loadMyQuestions();
  if (v === 'compose' && currentUser) setTimeout(() => document.getElementById('qnaTitle')?.focus(), 50);
}
function qaStart() {
  if (!currentUser) { setQaView('compose'); return; } // 로그인 안내가 보이도록
  showMsg('qnaMsg', '', '');
  setQaView('compose');
}
function toggleQa(force) {
  const panel = document.getElementById('qaPanel');
  const fab = document.getElementById('qaFab');
  const open = typeof force === 'boolean' ? force : !panel.classList.contains('open');
  panel.classList.toggle('open', open);
  fab.setAttribute('aria-expanded', String(open));
  if (open) { showMsg('qnaMsg', '', ''); setQaView('home'); updateQaState(); }
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleQa(false); });
async function changePassword() {
  const pw = document.getElementById('myNewPw').value;
  const pw2 = document.getElementById('myNewPw2').value;
  if (pw.length < 6) { showMsg('myMsg', 'warn', '새 비밀번호는 6자 이상이어야 합니다.'); return; }
  if (pw !== pw2) { showMsg('myMsg', 'warn', '새 비밀번호 확인이 일치하지 않습니다.'); return; }
  showMsg('myMsg', '', '변경 중…');
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) { showMsg('myMsg', 'warn', /different from the old password/i.test(error.message) ? '지금 쓰는 비밀번호와 달라야 합니다.' : error.message); return; }
  document.getElementById('myNewPw').value = '';
  document.getElementById('myNewPw2').value = '';
  showMsg('myMsg', 'ok', '비밀번호를 변경했습니다. 다음 로그인부터 새 비밀번호를 사용해 주십시오.');
}
async function sendResetMail() {
  if (!currentUser?.email) return;
  showMsg('myMsg', '', '전송 중…');
  const { error } = await sb.auth.resetPasswordForEmail(currentUser.email, { redirectTo: location.origin + location.pathname });
  if (error) { showMsg('myMsg', 'warn', error.message); return; }
  showMsg('myMsg', 'ok', '재설정 메일을 보냈습니다. 메일함을 확인해 주십시오.');
}
async function loadMyQuestions() {
  const list = document.getElementById('qnaList');
  const { data, error } = await sb.from('qna_posts').select('id,title,body,answer,answered_at,created_at').order('created_at', { ascending: false });
  if (error) { list.innerHTML = '<p class="qa-empty">질문 내역을 불러오지 못했습니다.</p>'; return; }
  if (!data.length) { list.innerHTML = '<p class="qa-empty">아직 남긴 질문이 없습니다.<br>홈에서 질문하기를 눌러 보십시오.</p>'; return; }
  const fmt = (t) => new Date(t).toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
  list.innerHTML = data.map((q) => `
    <div class="qna-item">
      <div class="qna-head"><span class="qna-title">${escHtml(q.title)}</span><span class="qna-status ${q.answer ? 'done' : ''}">${q.answer ? '답변 완료' : '답변 대기'}</span></div>
      <span class="qna-date">${fmt(q.created_at)}</span>
      <div class="qna-body">${escHtml(q.body)}</div>
      ${q.answer ? `<div class="qna-answer"><b>운영진 답변 · ${fmt(q.answered_at || q.created_at)}</b>${escHtml(q.answer)}</div>` : ''}
      <div class="qna-actions"><button class="linklike" onclick="deleteQuestion(${q.id})">삭제</button></div>
    </div>`).join('');
}
async function submitQuestion() {
  const title = document.getElementById('qnaTitle').value.trim();
  const body = document.getElementById('qnaBody').value.trim();
  if (!title || !body) { showMsg('qnaMsg', 'warn', '제목과 내용을 모두 입력해 주십시오.'); return; }
  showMsg('qnaMsg', '', '등록 중…');
  const { error } = await sb.from('qna_posts').insert({ user_id: currentUser.id, title, body });
  if (error) {
    showMsg('qnaMsg', 'warn', /row-level security|violates/i.test(error.message) ? '질문은 하루 10개까지 남길 수 있습니다. 내일 다시 시도해 주십시오.' : error.message);
    return;
  }
  document.getElementById('qnaTitle').value = '';
  document.getElementById('qnaBody').value = '';
  showMsg('qnaMsg', 'ok', '질문을 등록했습니다. 운영진이 확인하고 답변을 남겨 드립니다.');
  loadMyQuestions();
  setTimeout(() => { if (document.getElementById('qaPanel').dataset.view === 'compose') setQaView('mine'); }, 1100);
}
async function deleteQuestion(id) {
  if (!(await askConfirm('이 질문을 삭제하시겠습니까?'))) return;
  const { error } = await sb.from('qna_posts').delete().eq('id', id);
  if (error) { showMsg('qnaMsg', 'warn', error.message); return; }
  loadMyQuestions();
}

function authErrorMessage(error, mode) {
  const m = error.message || '';
  if (/invalid login credentials/i.test(m)) return '이메일 또는 비밀번호가 올바르지 않습니다.';
  if (/email not confirmed/i.test(m)) return '이메일 인증이 필요합니다. 메일함을 확인해 주십시오.';
  if (mode === 'signup' && /already registered|already been registered|user already exists/i.test(m)) return '이미 가입된 이메일입니다. 로그인해 주십시오.';
  if (/password should be at least/i.test(m)) return '비밀번호는 6자 이상이어야 합니다.';
  return m;
}

async function submitAuth() {
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPassword').value;
  const msg = document.getElementById('authMsg');
  if (!email || !password) { msg.className = 'warn'; msg.textContent = '이메일과 비밀번호를 입력해 주십시오.'; return; }

  msg.className = '';
  msg.style.display = 'block';
  msg.textContent = '처리 중…';
  setRememberLogin(document.getElementById('authRemember').checked);
  if (authMode === 'signin') {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) { msg.className = 'warn'; msg.textContent = authErrorMessage(error, 'signin'); return; }
    authDialog.close();
  } else {
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) { msg.className = 'warn'; msg.textContent = authErrorMessage(error, 'signup'); return; }
    if (data.session) {
      authDialog.close();
    } else {
      msg.className = 'ok';
      msg.textContent = '가입 확인 메일을 보냈습니다. 메일함에서 확인 후 로그인해 주십시오.';
    }
  }
}

async function signOut() {
  await sb.auth.signOut();
}

// 로그인한 사람이 실제로 바뀌었는지 보려고 마지막으로 처리한 user id를 기억한다(undefined = 아직 모름).
// supabase-js는 앱을 백그라운드에 뒀다 다시 열 때마다(토큰 갱신 / 탭 복귀) 같은 사람의 SIGNED_IN·TOKEN_REFRESHED
// 이벤트를 또 보내는데, 예전엔 그때마다 폴더·브랜드를 다시 받고 go()로 1페이지부터 다시 그려서
// "유튜브 보다 오면 1페이지로 돌아가 있고 사진이 다시 흰색으로 로딩"되는 증상이 났다.
let lastAuthUserId;
// 로그인 직후 데이터가 올 때까지, 로그아웃 상태 안내 문구가 흐릿하게 남아있지 않도록 상품 자리 표시(스켈레톤)를 보여준다
function showGridSkeleton() {
  const grid = document.getElementById('grid');
  document.getElementById('meta').textContent = '';
  document.getElementById('moreWrap').style.display = 'none';
  grid.classList.remove('loading');
  grid.innerHTML = Array.from({ length: 8 }, () => '<div class="card sk"><div class="imgwrap"></div><div class="body"><i></i><i class="s"></i></div></div>').join('');
  renderedSig = '';
}
sb.auth.onAuthStateChange(async (event, session) => {
  if (event === 'PASSWORD_RECOVERY') {
    const newPassword = prompt('새 비밀번호를 입력해 주십시오 (6자 이상)');
    if (newPassword) {
      const { error } = await sb.auth.updateUser({ password: newPassword });
      alert(error ? '오류: ' + error.message : '비밀번호가 변경됐습니다.');
    }
  }
  const newId = session?.user?.id || null;
  currentUser = session?.user || null;
  // 첫 세션 감지는 부팅 흐름이 알아서 처리하고, 같은 사람의 재알림은 화면을 건드릴 이유가 없다.
  if (event === 'INITIAL_SESSION' || lastAuthUserId === undefined) { lastAuthUserId = newId; return; }
  if (newId === lastAuthUserId) return;
  lastAuthUserId = newId;
  renderAuthArea();
  if (!sharedView) {
    if (currentUser) {
      showGridSkeleton();
      await Promise.all([loadMyFolders(), loadAllBrands()]); // 서로 기다릴 필요 없어서 동시에
      renderBrandFilter(); // 내 폴더가 정해진 뒤 브랜드 필터를 다시 채움
    } else {
      myFolders = [];
      currentFolderId = null;
      myFolderIds = [];
    }
    renderFolderTabs();
    updateFolderNavLabel();
    // 부팅 중 처음 감지되는 세션 이벤트는 부팅 흐름(스크롤 복원 or go())이 알아서 처리하므로 건너뜀 —
    // 안 그러면 뒤로가기로 돌아왔을 때 복원한 화면을 이 go()가 바로 덮어써버림.
    if (bootComplete) go();
  }
});

// ---------------- 폴더 (사람마다 최대 3개, 공유 가능) ----------------
async function loadMyFolders() {
  // 폴더 목록과 "내 모든 폴더의 브랜드"를 동시에 받아서(왕복 1번 절약) 현재 폴더 것만 골라 쓴다.
  const [fRes, ubRes] = await Promise.all([
    sb.from('folders').select('id,name,share_id').eq('user_id', currentUser.id).order('created_at'),
    sb.from('user_brands').select('folder_id,brand_id').eq('user_id', currentUser.id),
  ]);
  const { data, error } = fRes;
  if (error) { console.error(error); return; }
  myFolders = data;
  if (myFolders.length === 0) { await createFolder(true); return; }
  if (!currentFolderId || !myFolders.some((f) => f.id === currentFolderId)) currentFolderId = myFolders[0].id;
  if (ubRes.error) { await loadFolderBrandIds(); return; }
  myFolderIds = ubRes.data.filter((r) => r.folder_id === currentFolderId).map((r) => r.brand_id);
  try { localStorage.setItem('sf_ids', JSON.stringify({ uid: currentUser?.id, folderId: currentFolderId, ids: myFolderIds })); } catch {}
}

async function loadFolderBrandIds() {
  const { data, error } = await sb.from('user_brands').select('brand_id').eq('folder_id', currentFolderId);
  if (error) { console.error(error); return; }
  myFolderIds = data.map((r) => r.brand_id);
  try { localStorage.setItem('sf_ids', JSON.stringify({ uid: currentUser?.id, folderId: currentFolderId, ids: myFolderIds })); } catch {}
}

async function createFolder(silent) {
  if (myFolders.length >= 3) { await askAlert('폴더는 최대 3개까지 만들 수 있습니다.'); return; }
  let name = '내 폴더';
  if (!silent) {
    name = await askText('새 폴더 이름', `폴더 ${myFolders.length + 1}`);
    if (!name) return;
  }
  const { data, error } = await sb.from('folders').insert({ user_id: currentUser.id, name }).select('id,name,share_id').single();
  if (error) { await askAlert(error.message); return; }
  myFolders.push(data);
  currentFolderId = data.id;
  await loadFolderBrandIds();
  renderFolderTabs();
  renderFolderList();
  updateFolderNavLabel();
  renderBrandFilter();
  if (!silent) go(); // 로그인/부팅 중 자동 생성(silent)일 땐 호출한 쪽이 한 번만 그린다(두 번 그려져 깜빡이던 원인)
}

async function renameFolder() {
  const f = myFolders.find((x) => x.id === currentFolderId);
  if (!f) return;
  const name = await askText('폴더 이름 변경', f.name);
  if (!name || name === f.name) return;
  const { error } = await sb.from('folders').update({ name }).eq('id', currentFolderId);
  if (error) { await askAlert(error.message); return; }
  f.name = name;
  renderFolderTabs();
  updateFolderNavLabel();
}

async function deleteFolder() {
  if (myFolders.length <= 1) { await askAlert('마지막 폴더는 삭제할 수 없습니다.'); return; }
  const f = myFolders.find((x) => x.id === currentFolderId);
  if (!f || !(await askConfirm(`"${f.name}" 폴더를 삭제할까요? 안에 담긴 브랜드 목록도 함께 사라집니다.`))) return;
  const { error } = await sb.from('folders').delete().eq('id', currentFolderId);
  if (error) { await askAlert(error.message); return; }
  myFolders = myFolders.filter((x) => x.id !== currentFolderId);
  currentFolderId = myFolders[0].id;
  await loadFolderBrandIds();
  renderFolderTabs();
  renderFolderList();
  updateFolderNavLabel();
  renderBrandFilter();
  go();
}

async function switchFolder(id) {
  if (sharedView || id === currentFolderId) return;
  currentFolderId = id;
  await loadFolderBrandIds();
  renderFolderTabs();
  renderFolderList();
  updateFolderNavLabel();
  renderBrandFilter();
  go();
}

async function copyShareLink() {
  const f = myFolders.find((x) => x.id === currentFolderId);
  if (!f) return;
  const url = `${location.origin}${location.pathname}?share=${f.share_id}`;
  const msg = document.getElementById('folderMsg');
  try {
    await navigator.clipboard.writeText(url);
    msg.className = 'ok';
    msg.textContent = '공유 링크가 복사됐습니다!';
  } catch {
    prompt('링크를 복사해서 공유하십시오', url);
  }
}

async function loadSharedFolder(shareId) {
  const { data: folder, error } = await sb.from('folders').select('id,name,share_id,user_id').eq('share_id', shareId).single();
  if (error || !folder) { alert('존재하지 않거나 삭제된 공유 링크입니다.'); return; }
  sharedView = folder;
  currentFolderId = folder.id;
  await loadFolderBrandIds();
  renderSharedBanner();
  renderBrandFilter();
}

async function exitSharedView() {
  sharedView = null;
  const url = new URL(location.href);
  url.searchParams.delete('share');
  history.replaceState(0, '', url.pathname + (url.search || ''));
  if (currentUser) {
    await loadMyFolders();
  } else {
    myFolders = [];
    currentFolderId = null;
    myFolderIds = [];
  }
  renderFolderTabs();
  updateFolderNavLabel();
  renderSharedBanner();
  renderBrandFilter();
  go();
}

function renderSharedBanner() {
  const el = document.getElementById('sharedBanner');
  const addBtn = document.getElementById('addBrandBtn');
  if (!el) return;
  if (sharedView) {
    el.style.display = 'flex';
    el.innerHTML = `<span><b>${sharedView.name}</b> 폴더를 보는 중입니다 (다른 사람과 공유됨)</span>
      <button class="linklike" onclick="exitSharedView()">내 폴더로 돌아가기</button>`;
    if (addBtn) addBtn.style.display = 'none';
  } else {
    el.style.display = 'none';
    el.innerHTML = '';
    if (addBtn) addBtn.style.display = '';
  }
}

function updateFolderNavLabel() {
  const btn = document.getElementById('folderNavBtn');
  if (!btn) return;
  const lbl = btn.querySelector('.lbl') || btn;
  if (sharedView) { lbl.textContent = sharedView.name; return; }
  const f = myFolders.find((x) => x.id === currentFolderId);
  lbl.textContent = f ? f.name : '내 폴더';
}

function renderFolderTabs() {
  const wrap = document.getElementById('folderTabs');
  const manage = document.getElementById('folderManageRow');
  if (!wrap) return;
  if (sharedView) {
    wrap.innerHTML = '<div class="shared-note">다른 사람의 폴더입니다 — 보기만 가능합니다.</div>';
    if (manage) manage.style.display = 'none';
    return;
  }
  if (!currentUser) {
    wrap.innerHTML = '';
    if (manage) manage.style.display = 'none';
    return;
  }
  wrap.innerHTML = myFolders
    .map((f) => `<button class="ftab ${f.id === currentFolderId ? 'active' : ''}" onclick="switchFolder(${f.id})">${f.name}</button>`)
    .join('') + (myFolders.length < 3 ? '<button class="ftab ftab-add" onclick="createFolder()">+ 새 폴더</button>' : '');
  if (manage) manage.style.display = 'flex';
  const delBtn = document.getElementById('deleteFolderBtn');
  if (delBtn) delBtn.style.display = myFolders.length <= 1 ? 'none' : '';
}

async function loadAllBrands() {
  // 'excluded'만 빼고 다 가져옴 — pending/needs_review도 내 폴더 목록엔 보여야
  // 방금 등록한 브랜드가 "등록은 됐는데 목록엔 안 보임" 처럼 느껴지지 않음.
  const { data, error } = await sb
    .from('brands')
    .select('id,name,type,status,added_by')
    .neq('status', 'excluded');
  if (error) { console.error(error); return; }
  allBrands = data.sort((a, b) => compareBrandNames(a.name, b.name));
  renderBrandFilter();
}

let folderListFilter = 'all'; // 'all' | 'checked'(이 폴더에 담은 브랜드만) | 'mine' — 폴더 다이얼로그 브랜드 목록 필터
function setFolderListFilter(f) {
  folderListFilter = f;
  for (const btn of document.querySelectorAll('#folderFilterRow .stat-tile')) {
    btn.classList.toggle('active', btn.dataset.filter === f);
  }
  renderFolderList();
}

let brandComboOptions = []; // 브랜드 검색창 자동완성용 이름 목록(정렬됨)

function renderBrandFilter() {
  const sel = document.getElementById('brand');
  const current = sel.value;
  sel.innerHTML = '<option value="">브랜드 전체</option>';
  // 검색 필터용 드롭다운은 실제 상품이 있는 ready 브랜드만
  const mine = allBrands.filter((b) => b.status === 'ready' && myFolderIds.includes(b.id)).sort((a, b) => compareBrandNames(a.name, b.name));
  for (const b of mine) sel.insertAdjacentHTML('beforeend', `<option value="${b.name}">${b.name}</option>`);
  sel.value = current;
  brandComboOptions = mine.map((b) => b.name);
  const brandInput = document.getElementById('brandInput');
  if (brandInput && document.activeElement !== brandInput) brandInput.value = current || '';
  syncBrandComboState();
  loadSizeOptions();
}

// ---------------- 브랜드 검색 콤보(select는 값 저장용으로 숨겨서 그대로 두고, 위에 검색 가능한 입력을 얹음) ----------------
// "브랜드 전체"를 누르면 전체 목록이 펼쳐지고 글자를 치면 바로 걸러진다. 이미 고른 브랜드가 있어도
// 누르면 글자가 선택돼 있어서 바로 새로 칠 수 있고, 목록은 전체부터 보여준다.
function syncBrandComboState() {
  const v = document.getElementById('brand').value;
  document.querySelector('.brand-combo')?.classList.toggle('has-value', !!v);
}

function openBrandCombo() {
  const input = document.getElementById('brandInput');
  input.placeholder = '브랜드 검색';
  filterBrandCombo(true);
  document.getElementById('brandComboList').classList.add('open');
  input.select();
}

// #28 PC: 브랜드 목록을 펼친 채 페이지를 스크롤하면 목록만 떨어져 상품 위에 떠 있었다 → 스크롤하면 접는다(휴대폰은 필터 시트 안이라 해당 없음)
addEventListener('scroll', () => {
  if (innerWidth > 700 && document.getElementById('brandComboList').classList.contains('open')) { closeBrandCombo(); document.getElementById('brandInput').blur(); }
}, { passive: true });
function closeBrandCombo() {
  const input = document.getElementById('brandInput');
  document.getElementById('brandComboList').classList.remove('open');
  input.placeholder = '브랜드 전체';
  input.value = document.getElementById('brand').value || ''; // 고르지 않고 닫으면 원래 선택으로 되돌림
}

function filterBrandCombo(showAll) {
  const list = document.getElementById('brandComboList');
  const q = showAll === true ? '' : foldAccents(document.getElementById('brandInput').value || '');
  const matches = brandComboOptions.filter((n) => foldAccents(n).includes(q));
  const allOpt = '<div class="brand-combo-item" data-value="">브랜드 전체</div>';
  list.innerHTML =
    allOpt +
    (matches.length
      ? matches.map((n) => `<div class="brand-combo-item" data-value="${n}">${n}</div>`).join('')
      : '<div class="brand-combo-empty">일치하는 브랜드 없음</div>');
  list.classList.add('open');
}

function brandComboKey(e) {
  if (e.key === 'Escape') { closeBrandCombo(); e.target.blur(); return; }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const q = foldAccents(e.target.value || '');
  const first = brandComboOptions.find((n) => foldAccents(n).includes(q));
  pickBrand(q && first ? first : '');
  e.target.blur();
}

function pickBrand(name) {
  document.getElementById('brand').value = name;
  document.getElementById('brandInput').value = name || '';
  document.getElementById('brandComboList').classList.remove('open');
  document.getElementById('brandInput').placeholder = '브랜드 전체';
  syncBrandComboState();
  go();
}

document.addEventListener('click', (e) => {
  const item = e.target.closest('.brand-combo-item');
  if (item) { pickBrand(item.dataset.value); return; }
  if (!e.target.closest('.brand-combo') && document.getElementById('brandComboList').classList.contains('open')) closeBrandCombo();
});

// ---------------- 사이즈 필터: 사이트마다 표기가 다 달라서(SMALL/S, 1/2/3, 신발 220~290 등)
// 고정 목록 대신 지금 폴더 안 상품에 실제로 있는 값만 보여주고, 흔한 동의어는 하나로 묶음.
const SIZE_ALIASES = {
  XS: ['XS', 'X-SMALL', 'XSMALL'],
  S: ['S', 'SMALL'],
  M: ['M', 'MEDIUM'],
  L: ['L', 'LARGE'],
  XL: ['XL', 'X-LARGE', 'XLARGE'],
  XXL: ['XXL', 'XX-LARGE', '2XL'],
  OS: ['OS', 'ONE SIZE', 'FREE', 'FREE SIZE'],
};
const SIZE_ALIAS_LOOKUP = {};
for (const [label, variants] of Object.entries(SIZE_ALIASES)) {
  for (const v of variants) SIZE_ALIAS_LOOKUP[v] = label;
}
function sizeVariants(label) {
  return SIZE_ALIASES[label] || [label];
}

let sizeOptions = []; // 지금 폴더에 실제로 존재하는 사이즈 표시 라벨(정렬됨)

// 부팅 중 renderBrandFilter()가 여러 번 불리는데 그때마다 전 상품 사이즈를 처음부터 다시 받아서
// (수천 행 × 수십 번 요청) 사진 로딩과 네트워크를 다퉜음 → 같은 폴더면 한 번만, 결과는 localStorage에도 캐시.
let sizeLoadKey = '';
let sizeLoadPromise = null;
const SIZE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
function sizeCacheKey() { return 'sf_sizes:' + [...myFolderIds].sort().join(','); }
async function loadSizeOptions() {
  if ((!currentUser && !sharedView) || !myFolderIds.length) {
    sizeOptions = [];
    renderSizeFilter();
    return;
  }
  const key = sizeCacheKey();
  if (key === sizeLoadKey && sizeLoadPromise) return sizeLoadPromise;
  sizeLoadKey = key;
  sizeLoadPromise = loadSizeOptionsUncached(key);
  return sizeLoadPromise;
}
async function loadSizeOptionsUncached(key) {
  try {
    const c = JSON.parse(localStorage.getItem(key) || 'null');
    if (c && Date.now() - c.at < SIZE_CACHE_TTL_MS && Array.isArray(c.options)) {
      sizeOptions = c.options;
      renderSizeFilter();
      return;
    }
  } catch {}
  // 첫 화면 사진 로딩과 네트워크를 다투지 않게, 캐시가 없을 때의 무거운 전체 조회는 첫 화면이 준비된 뒤(최대 4초)로 미룬다.
  await Promise.race([homeReady, new Promise((r) => setTimeout(r, 4000))]);
  // select는 기본 1000행 제한이 있어서, 폴더 상품이 그보다 많으면 뒤쪽 사이즈를 놓치므로 끝까지 페이지네이션.
  // 첫 페이지에서 총 개수를 알아내고, 나머지 페이지는 동시에 받는다(예전엔 7~13번을 줄줄이 기다렸음).
  const fetchPage = (from) => sb.from('product_group').select('sizes', { count: from === 0 ? 'exact' : undefined }).in('brand_id', myFolderIds).gt('min_price', 0).not('image', 'is', null).neq('image', '').range(from, from + 999);
  const first = await fetchPage(0);
  if (first.error) { console.error(first.error); sizeLoadKey = ''; return; } // 실패하면 다음에 다시 시도
  const rows = [...first.data];
  const total = first.count || first.data.length;
  const pending = [];
  for (let from = 1000; from < total; from += 1000) pending.push(fetchPage(from));
  for (const r of await Promise.all(pending)) {
    if (r.error) { console.error(r.error); sizeLoadKey = ''; return; }
    rows.push(...r.data);
  }
  const normalized = new Set();
  const others = new Set();
  for (const row of rows) {
    for (const raw of row.sizes || []) {
      const cleaned = String(raw).replace(/\s*\([^)]*\)\s*/g, '').trim(); // "1 (LAST ONE)" -> "1"
      const label = SIZE_ALIAS_LOOKUP[cleaned.toUpperCase()];
      if (label) normalized.add(label);
      else if (cleaned) others.add(cleaned);
    }
  }
  const clothingOrder = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'OS'];
  const clothing = clothingOrder.filter((l) => normalized.has(l));
  const rest = [...others].sort((a, b) => {
    const an = parseFloat(a);
    const bn = parseFloat(b);
    if (!isNaN(an) && !isNaN(bn)) return an - bn;
    if (!isNaN(an)) return -1;
    if (!isNaN(bn)) return 1;
    return a.localeCompare(b);
  });
  sizeOptions = [...clothing, ...rest];
  try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), options: sizeOptions })); } catch {}
  renderSizeFilter();
}

function renderSizeFilter() {
  const sel = document.getElementById('size');
  const current = sel.value || pendingSize;
  sel.innerHTML = '<option value="">사이즈 전체</option>';
  for (const s of sizeOptions) sel.insertAdjacentHTML('beforeend', `<option value="${s}">${s}</option>`);
  sel.value = sizeOptions.includes(current) ? current : '';
  if (sizeOptions.length) pendingSize = ''; // 옵션이 채워졌으니 복원 끝(선택값이 옵션에 없으면 그냥 해제)
}

function currentFilteredBrands() {
  const q = foldAccents(document.getElementById('folderSearch').value || '');
  // 'checked': 브랜드가 수백·수천 개여도 이 폴더에 담은 것만 모아 보고 관리하게(#25 사용자 요청)
  const base = folderListFilter === 'mine' ? allBrands.filter((b) => b.added_by === currentUser.id)
    : folderListFilter === 'checked' ? allBrands.filter((b) => myFolderIds.includes(b.id)) : allBrands;
  return base.filter((b) => foldAccents(b.name).includes(q));
}

function renderFolderList() {
  renderBrandStats();
  const q = foldAccents(document.getElementById('folderSearch').value || '');
  const list = document.getElementById('folderList');
  const filterRow = document.getElementById('folderFilterRow');
  const selectAllRow = document.getElementById('folderSelectAllRow');
  if (sharedView) {
    if (filterRow) filterRow.style.display = 'none';
    if (selectAllRow) selectAllRow.style.display = 'none';
    const brands = allBrands.filter((b) => myFolderIds.includes(b.id) && foldAccents(b.name).includes(q));
    list.innerHTML = brands.length
      ? brands.map((b) => `<div class="folderRow"><span class="fname">${b.name}</span></div>`).join('')
      : '<div style="padding:12px;color:#a1a1aa">브랜드 없음</div>';
    return;
  }
  if (!currentUser) {
    if (filterRow) filterRow.style.display = 'none';
    if (selectAllRow) selectAllRow.style.display = 'none';
    list.innerHTML = '<div style="padding:12px;color:#a1a1aa">로그인하면 폴더를 만들 수 있습니다.</div>';
    return;
  }
  if (filterRow) filterRow.style.display = 'flex';
  const filtered = currentFilteredBrands();
  if (selectAllRow) {
    if (filtered.length) {
      selectAllRow.style.display = 'flex';
      const selectedCount = filtered.filter((b) => myFolderIds.includes(b.id)).length;
      const cb = document.getElementById('folderSelectAllCheckbox');
      cb.checked = selectedCount === filtered.length;
      cb.indeterminate = selectedCount > 0 && selectedCount < filtered.length;
      document.getElementById('folderSelectAllLabel').textContent =
        selectedCount === filtered.length ? `전체 해제 (${filtered.length})` : `전체 선택 (${filtered.length})`;
    } else {
      selectAllRow.style.display = 'none';
    }
  }
  list.innerHTML = filtered
    .map((b) => {
      const checked = myFolderIds.includes(b.id) ? 'checked' : '';
      const typeLabel = b.type === 'select_shop' ? '<span class="fbrand">편집샵</span>' : '';
      const statusLabel = b.status !== 'ready'
        ? `<span class="fbrand">${b.status === 'pending' ? '처리 중' : '수집 준비 중'}</span>`
        : '';
      return `<label class="folderRow">
        <input type="checkbox" data-brand="${b.id}" ${checked} onchange="toggleFolder('${b.id}', this.checked)">
        <span class="fname">${b.name}</span> ${typeLabel} ${statusLabel}
      </label>`;
    })
    .join('') || (folderListFilter === 'mine'
      ? '<div style="padding:12px;color:#a1a1aa">아직 등록한 브랜드가 없습니다.</div>'
      : folderListFilter === 'checked'
      ? '<div style="padding:12px;color:#a1a1aa">이 폴더에 담은 브랜드가 없습니다.</div>'
      : '<div style="padding:12px;color:#a1a1aa">결과 없음</div>');
}

async function toggleAllVisible() {
  if (!currentUser || sharedView) return;
  const visible = currentFilteredBrands();
  if (!visible.length) return;
  const msg = document.getElementById('folderMsg');
  const selectedCount = visible.filter((b) => myFolderIds.includes(b.id)).length;
  const shouldSelectAll = selectedCount < visible.length;

  if (shouldSelectAll) {
    const toAdd = visible.filter((b) => !myFolderIds.includes(b.id));
    if (toAdd.length) {
      const { error } = await sb
        .from('user_brands')
        .insert(toAdd.map((b) => ({ user_id: currentUser.id, folder_id: currentFolderId, brand_id: b.id })));
      if (error) { msg.className = 'warn'; msg.style.display = 'block'; msg.textContent = error.message; return; }
      myFolderIds.push(...toAdd.map((b) => b.id));
    }
  } else {
    const ids = visible.map((b) => b.id);
    const { error } = await sb.from('user_brands').delete().eq('folder_id', currentFolderId).in('brand_id', ids);
    if (error) { msg.className = 'warn'; msg.style.display = 'block'; msg.textContent = error.message; return; }
    myFolderIds = myFolderIds.filter((id) => !ids.includes(id));
  }

  const folderName = (myFolders.find((f) => f.id === currentFolderId) || {}).name || '내 폴더';
  msg.className = 'ok';
  msg.style.display = 'block';
  msg.textContent = `${folderName}: ${myFolderIds.length}개 브랜드`;
  renderFolderList();
  renderBrandFilter();
  updateFolderNavLabel();
}

async function toggleFolder(brandId, add) {
  const msg = document.getElementById('folderMsg');
  if (add) {
    const { error } = await sb.from('user_brands').insert({ user_id: currentUser.id, folder_id: currentFolderId, brand_id: brandId });
    if (error) { msg.className = 'warn'; msg.textContent = error.message; return; }
    myFolderIds.push(brandId);
  } else {
    const { error } = await sb.from('user_brands').delete().eq('folder_id', currentFolderId).eq('brand_id', brandId);
    if (error) { msg.className = 'warn'; msg.textContent = error.message; return; }
    myFolderIds = myFolderIds.filter((id) => id !== brandId);
  }
  const folderName = (myFolders.find((f) => f.id === currentFolderId) || {}).name || '내 폴더';
  msg.className = 'ok';
  msg.textContent = `${folderName}: ${myFolderIds.length}개 브랜드`;
  renderBrandFilter();
  renderBrandStats(); // "담은 브랜드" 숫자 바로 갱신(목록은 그대로 둬서 실수로 푼 체크를 다시 켤 수 있게)
  updateFolderNavLabel();
}

// ---------------- 브랜드 등록 ----------------
// Edge Function(register-brand)이 배포되면 즉시 판별 + 1~2분 안에 자동 수집까지 되지만,
// 아직 배포 전이거나 일시적으로 호출이 실패하는 경우에도 등록 자체는 항상 되어야 하므로
// (예전 방식: pending으로 접수만 해두면 매일 새벽 정기 수집이 판별+수집을 처리) 그쪽으로
// 자동 폴백한다. 그래서 이 함수 배포를 당장 안 해도 사이트는 정상 동작한다.
function slugify(hostname) {
  return hostname.replace(/^www\./, '').replace(/\.(com|co\.kr|kr|link|net|store|shop)$/i, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
}

async function submitAddFallback(urlInput, addToFolder, out) {
  let shopUrl;
  try { shopUrl = new URL(/^https?:\/\//i.test(urlInput) ? urlInput : `https://${urlInput}`).origin; }
  catch { out.className = 'warn'; out.textContent = 'URL 형식이 이상합니다.'; return; }

  // 브랜드 표시 이름은 사용자가 직접 입력하지 않고 URL에서 자동으로 뽑아서 붙인다 —
  // 자유 입력 필드로 두면 장난스럽거나 부적절한 이름을 등록할 수 있어서.
  const id = slugify(new URL(shopUrl).hostname);
  const { error: e1 } = await sb.from('brands').upsert(
    { id, name: id.replace(/-/g, ' ').toUpperCase(), name_en: id.replace(/-/g, ' ').toUpperCase(), type: 'brand', shop_url: shopUrl, platform: 'unknown', status: 'pending', added_by: currentUser.id },
    { onConflict: 'id', ignoreDuplicates: true }
  );
  if (e1) { out.className = 'warn'; out.textContent = e1.message; return; }
  await sb.rpc('claim_brand', { target_id: id });

  if (addToFolder) {
    const { error: e2 } = await sb.from('user_brands').insert({ user_id: currentUser.id, folder_id: currentFolderId, brand_id: id });
    if (e2 && !String(e2.message).includes('duplicate')) { out.className = 'warn'; out.textContent = e2.message; return; }
    myFolderIds.push(id);
  }

  out.className = 'ok';
  out.textContent = `등록 요청 접수! 자동 판별 후 다음 정기 수집(매일 새벽) 때 반영됩니다.${addToFolder ? ' (이미 있던 브랜드면 내 폴더에 바로 추가됨)' : ''}`;
  await loadAllBrands();
}

async function submitAdd() {
  const out = document.getElementById('addResult');
  if (!currentUser) { out.className = 'warn'; out.textContent = '로그인 먼저 해 주십시오.'; out.style.display = 'block'; return; }
  if (sharedView) { out.className = 'warn'; out.textContent = '공유된 폴더에는 추가할 수 없습니다. 내 폴더로 돌아가서 추가해 주십시오.'; out.style.display = 'block'; return; }
  const urlInput = document.getElementById('addUrl').value.trim();
  const addToFolder = document.getElementById('addToMyFolder').checked;
  // 인스타그램 아이디로 입력했는지: @로 시작, instagram.com 주소, 또는 점이 없는 영문 아이디(URL이면 .com 같은 도메인이 있음)
  const isInstagram = /^@/.test(urlInput) || /instagram\.com\//i.test(urlInput) || /^[a-z0-9_]{2,30}$/i.test(urlInput);
  if (!urlInput) {
    out.className = 'warn'; out.textContent = '쇼핑몰 URL을 입력해 주십시오.'; out.style.display = 'block';
    return;
  }

  out.style.display = 'block';
  out.className = '';
  out.textContent = isInstagram ? '인스타그램 계정의 공식 홈페이지를 찾는 중입니다… (최대 30초)' : '등록 중…';

  let data, error;
  try {
    ({ data, error } = await sb.functions.invoke('register-brand', {
      body: isInstagram ? { instagram: urlInput } : { url: urlInput },
    }));
  } catch (err) {
    error = err;
  }
  // register-brand가 아직 배포 전이거나 호출 자체(네트워크/인증 등)가 실패하면 예전 방식으로 폴백.
  // 함수 호출은 성공했는데 서버가 ok:false로 응답한 경우(예: URL 형식 오류)는 폴백하지 않고
  // 서버가 만든 정확한 이유를 그대로 보여준다 — 폴백의 뭉뚱그린 메시지로 덮어써버리면
  // 실제 원인을 알 수 없게 된다.
  if (error) {
    if (isInstagram) { out.className = 'warn'; out.textContent = '인스타그램 아이디로 등록하는 중 문제가 생겼습니다. 잠시 후 다시 시도하거나 쇼핑몰 주소(URL)로 등록해 주십시오.'; return; }
    return submitAddFallback(urlInput, addToFolder, out);
  }
  if (!data.ok) {
    out.className = 'warn';
    out.textContent = data.message || '등록에 실패했습니다. 다시 시도해 주십시오.';
    return;
  }

  if (addToFolder) {
    const { error: e2 } = await sb.from('user_brands').insert({ user_id: currentUser.id, folder_id: currentFolderId, brand_id: data.id });
    if (e2 && !String(e2.message).includes('duplicate')) { out.className = 'warn'; out.textContent = e2.message; return; }
    myFolderIds.push(data.id);
  }

  out.className = 'ok';
  const folderNote = addToFolder ? '' : ' (내 폴더에는 추가 안 함)';
  const viaNote = data.via ? `인스타그램 @${data.via.handle} → ${data.via.url.replace(/^https?:\/\//, '')} 로 찾았습니다. ` : '';
  if (data.alreadyExisted) {
    out.textContent = `${viaNote}이미 등록된 브랜드였습니다.${addToFolder ? ' 내 폴더에 바로 추가했습니다.' : ''}`;
  } else if (data.status === 'ready' && data.dispatched) {
    out.textContent = `${viaNote}등록 완료! 지금 수집 중입니다, 1~2분 후 검색에 나와요.${folderNote}`;
  } else if (data.status === 'pending' && data.dispatched) {
    out.className = ''; // 아직 쇼핑몰인지 모름 — "완료"라고 하지 않는다(#21, 이상한 주소도 이 메시지가 나왔음)
    out.textContent = `${viaNote}쇼핑몰인지 확인하고 있습니다. 상품을 찾으면 2~3분 뒤 검색에 나오고, 못 찾으면 나오지 않습니다.${folderNote}`;
  } else if (data.status === 'ready') {
    out.textContent = `${viaNote}등록 완료! 판별은 됐는데 자동 수집 트리거는 실패해서, 다음 정기 수집(매일 새벽) 때 반영됩니다.${folderNote}`;
  } else {
    out.textContent = `${viaNote}등록은 됐지만 자동 판별이 안 돼서 사람이 확인해야 합니다. 조금 걸릴 수 있습니다.${folderNote}`;
  }
  await loadAllBrands();
}

// ---------------- 검색 ----------------
function qs() {
  const p = new URLSearchParams();
  const q = document.getElementById('q').value.trim();
  const size = getSize();
  const brand = document.getElementById('brand').value;
  const sort = document.getElementById('sort').value;
  const priceMin = document.getElementById('priceMin').value;
  const priceMax = document.getElementById('priceMax').value;
  const inStock = document.getElementById('inStock').checked;
  if (q) p.set('q', q);
  if (colorSel.length) p.set('color', colorSel.join(','));
  if (size) p.set('size', size);
  if (brand) p.set('brand', brand);
  if (sort !== 'brand') p.set('sort', sort);
  if (priceMin) p.set('priceMin', priceMin);
  if (priceMax) p.set('priceMax', priceMax);
  if (inStock) p.set('inStock', '1');
  if (catSel.length) p.set('cat', catSel.join(','));
  if (sharedView) p.set('share', sharedView.share_id);
  if (currentPage > 1) p.set('p', currentPage);
  return p;
}

// '최신순'은 first_seen_at 기준 = 브랜드 홈페이지 등록 시각(결정 D-16: 정확한 일시 → 등록 달+번호 → 나중에 발견한 시각 → 모름이면 맨 아래).
// (updated_at은 수집 때마다 전 상품에 새로 찍혀서 마지막으로 적재된 브랜드가 늘 맨 위였음)
// DB에 컬럼이 아직 없으면(마이그레이션 전) 오류 메시지를 보고 예전 컬럼으로 한 번만 되돌린다.
let RECENT_COL = 'first_seen_at';
// countMode: 없으면 상품 목록, 'exact'면 정확한 개수만, 'planned'면 서버 어림 개수만(빠름)
function buildQuery(offset, count = PAGE_SIZE, countMode = null) {
  const raw = document.getElementById('q').value;
  const { categories: queryCategories, colors: colorsFromQuery, keywords, terms } = window.StyleFinderTaxonomy.parseQuery(raw);
  // 칩으로 고른 카테고리가 있으면 그걸 우선(검색창에 카테고리 단어를 직접 치면 go()에서 칩 선택이 풀림)
  const chipCategories = window.StyleFinderTaxonomy.expandSelection(catSel);
  const categories = chipCategories.length ? chipCategories : queryCategories;
  const colors = [...new Set([...colorSel, ...colorsFromQuery])];
  const size = getSize();
  const brand = document.getElementById('brand').value;
  const sort = document.getElementById('sort').value;
  const priceMin = document.getElementById('priceMin').value;
  const priceMax = document.getElementById('priceMax').value;
  const inStock = document.getElementById('inStock').checked;

  let query = sb
    .from('product_group')
    // offer!inner: 판매 링크(offer)가 하나도 없는 유령 상품은 아예 결과에서 제외 (클릭해도 갈 곳 없는 카드 방지)
    .select(
      countMode === 'exact' ? 'id,offer!inner(source_id)' : countMode === 'planned' ? 'id' : 'id,brand,title,title_norm,categories,colors,sizes,min_price,max_price,image,in_stock,offer_count,offer!inner(source_id,url,price,in_stock)',
      countMode ? { count: countMode, head: true } : undefined)
    .in('brand_id', myFolderIds)
    // 가격이 없거나 0원인 것, 사진이 없는 것은 제대로 된 상품이 아니다(룩북·시즌 소개 글, 매장 전용 '@' 상품, 빈 회색 칸) — 화면에 내지 않는다
    .gt('min_price', 0)
    .not('image', 'is', null)
    .neq('image', '')
    .not('image', 'like', '%echosting.cafe24.com/thumb/%'); // 카페24 기본 "사진 없음" 그림

  // 가격 없는 상품이 낮은순/높은순에서 맨 위로 튀지 않게 null은 항상 뒤로.
  if (countMode) { /* 개수만 셀 때는 순서·범위가 필요 없다 */ }
  else if (sort === 'recent') query = query.order(RECENT_COL, { ascending: false }).order('id', { ascending: false }); // 홈페이지 등록 시각이 같으면 나중에 들어온 상품이 위(#20)
  else if (sort === 'price_asc') query = query.order('min_price', { ascending: true, nullsFirst: false });
  else if (sort === 'price_desc') query = query.order('max_price', { ascending: false, nullsFirst: false });
  else query = query.order('brand').order('title');
  if (!countMode) query = query.order('id').range(offset, offset + count - 1); // 페이지네이션 안정성용 동률 구분 키

  // 칩으로 고른 카테고리는 그대로 걸러내고, 검색창에 친 카테고리 단어는 아래 terms에서 '카테고리 OR 상품명(한/영 표기)'로 처리한다
  if (chipCategories.length) query = query.overlaps('categories', chipCategories);
  if (colors.length) query = query.overlaps('colors', colors);
  if (size) query = query.overlaps('sizes', sizeVariants(size));
  if (brand) query = query.eq('brand', brand);
  if (priceMin) query = query.gte('max_price', Number(priceMin));
  if (priceMax) query = query.lte('min_price', Number(priceMax));
  if (inStock) query = query.eq('in_stock', true);
  if (curated) query = query.in('id', curated.ids);
  // 검색어마다: 카테고리가 인식되면 그 카테고리이거나, 상품명에 한/영 표기 중 하나라도 들어있는 상품을 보여준다.
  // (분류가 틀리거나 비어 있어도 상품명에 있으면 나오고, 한국어/영어 어느 쪽으로 쳐도 둘 다 나온다)
  const q = (v) => '"%' + String(v).replace(/(["\\])/g, '\\$1') + '%"';
  const searchTerms = chipCategories.length ? terms.filter((t) => !t.cats.length) : terms; // 칩이 있으면 검색어의 카테고리 단어는 무시(예전 동작)
  for (const t of searchTerms) {
    const parts = [];
    if (t.cats.length) parts.push('categories.ov.{' + t.cats.join(',') + '}');
    for (const v of t.variants) parts.push('title.ilike.' + q(v), 'title_norm.ilike.' + q(v));
    if (!t.cats.length) {
      // "mudule"로 쳐도 발음기호 붙은 "müdule"이 나오게 — DB의 ilike는 발음기호를 못 무시하므로
      // 내 폴더 브랜드 목록에서 발음기호 무시하고 먼저 매칭한 다음 정확한 이름으로 in 필터 추가.
      for (const v of t.variants) parts.push('brand.ilike.' + q(v));
      const foldedKw = foldAccents(t.text);
      const accentMatches = allBrands.filter((b) => foldAccents(b.name).includes(foldedKw)).map((b) => b.name);
      if (accentMatches.length) parts.push('brand.in.(' + accentMatches.map((n) => '"' + n.replace(/"/g, '\\"') + '"').join(',') + ')');
      // 한글로 친 브랜드 이름(예: 사파리스팟)을 영어 이름(SAFARISPOT)과 소리로 잇는다(#19)
      const soundMatches = window.StyleFinderTaxonomy.brandsBySound(t.text, allBrands.map((x) => x.name)).filter((n) => !accentMatches.includes(n));
      if (soundMatches.length) parts.push('brand.in.(' + soundMatches.map((n) => '"' + n.replace(/"/g, '\\"') + '"').join(',') + ')');
    }
    query = query.or(parts.join(','));
  }
  return { query, categories, colors, keywords };
}

// 어떤 이미지는 로딩이 성공도 실패도 아닌 채로 계속 멈춰있는 경우가 있어서(브라우저/네트워크 이슈),
// 일정 시간 안에 안 끝나면 그냥 빈 박스로 넘어가게 강제 타임아웃을 건다. 모바일에서 느린
// 경우가 많아서(실측 제보) 8초는 너무 짧아 15초로 늘림.
const IMAGE_TIMEOUT_MS = 15000;
function armOneImage(img) {
  img.dataset.armed = '1'; // 실제로 카운트다운이 시작된 이미지만 표시 (rearmUnfinishedImages 판단용)
  const t = setTimeout(() => {
    if (img.complete) return;
    // 15초 안에 안 끝나면 바로 지우던 걸, 한 번은 재시도하도록 바꿈 — 뒤로가기를 반복할
    // 때마다 "그 순간 하필 느렸던" 이미지가 하나씩 영구히 사라져서, 계속 둘러볼수록
    // 흰 박스가 점점 늘어나는 문제였음(실측 제보). src는 그대로 두고 속성만 지웠다
    // 붙여서 재시도 — URL 자체를 바꾸면 외부 쇼핑몰 CDN이 쿼리스트링에 민감할 수 있어서 피함.
    if (!img.dataset.retried) {
      img.dataset.retried = '1';
      const src = img.src;
      img.removeAttribute('src');
      img.src = src;
      armOneImage(img);
      return;
    }
    img.remove();
  }, IMAGE_TIMEOUT_MS);
  img.__timeoutId = t;
  const clear = () => { clearTimeout(t); img.__timeoutId = null; };
  img.addEventListener('load', clear, { once: true });
  img.addEventListener('error', clear, { once: true });
}
// loading="lazy" 때문에 화면 밖 이미지는 실제로는 로딩을 시작도 안 했는데, 타이머를
// 렌더링 즉시 걸어버리면 스크롤해서 그 이미지에 도달하기 전에 "멈췄다"고 오판해서
// 지워버릴 수 있다. IntersectionObserver로 실제 뷰포트 근처에 들어온(=브라우저가 lazy
// 로딩을 시작할 즈음) 이미지만 그때부터 타이머를 걸도록 분리.
const imageViewportObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      imageViewportObserver.unobserve(entry.target);
      if (!entry.target.complete) armOneImage(entry.target);
    }
  },
  { rootMargin: '200px' },
);
function armImageTimeouts(container) {
  // 페이지를 넘기면 이전 그리드의 이미지들은 DOM에서 사라지는데, 아직 뷰포트에 도달 못 해서
  // observe 중이던 것들이 unobserve 없이 계속 쌓이면 페이지를 넘길수록 감시 대상이 늘어나며
  // 점점 느려질 수 있어서, 매번 그리드를 새로 채우기 전에 관찰을 전부 리셋한다.
  imageViewportObserver.disconnect();
  for (const img of container.querySelectorAll('img:not([data-watched])')) {
    img.dataset.watched = '1';
    if (img.complete) continue;
    imageViewportObserver.observe(img);
  }
}
// 뒤로가기(bfcache)로 나갔다 오면 걸어둔 타이머가 "실제 경과 시간" 기준으로 판정되는데,
// 얼려있는 동안 8초(지금은 15초)가 지나버리면 멀쩡히 로딩 중이던 이미지까지 지워졌음
// (실측: 뒤로가기 후 사진 빠짐/느림). 나가기 직전에 아직 안 끝난 타이머는 미리 꺼두고,
// 돌아왔을 때 그 이미지들만 새로 다시 타이머를 건다 — src는 안 건드려서 이미 진행 중이던
// 네트워크 요청을 안 끊는다(예전엔 src를 강제로 리셋해서 오히려 로딩을 처음부터 다시
// 시작시켜버렸는데, 그게 느려지거나 계속 안 끝나는 원인이었을 수 있음).
addEventListener('pagehide', () => {
  for (const img of document.querySelectorAll('#grid img')) {
    if (img.__timeoutId) { clearTimeout(img.__timeoutId); img.__timeoutId = null; }
  }
});
function rearmUnfinishedImages() {
  // dataset.armed가 없는 이미지는 아직 뷰포트에 도달 못 해서 observe만 되고 있는
  // 상태라 실제로 로딩을 시작도 안 했을 수 있다 — 그런 건 건드리지 않고 그대로
  // IntersectionObserver에 맡겨서, 스크롤해서 도달할 때 자연스럽게 타이머가 걸리게 둔다.
  for (const img of document.querySelectorAll('#grid img')) {
    if (!img.complete && img.dataset.armed && !img.__timeoutId) armOneImage(img);
  }
}

// 모바일/PWA에서는 target="_blank"가 새 탭이 아니라 새 웹뷰를 새로 띄우는 식으로 동작해서
// 열리는 데 오래 걸리고, 뒤로가기도 애매해짐(실측: 상품 클릭 후 뒤로가기하면 스크롤/더보기
// 상태가 날아감). 데스크톱은 새 탭이 편하니 그대로 두고, 모바일/설치된 PWA에서만 같은
// 화면에서 바로 이동하게 해서 빠르고 뒤로가기도 평범하게 동작하도록 함.
const OPEN_IN_PLACE = matchMedia('(display-mode: standalone)').matches || matchMedia('(max-width: 820px)').matches;

// 상품 사진 원본은 장당 500KB~2MB(한 페이지에 수십 MB)라 모바일에서 20초씩 걸렸음 → 이미지 CDN(Photon,
// WordPress.com)으로 폭 480 리사이즈본을 받는다(장당 평균 ~26KB). 같은 이미지는 항상 같은 호스트(i0~i2)로
// 가서 브라우저 캐시가 맞고, 호스트를 나눠 동시 다운로드도 늘림. CDN이 못 가져오는 이미지는 onerror에서 원본으로 폴백.
const THUMB_W = 480;
function thumbUrl(u) {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return u;
    let h = 0;
    for (let i = 0; i < u.length; i++) h = (h * 31 + u.charCodeAt(i)) >>> 0;
    return `https://i${h % 3}.wp.com/${x.host}${x.pathname}${x.search}${x.search ? '&' : '?'}w=${THUMB_W}&quality=75&strip=all`;
  } catch { return u; }
}
function imgFallback(img) {
  if (!img.dataset.fb && img.dataset.orig) { img.dataset.fb = '1'; img.src = img.dataset.orig; }
  else img.remove();
}

// 카드를 누르면 해당 쇼핑몰로 바로 이동하니, 렌더한 카드들의 쇼핑몰 주소는 DNS/TLS 연결을 미리 해둔다
// (처음 몇 장은 preconnect, 나머지는 dns-prefetch). 쇼핑몰 페이지 자체 속도는 우리가 못 바꾸지만 연결 지연은 줄일 수 있음.
function hintShopOrigins(data) {
  const seen = new Set();
  data.forEach((g, i) => {
    const u = g.offer && g.offer[0] && g.offer[0].url;
    if (!u) return;
    let origin;
    try { origin = new URL(u).origin; } catch { return; }
    if (origin === location.origin || seen.has(origin)) return;
    seen.add(origin);
    if (seen.size > 24) return;
    const id = 'hint-' + origin;
    if (document.getElementById(id)) return;
    const l = document.createElement('link');
    l.id = id;
    l.rel = 'dns-prefetch'; // preconnect는 여러 몰에 소켓을 미리 열어두게 돼 오래 쓸수록 부담이 됨
    l.href = origin;
    document.head.appendChild(l);
  });
}

const CART_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/></svg>'; // #15 위시리스트(하트)
function cardsHtml(data) {
  if (window.cartRemember) window.cartRemember(data); // #15 담을 때 이름·사진·가격을 같이 저장하려고
  return data
    .map((g, idx) => {
      const price = g.min_price === g.max_price ? won(g.min_price) : won(g.min_price) + ' ~ ' + won(g.max_price);
      const url = (g.offer && g.offer[0] && g.offer[0].url) || '#';
      const tags = (g.categories || [])
        .map((c) => {
          return `<span class="tag">${window.StyleFinderTaxonomy.labelOf(c)}</span>`;
        })
        .join('');
      const linkAttrs = OPEN_IN_PLACE ? '' : 'target="_blank" rel="noopener"';
      // #15 위시리스트 버튼은 링크(a) 안에 넣지 않고 옆에 둔다(누르는 것 안에 누르는 것을 겹치지 않게)
      return `<div class="cw"><a class="card" href="${url}" ${linkAttrs}>
        <div class="imgwrap ${g.in_stock ? '' : 'sold'}">
          ${/^https?:/i.test(g.image || '') ? `<img src="${thumbUrl(g.image)}" data-orig="${g.image}" alt="" loading="${idx < 6 ? 'eager' : 'lazy'}"${idx < 4 ? ' fetchpriority="high"' : ''} decoding="async" onerror="imgFallback(this)" onload="if(this.naturalWidth<200)this.remove()">` : ''}
          ${g.in_stock ? '' : '<span class="badge">품절</span>'}
        </div>
        <div class="body">
          <span class="brand">${g.brand}</span>
          <span class="title">${g.title}</span>
          <span class="price">${price}</span>
          ${tags ? `<div class="tags">${tags}</div>` : ''}
          ${g.offer_count > 1 ? `<span class="multi">${g.offer_count}개 색상/판매처</span>` : ''}
        </div></a><button type="button" class="cart-btn" data-gid="${g.id}" aria-pressed="false" aria-label="위시리스트에 담기">${CART_ICON}</button></div>`;
    })
    .join('');
}

// 예전엔 "더보기"로 계속 쌓아서 보여줬는데, 모바일에서 상품 클릭 후 뒤로가기하면 스크롤이
// 맨 위로 리셋되는 iOS 버그(뒤에서 설명) 때문에 쌓아둔 게 많을수록 "맨 처음까지 되돌아간
// 것처럼" 크게 티가 났음. 페이지 단위로 나누면 리셋돼도 "그 페이지 맨 위"까지만 밀리니까
// 훨씬 덜 거슬리고, 몇 페이지째인지 URL에도 남아서(qs()의 p) 새로고침해도 그 페이지 그대로 뜬다.
function updatePager() {
  const wrap = document.getElementById('moreWrap');
  const totalPages = Math.max(1, Math.ceil(lastTotal / PAGE_SIZE));
  if (totalPages <= 1 || totalState === 'wait') { wrap.style.display = 'none'; return; } // 개수를 세는 동안은 숨겼다가 다 세면 보인다
  wrap.style.display = 'flex';
  wrap.style.alignItems = 'center';
  wrap.style.justifyContent = 'center';
  document.getElementById('prevPageBtn').disabled = currentPage <= 1;
  document.getElementById('nextPageBtn').disabled = currentPage >= totalPages;
  // 번호 5개를 보여 주고 지금 페이지가 가운데 오게(앞뒤 끝에서는 1~5, 마지막 5개)
  const from = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  const nums = [];
  for (let n = from; n <= Math.min(totalPages, from + 4); n++) nums.push(n);
  document.getElementById('pageNums').innerHTML = nums.map((n) => '<button type="button"' + (n === currentPage ? ' class="on" aria-current="page"' : '') + ' onclick="goToPage(' + n + ')" aria-label="' + n + '페이지">' + n + '</button>').join('');
  // 페이지 수(1/6페이지)와 상품 범위(61-120/319개) 둘 다 단위를 붙여서 명확하게 표시.
  const start = (currentPage - 1) * PAGE_SIZE + 1;
  const end = Math.min(currentPage * PAGE_SIZE, lastTotal);
  document.getElementById('pageLabel').innerHTML = `${totalPages.toLocaleString('ko-KR')}페이지 중 <b>${currentPage}</b> &nbsp;·&nbsp; ${start.toLocaleString('ko-KR')}–${end.toLocaleString('ko-KR')} / ${countLabel()}개`;
}

// ---------------- 홈 화면 즉시 표시 ----------------
// 앱을 열 때마다 서버에서 상품을 새로 받아 그리면 인트로가 끝난 뒤에도 로딩을 또 기다리게 된다. 그래서
//  1) 직전에 본 첫 화면(상품 목록)을 localStorage에 저장해뒀다가 앱이 뜨자마자 먼저 그리고(사진은 브라우저 캐시에서 바로 나옴),
//  2) 뒤에서 최신 데이터를 받아 달라진 게 있을 때만 화면을 갈아끼운다(같으면 아무것도 안 건드려서 깜빡임/스크롤 튐 없음).
// 인트로는 첫 화면 사진이 준비되면(최소 시간이 지난 뒤) 걷힌다.
const HOME_CACHE_KEY = 'sf_home_cache';
const HOME_CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
let renderedSig = '';
const sigOf = (data) => data.map((g) => [g.id, g.min_price, g.max_price, g.in_stock ? 1 : 0, g.image || '', g.title].join('|')).join('~');
function storedUserId() {
  try {
    const ref = new URL(window.SUPABASE_URL).hostname.split('.')[0];
    const raw = hybridStorage.getItem('sb-' + ref + '-auth-token');
    return raw ? (JSON.parse(raw)?.user?.id || null) : null;
  } catch { return null; }
}
function readHomeCache() {
  try {
    const c = JSON.parse(localStorage.getItem(HOME_CACHE_KEY) || 'null');
    if (!c || !Array.isArray(c.data) || Date.now() - (c.at || 0) > HOME_CACHE_MAX_AGE_MS) return null;
    return c;
  } catch { return null; }
}
function saveHomeCache(search, data, count, metaText) {
  if (!currentUser || sharedView || !data.length) return;
  try { localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ uid: currentUser.id, search, data, count, meta: metaText, at: Date.now() })); } catch {}
}
let homeReadyResolve;
const homeReady = new Promise((r) => { homeReadyResolve = r; });
function markHomeReady() { homeReadyResolve(); if (window.hideIntro) window.hideIntro(); }
// 화면에 보이는 상품 사진이 모두 로드될 때까지(최대 cap ms) 기다림
function whenFirstScreenImagesReady(cap = 4500) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const check = () => {
      const imgs = [...document.querySelectorAll('#grid img')].filter((i) => { const r = i.getBoundingClientRect(); return r.top < innerHeight * 1.05 && r.bottom > 0; });
      // #20 대시보드가 나올 사용자면 대시보드 첫 사진(보이는 카드)도 뜰 때까지 기다린다 — 인트로가 걷혔을 때 검은 빈 카드가 보이지 않게
      const wantHero = !sharedView && !new URLSearchParams(location.search).get('share') && (currentUser || storedUserId()) && (myFolderIds.length || document.querySelector('#grid .card')); // 캐시로 먼저 그릴 땐 아직 로그인 정보가 없어 저장된 사용자로 판단
      const hero = document.getElementById('hero');
      const heroOk = !wantHero || (hero && !hero.hidden && [...hero.querySelectorAll('.hero-pics img.on')].filter((i) => i.getBoundingClientRect().left < innerWidth).every((i) => i.complete && i.naturalWidth > 0) && hero.querySelector('.hero-pics img.on'));
      if ((imgs.every((i) => i.complete) && heroOk) || performance.now() - t0 > cap) return resolve();
      setTimeout(check, 80);
    };
    check();
  });
}

// 새 목록의 첫 줄 사진을 미리 받아두고(최대 cap ms) 교체해서, 카드가 회색 빈 박스로 나타났다 채워지는 걸 줄인다.
function preloadFirstImages(rows, n = 4, cap = 800) {
  return new Promise((resolve) => {
    const urls = rows.slice(0, n).map((g) => (/^https?:/i.test(g.image || '') ? thumbUrl(g.image) : null)).filter(Boolean);
    if (!urls.length) return resolve();
    let left = urls.length;
    const done = () => { if (--left <= 0) resolve(); };
    setTimeout(resolve, cap);
    for (const u of urls) { const im = new Image(); im.onload = im.onerror = done; im.src = u; }
  });
}

// ---------------- 스크롤 등장 효과 ----------------
// 처음 화면에 보이는 카드는 그대로 두고, 그 아래 카드는 화면 아래쪽으로 들어올 때 투명 → 선명으로 나타난다.
// 사용자가 직접 스크롤/터치하기 시작한 뒤에만 숨김이 켜져서(reveal-on), 뒤로가기 복원이나 첫 로딩에는 영향이 없다.
const revealIO = ('IntersectionObserver' in window)
  ? new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); revealIO.unobserve(e.target); } }, { rootMargin: '0px 0px -6% 0px' })
  : null;
function armReveal(grid) {
  if (!revealIO) return;
  const vh = innerHeight;
  for (const c of grid.querySelectorAll('a.card')) {
    if (c.getBoundingClientRect().top < vh * 0.94) continue; // 이미 보이는 카드는 효과 없이
    c.classList.add('pre');
    revealIO.observe(c);
  }
}
for (const ev of ['wheel', 'touchmove', 'keydown']) addEventListener(ev, () => document.documentElement.classList.add('reveal-on'), { passive: true, once: true });

function countLabel() { return (totalState === 'approx' ? '약 ' : '') + Number(lastTotal || 0).toLocaleString('ko-KR'); }
// 지금 조건의 전체 개수를 뒤에서 센다. 정확히 세다 시간 초과면 서버 어림수로. 그 사이 다른 검색이 시작됐으면 버린다.
async function countInBackground(key, seq, onDone) {
  let r = await buildQuery(0, 0, 'exact').query;
  let state = 'exact';
  if (r.error || r.count == null) { r = await buildQuery(0, 0, 'planned').query; state = 'approx'; }
  if (r.error || r.count == null) return;
  const prev = countCache.get(key);
  countCache.set(key, { n: r.count, state });
  if (seq !== renderSeq) return;
  if (prev && prev.n === r.count && prev.state === state && totalState !== 'wait') return; // 이미 같은 수를 보여 주는 중
  lastTotal = r.count; totalState = state;
  onDone();
}

async function renderCurrentPage() {
  const grid = document.getElementById('grid');
  const meta = document.getElementById('meta');
  const p = qs();
  history.replaceState(0, '', p.toString() ? '?' + p.toString() : location.pathname);

  if (!currentUser && !sharedView) {
    meta.textContent = '';
    grid.innerHTML = '<div class="empty">로그인하면 내 폴더에 등록한 브랜드에서 검색할 수 있습니다.<br>위에서 이메일로 로그인해 보십시오.</div>';
    document.getElementById('moreWrap').style.display = 'none';
    renderedSig = '';
    return;
  }
  if (myFolderIds.length === 0) {
    meta.textContent = '';
    grid.innerHTML = sharedView
      ? '<div class="empty">이 폴더는 비어있습니다.</div>'
      : '<div class="empty">내 폴더가 비어있습니다.<br>"내 폴더"에서 브랜드를 추가하거나 "+ 브랜드 등록"으로 새 브랜드를 등록해 보십시오.</div>';
    document.getElementById('moreWrap').style.display = 'none';
    renderedSig = '';
    return;
  }

  const offset = (currentPage - 1) * PAGE_SIZE;
  const { query, categories, colors, keywords } = buildQuery(offset, PAGE_SIZE);
  const mySeq = ++renderSeq;
  // 부팅 중(캐시로 먼저 그린 화면을 서버 결과로 확인하는 단계)에는 흐리게 하지 않는다 — 처음 열 때 회색으로 깜빡이던 원인
  if (bootComplete) grid.classList.add('loading');
  let res = await query;
  if (res.error && RECENT_COL === 'first_seen_at' && /first_seen_at/.test(res.error.message || '')) {
    RECENT_COL = 'updated_at';
    res = await buildQuery(offset, PAGE_SIZE).query;
  }
  // 서버가 한동안 쉬다 깨면 첫 조회가 시간 초과로 실패한다(2026-12-08 실측 3.4초 → 실패). 그대로 두면 "오류"에서 멈추므로
  // 두 번까지 다시 묻는다 — 두 번째부터는 서버가 데워져 0.1~0.3초면 온다.
  for (let i = 0; i < 2 && res.error && mySeq === renderSeq && /timeout|canceling statement|fetch|network|503|504/i.test(res.error.message || ''); i++) {
    res = await buildQuery(offset, PAGE_SIZE).query;
  }
  const { data, error } = res;
  if (!error && curated && data) data.sort((a, b) => curated.ids.indexOf(a.id) - curated.ids.indexOf(b.id)); // 골라 준 순서대로
  if (mySeq !== renderSeq) return; // 그 사이 더 새로운 검색이 시작됐으면 이 결과는 버림(loading 표시는 최신 요청이 끝낼 때 해제)
  if (!error && data.length && grid.querySelector('.card') && sigOf(data) !== renderedSig) {
    await preloadFirstImages(data);
    if (mySeq !== renderSeq) return;
  }
  grid.classList.remove('loading');
  if (error && !bootComplete && renderedSig && grid.querySelector('.card')) return; // 저장해 둔 첫 화면을 이미 그렸으면 그대로 둔다
  if (error) { meta.textContent = ''; grid.innerHTML = '<div class="empty">상품을 불러오지 못했습니다(서버 응답 지연).<br><button type="button" class="linklike" onclick="renderCurrentPage()">다시 불러오기</button></div>'; document.getElementById('moreWrap').style.display = 'none'; renderedSig = ''; return; }

  // 개수: 첫 페이지가 다 안 찼으면 그게 전부, 아니면 전에 센 값 → 없으면 "세는 중"으로 두고 뒤에서 센다
  const countKey = (() => { const k = new URLSearchParams(p); k.delete('p'); return k.toString() + '|' + myFolderIds.join(','); })();
  const known = countCache.get(countKey);
  if (offset === 0 && data.length < PAGE_SIZE) { lastTotal = data.length; totalState = 'exact'; countCache.set(countKey, { n: lastTotal, state: 'exact' }); }
  else if (known) { lastTotal = known.n; totalState = known.state; }
  else { lastTotal = offset + data.length; totalState = 'wait'; }
  const showCount = () => {
    meta.innerHTML = metaHtml(categories, colors, keywords);
    const subCount = document.getElementById('subCount');
    if (subCount) subCount.textContent = totalState === 'wait' ? '' : countLabel() + '개'; // 세부 카테고리 줄이 개수 줄을 덮으므로 거기에도 표시
    setTabCount();
  };
  showCount();
  if (!(offset === 0 && data.length < PAGE_SIZE)) countInBackground(countKey, mySeq, () => {
    showCount();
    if (data.length) { updatePager(); saveHomeCache(p.toString(), data, lastTotal, meta.innerHTML); }
  });

  if (!data.length) { grid.innerHTML = '<div class="empty">조건에 맞는 상품이 없습니다.<br>필터를 줄이거나 다른 검색어로 찾아 보십시오.</div>'; document.getElementById('moreWrap').style.display = 'none'; renderedSig = ''; return; }
  const sig = sigOf(data);
  if (sig !== renderedSig) { // 캐시로 먼저 그린 화면과 내용이 같으면 DOM을 그대로 둔다(사진 재요청·깜빡임·스크롤 튐 방지)
    grid.innerHTML = cardsHtml(data);
    hintShopOrigins(data);
    armImageTimeouts(grid);
    armReveal(grid);
    renderedSig = sig;
  }
  updatePager();
  if (totalState !== 'wait') saveHomeCache(p.toString(), data, lastTotal, meta.innerHTML); // 세는 중이면 다 센 뒤에 저장
  saveScrollState(); // 렌더 직후에도 저장 — 스크롤 이벤트가 한 번도 안 걸린 채로 바로 상품을 눌러도 최신 상태가 남게
}

// 뒤로가기로 화면(AI·마이)을 닫은 뒤 주소를 지금 검색 조건에 맞춘다(shell.js)
window.syncUrl = () => { const p = qs(); history.replaceState(0, '', p.toString() ? '?' + p.toString() : location.pathname); };

// 검색창에 카테고리 단어(예: "후드티", "바지")를 직접 치면 칩 선택은 풀고 검색창 쪽을 따른다.
function syncCatWithQuery() {
  if (catSel.length && window.StyleFinderTaxonomy.parseQuery(document.getElementById('q').value).categories.length) catSel = [];
}

async function go() {
  syncCatWithQuery();
  renderChips();
  currentPage = 1;
  await renderCurrentPage();
}

async function goToPage(page) {
  const totalPages = Math.max(1, Math.ceil(lastTotal / PAGE_SIZE));
  if (page < 1 || page > totalPages || page === currentPage) return;
  currentPage = page;
  await renderCurrentPage();
  window.scrollTo(0, 0); // 새 페이지로 넘어간 거니 평범한 페이지네이션처럼 맨 위에서 시작
}

// ---------------- 스크롤/더보기 상태 복원 ----------------
// 모바일(특히 홈화면 추가한 PWA)에서는 상품 카드의 target="_blank"가 새 탭으로 안 열리고
// 같은 화면에서 이동해버리는 경우가 많아서, 뒤로가기하면 완전히 새로고침되며 스크롤 위치와
// "더보기"로 불러온 목록이 전부 날아가는 문제가 있었음. 떠나기 직전에 지금 상태(검색 조건,
// 로드된 개수, 스크롤 위치)를 남겨뒀다가, 돌아왔을 때 같은 검색이면 복원한다.
// sessionStorage 대신 localStorage를 쓰는 이유: iOS PWA(홈 화면에 추가)에서는 외부 사이트로
// 나갔다 돌아올 때 sessionStorage가 안 살아있는 경우가 있었음(실측: 로그인 유지는 localStorage라
// 항상 잘 되는데 sessionStorage 기반 스크롤 복원만 계속 실패). 너무 오래된 상태까지 복원되는 걸
// 막기 위해 타임스탬프를 같이 저장하고 30분 넘으면 무시한다.
const SCROLL_STATE_KEY = 'sf_scroll_state';
const SCROLL_STATE_MAX_AGE_MS = 60 * 60 * 1000;
// 앱을 새로 열 때(주소에 조건이 없는 일반 진입)는 아주 최근에 보던 화면만 이어서 보여준다.
// 껐다가 한참 뒤에 다시 들어왔는데 예전에 보던 필터/페이지가 그대로 남아있던 문제 방지.
const RELAUNCH_MAX_AGE_MS = 10 * 60 * 1000;
function navType() { try { return performance.getEntriesByType('navigation')[0]?.type || 'navigate'; } catch { return 'navigate'; } }

// 페이지 단위로 바뀌면서 "몇 개를 불러왔었는지"는 이제 URL의 p로 충분히 복원되니, 여기선
// 그 페이지 안에서 스크롤로 어디까지 내려가 있었는지만 기억하면 된다(상품을 눌러서 나갔다가
// 뒤로가기했을 때 정확히 그 지점으로). 페이지를 실제로 넘기는 것(goToPage)과는 다른 얘기라
// 그때는 평범하게 맨 위에서 시작한다.
let restoreTarget = null; // 스크롤 복원이 진행 중이면 그 목표 위치
function saveScrollState() {
  if (!document.querySelector('#grid .card')) return;
  if (restoreTarget !== null && Math.abs(window.scrollY - restoreTarget) > 30) return; // 복원 도중의 임시 위치는 저장하지 않음
  try {
    localStorage.setItem(SCROLL_STATE_KEY, JSON.stringify({
      params: qs().toString(),
      scrollY: window.scrollY,
      savedAt: Date.now(),
    }));
  } catch {}
}
addEventListener('pagehide', saveScrollState);
// 상품 카드를 누르는 순간의 위치를 바로 저장(이동 직전 스크롤 이벤트가 디바운스에 걸려 못 저장되는 경우 방지)
document.getElementById('grid').addEventListener('click', (e) => { if (e.target.closest('a.card')) { restoreTarget = null; saveScrollState(); } }, true);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveScrollState(); });
// "떠나는 순간" 이벤트만 믿으면 모바일 브라우저마다 타이밍이 달라서 못 미더우므로,
// 스크롤하는 동안에도 계속 저장해서 언제 떠나든 최신 상태가 이미 저장돼 있게 한다.
let scrollSaveTimer = null;
addEventListener('scroll', () => {
  clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(saveScrollState, 200);
}, { passive: true });

// 지금 조건(qs())과 저장해둔 조건이 같을 때만, 저장해둔 스크롤 위치로 옮긴다.
function readSavedState(maxAge = SCROLL_STATE_MAX_AGE_MS) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(SCROLL_STATE_KEY) || 'null'); } catch { saved = null; }
  if (!saved || typeof saved.params !== 'string') return null;
  if (Date.now() - (saved.savedAt || 0) > maxAge) return null;
  return saved;
}

// savedOverride: 부팅할 때는 첫 렌더가 saveScrollState()로 저장값을 (스크롤 0으로) 덮어쓰기 때문에,
// 렌더 전에 읽어둔 값을 넘겨받아 쓴다.
function restoreScrollIfMatching(savedOverride) {
  const saved = savedOverride || readSavedState();
  if (!saved || saved.params !== qs().toString()) return;
  if (Date.now() - (saved.savedAt || 0) > SCROLL_STATE_MAX_AGE_MS) return;
  const target = saved.scrollY;
  // pageshow 외에 visibilitychange/focus에도 걸어놨는데, 정상적으로 쓰다가 우연히 이 이벤트들이
  // 발생한 경우까지 건드리면 안 되니 "지금 이미 맨 위 근처인데 원래는 내려가 있었어야 하는"
  // 경우(=리셋된 상황)에만 작동한다.
  // 부팅 때(savedOverride 있음)는 브라우저가 이미 엉뚱한 위치(예: 문서가 아직 짧을 때의 중간 지점)로 옮겨놨을 수 있어서
  // "맨 위일 때만" 조건을 빼고 저장해둔 위치로 맞춘다. 그 외(포커스 등 우연한 이벤트)는 예전처럼 리셋됐을 때만.
  const forced = !!savedOverride;
  if (!target || target < 30) return;
  if (!forced && window.scrollY > 30) return;
  // 실측 확인됨: 상품 클릭 후 뒤로가기하면 iOS가 페이지를 다시 실행하지 않고 그대로
  // 얼렸다가 복원하는데(bfcache), 이때 스크롤 위치를 0으로 리셋해버리는 iOS/WebKit
  // 버그가 있음. 정해진 시점에만 되돌리는 걸로는 iOS가 그보다 늦게 다시 0으로 되돌리는
  // 경우를 못 이겨서 몇 초 동안 "0으로 튀면 즉시 다시 원위치"하는 감시를 걸어두는데,
  // 그 몇 초 사이에 사용자가 직접 스크롤하려고 하면(=화면을 터치) 그것까지 도로
  // 끌어올려버렸었음(실측). 사용자가 터치하는 순간 감시를 바로 멈춘다.
  let stop = false;
  restoreTarget = target;
  const onTouch = () => { stop = true; restoreTarget = null; };
  addEventListener('touchstart', onTouch, { passive: true, once: true });
  let attempts = 0;
  const maxAttempts = 40; // 최대 4초(100ms 간격)
  const enforce = () => {
    attempts++;
    if (!stop && (forced ? Math.abs(window.scrollY - target) > 30 : Math.round(window.scrollY) < 30)) window.scrollTo(0, target);
    if (attempts < maxAttempts && !stop) setTimeout(enforce, 100);
    else { removeEventListener('touchstart', onTouch); restoreTarget = null; }
  };
  enforce();
}
// persisted pageshow만 믿으면 이 기기에서 실제로 그 값이 기대와 다르게 나올 수도 있어서,
// 화면이 다시 보이거나 포커스를 받는 다른 계기에도 같은 감시를 걸어 놓친 경우를 커버한다.
addEventListener('pageshow', (e) => { if (e.persisted) rearmUnfinishedImages(); restoreScrollIfMatching(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') restoreScrollIfMatching(); });
addEventListener('focus', () => restoreScrollIfMatching());

// 상위 카테고리(TOP/OUTER/BOTTOM...)와 하위 카테고리를 여러 개 동시에 고를 수 있다.
//  - 상위 칩을 누르면 그 그룹 전체가 선택되고 아래에 하위 칩 줄이 펼쳐진다. 선택된 그룹마다 줄이 하나씩.
//  - 하위 칩은 눌러서 켜고 끄는 토글(후드 + 반팔티 처럼 여러 개). 하나도 안 남으면 다시 그룹 전체로 돌아간다.
//  - 이미 선택된 상위 칩을 다시 누르면 그 그룹(과 그 하위 선택)이 해제된다.
const groupById = (id) => window.StyleFinderTaxonomy.GROUPS.find((g) => g.id === id);
// 대분류(TOP/OUTER/BOTTOM…)는 한 번에 하나만 선택된다. 같은 대분류 안의 세부 카테고리만 여러 개 고를 수 있다.
function subInfo(id) {
  for (const g of window.StyleFinderTaxonomy.GROUPS) {
    const sub = (g.subs || []).find((x) => x.id === id || x.children.includes(id)); // 옛 주소의 세부(leaf) id도 인식
    if (sub) return { g, sub };
  }
  return null;
}
function selectedGroup() {
  const T = window.StyleFinderTaxonomy;
  for (const id of catSel) {
    const g = groupById(id) || (subInfo(id) || {}).g;
    if (g) return g;
  }
  return null;
}
function selectedGroups() { const g = selectedGroup(); return g ? [g] : []; }
// 주소/저장값에서 읽은 카테고리를 규칙에 맞게 정리: 첫 대분류 하나만, 세부는 그 안의 것만, 옛 세부(leaf)는 새 세부로 변환
function normalizeCatSel(ids) {
  let gid = null; const subs = []; let whole = false;
  for (const id of ids) {
    const g = groupById(id);
    const info = g ? null : subInfo(id);
    const cur = g || (info && info.g);
    if (!cur) continue;
    if (!gid) gid = cur.id;
    if (cur.id !== gid) continue;
    if (g) whole = true; else if (!subs.includes(info.sub.id)) subs.push(info.sub.id);
  }
  if (!gid) return [];
  return whole || !subs.length ? [gid] : subs;
}

function renderChips() {
  const T = window.StyleFinderTaxonomy;
  const on = selectedGroups();
  document.getElementById('chips').innerHTML =
    `<span class="chip ${catSel.length ? '' : 'on'}" onclick="clearCategories()">ALL</span>` +
    T.GROUPS.map((g) => `<span class="chip ${on.includes(g) ? 'on' : ''}" onclick="toggleGroup('${g.id}')">${g.label}</span>`).join('');
  if (document.querySelector('#chips .chip.on')?.textContent === tabCountKey) setTabCount();
  const sub = document.getElementById('subChips');
  const rows = on.filter((g) => (g.subs || []).length > 1);
  if (!rows.length) { sub.innerHTML = ''; sub.style.display = 'none'; return; }
  sub.style.display = 'flex';
  sub.innerHTML = rows.map((g) =>
    `<span class="subrow"><span class="chip sub tag">${g.label}</span>` +
    `<span class="chip sub ${catSel.includes(g.id) ? 'on' : ''}" onclick="selectWholeGroup('${g.id}')">전체</span>` +
    g.subs.map((sb) => `<span class="chip sub ${catSel.includes(sb.id) ? 'on' : ''}" onclick="toggleSub('${sb.id}')">${sb.label}</span>`).join('') +
    '</span>').join('') + `<span class="sub-count" id="subCount">${lastTotal && totalState !== 'wait' ? countLabel() + '개' : ''}</span>`;
}

// 개수 줄(#13): "1,204개" 다음에 지금 걸린 조건을 작은 표로 보여 주고, ×를 누르면 그 조건만 뺀다.
function metaHtml(categories, colors, keywords) {
  const T = window.StyleFinderTaxonomy;
  const tag = (label, x) => x
    ? `<button type="button" class="mtag" data-x="${escHtml(x)}" aria-label="${escHtml(label)} 조건 빼기">${escHtml(label)}<span aria-hidden="true">×</span></button>`
    : `<span class="mtag plain">${escHtml(label)}</span>`;
  const out = [totalState === 'wait' ? '<b class="meta-n meta-wait">개수 세는 중…</b>' : `<b class="meta-n">${countLabel()}개</b>`];
  if (curated) out.push(tag(curated.label, 'curated'));
  if (catSel.length) catSel.forEach((id) => { if (!T.GROUPS.some((x) => x.id === id)) out.push(tag(T.labelOf(id), 'cat:' + id)); }); // 대분류는 위 탭에 보이므로 세부 분류만
  else categories.forEach((c) => out.push(tag(T.labelOf(c)))); // 검색어로 정해진 분류는 검색창에서 지운다
  const brand = document.getElementById('brand').value;
  if (brand) out.push(tag(brand, 'brand'));
  colors.forEach((c) => out.push(tag(T.COLOR_LABELS[c] || c, colorSel.includes(c) ? 'color:' + c : ''))); // 검색어로 친 색은 검색창에서 지운다
  const size = getSize();
  if (size) out.push(tag('사이즈 ' + size, 'size'));
  const pMin = document.getElementById('priceMin').value, pMax = document.getElementById('priceMax').value;
  if (pMin || pMax) out.push(tag(`${pMin ? Number(pMin).toLocaleString('ko-KR') : ''}~${pMax ? Number(pMax).toLocaleString('ko-KR') : ''}원`, 'price'));
  if (keywords.length) out.push(tag('검색어: ' + keywords.join(' ')));
  // 걸린 조건이 2개 이상이면 한 번에 다 빼는 버튼(하나씩 × 누르기 번거로움 — 2026-12-08 사용자 요청)
  if (out.filter((h) => h.includes('data-x=')).length >= 2) out.push('<button type="button" class="mtag mtag-reset" data-x="all">필터 초기화</button>');
  return out.join('');
}

document.getElementById('meta').addEventListener('click', (e) => {
  const x = e.target.closest('.mtag[data-x]')?.dataset.x;
  if (!x) return;
  const [kind, val] = [x.split(':')[0], x.slice(x.indexOf(':') + 1)];
  if (kind === 'cat') {
    if (groupById(val)) clearCategories(); else toggleSub(val);
  } else if (kind === 'brand') pickBrand('');
  else if (kind === 'color') { colorSel = colorSel.filter((c) => c !== val); renderColorPanel(); go(); }
  else if (kind === 'size') { pendingSize = ''; document.getElementById('size').value = ''; document.getElementById('size').dispatchEvent(new Event('change', { bubbles: true })); }
  else if (kind === 'curated') { curated = null; go(); }
  else if (kind === 'price') { document.getElementById('priceMin').value = ''; document.getElementById('priceMax').value = ''; go(); }
  else if (kind === 'all') clearAllFilters();
});

// 필터 초기화: 카테고리·색상·사이즈·브랜드·가격·골라 준 목록을 한 번에 뺀다(검색어·정렬·품절 제외는 그대로). 서버 조회는 한 번만.
function clearAllFilters() {
  curated = null;
  catSel = [];
  colorSel = [];
  pendingSize = '';
  document.getElementById('size').value = '';
  document.getElementById('brand').value = '';
  document.getElementById('brandInput').value = '';
  document.getElementById('priceMin').value = '';
  document.getElementById('priceMax').value = '';
  closeColorPanel();
  renderColorPanel();
  document.dispatchEvent(new Event('filters-reset')); // 화면 껍데기(shell.js)의 필터 개수·사이즈 칩·폴더 카드도 맞춘다
  go();
}

// 결과 개수를 지금 고른 카테고리 탭 옆에 작게 붙인다(#13 — 개수만 따로 한 줄을 차지하지 않게)
let tabCountKey = ''; // 개수를 붙인 탭(같은 탭을 다시 그릴 때만 개수를 유지 — 다른 탭에 옛 개수가 잠깐 보이지 않게)
function setTabCount() {
  document.querySelectorAll('#chips .chip-n').forEach((e) => e.remove());
  const on = document.querySelector('#chips .chip.on');
  if (!on) return;
  tabCountKey = on.textContent;
  if (totalState === 'wait') return;
  on.insertAdjacentHTML('beforeend', `<span class="chip-n">${countLabel()}</span>`);
}

function afterCategoryChange() {
  const q = document.getElementById('q');
  q.value = window.StyleFinderTaxonomy.stripCategoryTokens(q.value);
  renderChips();
  go();
}

function clearCategories() { catSel = []; afterCategoryChange(); }
window.applyCategoryList = (ids) => { catSel = ids.slice(); afterCategoryChange(); }; // #20 계절 카드

// 로고(마이셀렉트샵)를 누르면 검색어·색상·카테고리·브랜드·사이즈·가격·정렬·페이지·스크롤을 전부 처음 상태로 되돌린다.
function resetAll() {
  curated = null;
  if (sharedView) { location.href = location.pathname; return; }
  document.getElementById('q').value = '';
  colorSel = [];
  catSel = [];
  pendingSize = '';
  document.getElementById('size').value = '';
  document.getElementById('brand').value = '';
  document.getElementById('brandInput').value = '';
  document.getElementById('sort').value = savedSort() || 'brand'; // 로고를 눌러 초기화해도 내가 고정해 둔 정렬은 유지
  document.getElementById('priceMin').value = '';
  document.getElementById('priceMax').value = '';
  document.getElementById('inStock').checked = false;
  currentPage = 1;
  try { localStorage.removeItem(SCROLL_STATE_KEY); } catch {}
  closeColorPanel();
  renderColorPanel();
  renderChips();
  window.scrollTo(0, 0);
  go();
}

function toggleGroup(gid) {
  const g = groupById(gid);
  if (!g) return;
  // 이미 선택된 대분류를 다시 누르면 해제, 다른 대분류를 누르면 그쪽으로 바뀐다(둘이 같이 선택되지 않음)
  catSel = selectedGroup() === g ? [] : [g.id];
  afterCategoryChange();
}

function selectWholeGroup(gid) {
  const g = groupById(gid);
  if (!g) return;
  catSel = [g.id];
  afterCategoryChange();
}

function toggleSub(sid) {
  const info = subInfo(sid);
  if (!info) return;
  let next = catSel.filter((id) => id !== info.g.id && (info.g.subs || []).some((x) => x.id === id)); // 같은 대분류의 세부만 유지
  next = next.includes(info.sub.id) ? next.filter((id) => id !== info.sub.id) : [...next, info.sub.id];
  catSel = next.length ? next : [info.g.id]; // 세부를 전부 해제하면 그 대분류 전체로 돌아간다
  afterCategoryChange();
}

// ---------------- 색상 다중 선택 ----------------
const COLOR_SWATCH = {
  black: '#161616', white: '#f6f6f6', ivory: '#f4eedc', cream: '#f1e6c8', beige: '#d8c6a6', khaki: '#8b8b5c',
  navy: '#1d2b4b', blue: '#2f5fd0', sky: '#8fc6f2', green: '#2f7d4f', olive: '#6c6c2e', grey: '#9b9b9b',
  charcoal: '#3b3b3b', brown: '#6b4528', tan: '#b98c5b', camel: '#c1915b', purple: '#6f41a4', lavender: '#b8a5e0',
  pink: '#f1a3b9', red: '#d1322f', wine: '#6f202f', burgundy: '#5b1623', orange: '#ef8b2b', yellow: '#f3d03b',
  sand: '#d9c49b', mint: '#a0e0c5', melange: '#b6b6b6', denim: '#506fa0', indigo: '#2f407b', washed: '#8ba1b9',
  silver: '#c7cacf', gold: '#d0aa3b', multi: 'conic-gradient(#e33,#fb3,#3c6,#39f,#93f,#e33)',
};
function colorLabel(id) { return window.StyleFinderTaxonomy.COLOR_LABELS[id] || id; }
function updateColorBtn() {
  const btn = document.getElementById('colorBtn');
  if (!btn) return;
  if (!colorSel.length) btn.textContent = '색상 전체';
  else {
    const sw = colorSel.slice(0, 3).map((id) => `<i style="background:${COLOR_SWATCH[id] || '#ccc'}"></i>`).join('');
    btn.innerHTML = `<span class="sws">${sw}</span>` + (colorSel.length === 1 ? colorLabel(colorSel[0]) : `색상 <span class="cnt">${colorSel.length}</span>`);
  }
  btn.classList.toggle('on', colorSel.length > 0);
}
function renderColorPanel() {
  const panel = document.getElementById('colorPanel');
  if (!panel) return;
  panel.innerHTML =
    '<div class="msel-head"><span>색상 (여러 개 선택 가능)</span><button type="button" class="linklike" onclick="clearColors()">초기화</button></div><div class="msel-list">' +
    Object.keys(window.StyleFinderTaxonomy.COLOR_LABELS).map((id) =>
      `<label class="msel-item"><input type="checkbox" autocomplete="off" value="${id}" ${colorSel.includes(id) ? 'checked' : ''} onchange="toggleColor('${id}', this.checked)">` +
      `<i class="sw" style="background:${COLOR_SWATCH[id] || '#ccc'}"></i><span>${colorLabel(id)}</span></label>`).join('') + '</div>';
  updateColorBtn();
}
let goTimer = null;
function goSoon() { clearTimeout(goTimer); goTimer = setTimeout(go, 350); } // 여러 개를 연달아 고르는 동안엔 마지막에 한 번만 검색
function toggleColor(id, on) {
  colorSel = on ? [...new Set([...colorSel, id])] : colorSel.filter((c) => c !== id);
  updateColorBtn();
  goSoon();
}
function clearColors() { colorSel = []; renderColorPanel(); goSoon(); }
function closeColorPanel() { document.getElementById('colorPanel')?.classList.remove('open'); }
document.getElementById('colorBtn')?.addEventListener('click', (e) => { e.stopPropagation(); document.getElementById('colorPanel').classList.toggle('open'); });
document.addEventListener('click', (e) => { if (!e.target.closest('.msel')) closeColorPanel(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeColorPanel(); });

async function loadFacetSelectors() {
  renderColorPanel();
  // 사이즈 옵션은 고정 목록이 아니라 로그인/폴더 전환 시 loadSizeOptions()가 실제 데이터로 채움
  // (브랜드마다 S/M/L, 1/2/3, 신발 사이즈 등 표기가 달라서 고정 목록으론 다 못 잡음).
}

// ---------------- 초기화 ----------------
document.getElementById('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(qTimer); go(); } });
let qTimer = null;
document.getElementById('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(go, 600); }); // 검색 버튼이 없으니 입력을 멈추면 자동으로 검색
document.getElementById('authPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
const SORT_KEY = 'sf_sort';
function savedSort() { try { const v = localStorage.getItem(SORT_KEY); return ['brand', 'recent', 'price_asc', 'price_desc'].includes(v) ? v : null; } catch { return null; } }
for (const id of ['size', 'brand', 'sort', 'inStock']) document.getElementById(id).addEventListener('change', () => {
  if (id === 'size') pendingSize = '';
  if (id === 'sort') { try { localStorage.setItem(SORT_KEY, document.getElementById('sort').value); } catch {} } // 고른 정렬을 기억해서 다음에 열어도 그대로
  go();
});
for (const id of ['priceMin', 'priceMax']) document.getElementById(id).addEventListener('change', go);

(async () => {
  let earlyDone = false;
  let initial = new URLSearchParams(location.search);
  // 다른 앱(유튜브 등)을 쓰다 오면 OS가 이 앱을 메모리에서 내렸다가 다시 띄우는데, 홈 화면 앱은 마지막 주소가 아니라
  // 항상 처음 주소(?없음)로 열려서 3페이지에서 보던 게 1페이지로 돌아가 있었다. 주소에 아무 조건도 없으면
  // 직전에 저장해둔 상태(검색 조건·페이지·스크롤)를 이어서 연다. 첫 렌더가 저장값을 덮어쓰기 전에 미리 읽어둠.
  const freshOpen = navType() === 'navigate' && ![...initial.keys()].length; // 홈 화면 아이콘/주소로 새로 연 경우
  const savedAtBoot = readSavedState(freshOpen ? RELAUNCH_MAX_AGE_MS : SCROLL_STATE_MAX_AGE_MS);
  if (![...initial.keys()].length && savedAtBoot && savedAtBoot.params) {
    initial = new URLSearchParams(savedAtBoot.params);
    history.replaceState(0, '', '?' + savedAtBoot.params);
  }
  if (initial.get('q')) document.getElementById('q').value = initial.get('q');
  // 색상 칩/사이즈 옵션은 부팅 뒤에 채워지므로(옵션이 없는 select에 value를 넣으면 조용히 무시됨 — 뒤로가기 후 필터가 풀리던 원인)
  // 값은 변수로 들고 있다가 옵션이 생기면 반영한다.
  colorSel = (initial.get('color') || '').split(',').filter(Boolean);
  pendingSize = initial.get('size') || '';
  // 이 시점엔 #brand select에 아직 <option>이 하나도 없어서(브랜드 목록은 뒤에서
  // loadAllBrands()/renderBrandFilter()가 채움) sel.value 대입이 조용히 무시된다.
  // renderBrandFilter()는 그 비어버린 값을 "현재 선택값"으로 보고 그대로 유지해버리므로,
  // URL의 brand가 옵션이 채워진 뒤에 다시 한번 적용돼야 한다 (아래 initialBrand 참고).
  const initialBrand = initial.get('brand');
  if (initialBrand) {
    document.getElementById('brand').value = initialBrand;
    document.getElementById('brandInput').value = initialBrand;
  }
  { const s = initial.get('sort') || savedSort(); if (s) document.getElementById('sort').value = s; }
  if (initial.get('priceMin')) document.getElementById('priceMin').value = initial.get('priceMin');
  if (initial.get('priceMax')) document.getElementById('priceMax').value = initial.get('priceMax');
  if (initial.get('inStock')) document.getElementById('inStock').checked = true;
  catSel = (initial.get('cat') || '').split(',').filter(Boolean); // 분류표를 받은 뒤 아래에서 규칙에 맞게 정리
  if (initial.get('p')) currentPage = Math.max(1, parseInt(initial.get('p'), 10) || 1);

  // 서로 독립적인 초기 요청들(사전 로드, 브랜드 목록, 로그인 세션)을 동시에 보내서
  // 줄줄이 기다리며 부팅마다 1~2초씩 걸리던 걸 줄임.
  const taxonomyP = window.StyleFinderTaxonomy.loadTaxonomy();
  const brandsP = loadAllBrands(); // brands는 누구나 읽기 가능 — 로그인 전에도 공유 폴더 열람/검색 매칭에 필요
  const sessionP = sb.auth.getSession();
  await taxonomyP;
  catSel = normalizeCatSel(catSel); // 주소의 카테고리를 "대분류 하나 + 그 안의 세부" 규칙으로 정리(옛 주소의 세부 id도 변환)
  // 태그 이름(카테고리 라벨)이 필요하니 가벼운 taxonomy.json만 먼저 기다림

  // 직전에 본 첫 화면이 저장돼 있고 같은 조건이면 서버 응답을 기다리지 않고 바로 그린다.
  let paintedFromCache = false;
  {
    const hc = readHomeCache();
    if (hc && !initial.get('share') && hc.uid && hc.uid === storedUserId() && hc.search === initial.toString() && hc.data.length) {
      document.getElementById('grid').innerHTML = cardsHtml(hc.data);
      hintShopOrigins(hc.data);
      armImageTimeouts(document.getElementById('grid'));
      armReveal(document.getElementById('grid'));
      renderedSig = sigOf(hc.data);
      lastTotal = hc.count || 0;
      totalState = 'exact';
      setTabCount();
      const metaEl = document.getElementById('meta'); // 새 형식은 metaHtml()이 만든 것(이름은 escHtml 처리됨), 옛 형식은 글자로만
      if (String(hc.meta || '').startsWith('<b class="meta-n">')) metaEl.innerHTML = hc.meta; else metaEl.textContent = hc.meta || '';
      updatePager();
      restoreScrollIfMatching(savedAtBoot);
      paintedFromCache = true;
      whenFirstScreenImagesReady().then(markHomeReady);
    }
  }
  const [, , sessionResult] = await Promise.all([
    Promise.resolve().then(() => { renderChips(); return loadFacetSelectors(); }),
    brandsP,
    sessionP,
  ]);
  currentUser = sessionResult.data.session?.user || null;
  if (currentUser && ['a102da6a-612b-40b1-9908-acd5225ea19b', '635d59b5-b200-4d4a-9372-753bed57fa80', 'd1a8c090-2565-47e9-a660-37c735c06e8b'].includes(currentUser.id)) try { localStorage.setItem('sf_no_track', '1'); } catch {} // 운영자 기기는 방문 통계에서 뺀다(index.html 머리 참고)
  if (lastAuthUserId === undefined) lastAuthUserId = currentUser?.id || null;
  renderAuthArea();

  const shareParam = initial.get('share');
  if (shareParam) {
    await loadSharedFolder(shareParam);
  } else if (currentUser) {
    // 폴더/브랜드 목록 조회(왕복 2번)를 기다리지 않고, 저장해둔 폴더 정보로 상품 조회를 먼저 시작한다.
    let early = null;
    let cachedIds = null;
    try { const c = JSON.parse(localStorage.getItem('sf_ids') || 'null'); if (c && c.uid === currentUser.id && Array.isArray(c.ids) && c.ids.length) cachedIds = c; } catch {}
    if (cachedIds) {
      myFolderIds = cachedIds.ids;
      currentFolderId = cachedIds.folderId;
      if (initialBrand) { // 브랜드 목록이 아직 없어 select에 옵션이 없으면 값이 안 들어가므로 임시 옵션을 넣어둠(나중에 renderBrandFilter가 다시 채움)
        const bsel = document.getElementById('brand');
        bsel.insertAdjacentHTML('beforeend', '<option value="' + initialBrand.replace(/"/g, '&quot;') + '">' + initialBrand.replace(/</g, '&lt;') + '</option>');
        bsel.value = initialBrand;
      }
      early = renderCurrentPage();
    }
    await loadMyFolders();
    renderBrandFilter(); // loadAllBrands() 시점엔 아직 myFolderIds가 비어있어서 옵션이 없었으므로 다시 채움
    if (early) {
      await early;
      if (cachedIds.ids.join(',') !== myFolderIds.join(',')) await renderCurrentPage(); // 폴더 구성이 바뀌었으면 다시
      earlyDone = true;
    }
  }
  // 위 두 분기 모두 renderBrandFilter()를 거친 뒤라 이제 #brand에 실제 <option>들이 채워져
  // 있으므로, 맨 위에서 실패했던 URL의 brand 값을 여기서 다시 적용해야 제대로 선택된다.
  if (initialBrand) {
    document.getElementById('brand').value = initialBrand;
    document.getElementById('brandInput').value = initialBrand;
  }
  renderFolderTabs();
  updateFolderNavLabel();
  renderSharedBanner();
  // currentPage는 위에서 URL의 p로 이미 정해놨으니 go()(항상 1페이지로 리셋)가 아니라
  // renderCurrentPage()로 바로 그 페이지를 그린다. 스크롤 위치는 pageshow(bfcache 복원)에서
  // 따로 처리하지만, 이건 일반 로드(새로고침 등)에도 적용되게 여기서도 한 번 시도한다.
  if (!earlyDone) await renderCurrentPage();
  restoreScrollIfMatching(savedAtBoot);
  bootComplete = true;
  // 시작 인트로(index.html)는 첫 화면 사진이 준비된 뒤에 걷는다(이미 캐시로 그렸다면 위에서 예약돼 있음)
  if (!paintedFromCache) await whenFirstScreenImagesReady();
  markHomeReady();
})();


// ---------------- 처음 오는 사람: 초대장 + 홈 화면 추가 안내 ----------------
// 초대장은 로그인 안 한 첫 방문에만 한 번, 홈 화면 추가 안내는 모바일 브라우저에서(이미 설치했거나 닫은 뒤 14일 안이면 제외) 보여준다.
const UA = navigator.userAgent || '';
const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(UA);
const IN_APP = /Instagram|KAKAOTALK|FBAN|FBAV|Line\/|NAVER\(|DaumApps|; wv\)/i.test(UA); // 인스타그램·카톡 같은 앱 안의 브라우저(홈 화면 추가 불가)
const IS_STANDALONE = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const A2HS_OFF_KEY = 'sf_a2hs_off';
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (!document.getElementById('a2hs').hidden) renderA2hs(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; a2hsClose(true); });

const SHARE_ICON = '<svg viewBox="0 0 24 24"><path d="M12 15V4M8.5 7.5L12 4l3.5 3.5M6 11v8h12v-8"/></svg>';
function renderA2hs() {
  const steps = document.getElementById('a2hsSteps');
  const btn = document.getElementById('a2hsInstall');
  btn.hidden = !deferredInstall;
  let list;
  if (deferredInstall) list = [];
  else if (IS_IOS && !IN_APP && !/CriOS|FxiOS|EdgiOS/i.test(UA)) list = ['하단의 공유 버튼을 누르고 ' + SHARE_ICON, "'홈 화면에 추가'를 선택하십시오"];
  else if (IS_IOS && !IN_APP) list = ['주소창 오른쪽의 공유 버튼을 누르고 ' + SHARE_ICON, "'홈 화면에 추가'를 선택하십시오"]; // 아이폰 크롬 등
  else if (IS_IOS) list = ["오른쪽 아래(위)의 ⋯ 메뉴에서 'Safari로 열기'를 누르십시오", '하단의 공유 버튼 ' + SHARE_ICON + " → '홈 화면에 추가'"];
  else if (IN_APP) list = ["오른쪽 위 ⋮ 메뉴에서 '다른 브라우저로 열기'를 누르십시오", "브라우저 메뉴에서 '홈 화면에 추가'를 선택하십시오"];
  else list = ['오른쪽 위 ⋮ 메뉴를 누르고', "'홈 화면에 추가'를 선택하십시오"];
  steps.innerHTML = list.map((t) => '<li><span>' + t + '</span></li>').join('');
}
// 모바일: 초대장 카드와 홈 화면 추가 안내 창을 하나의 묶음으로 보고 화면 한가운데에 놓는다(위아래로 이어 붙임).
// 묶음이 화면보다 크면 글자/여백을 줄이고, 그래도 크면 스크롤. 안내 창이 없으면(PC 등) 카드만 중앙.
function layoutInvite() {
  const inv = document.getElementById('invite'), sheet = document.getElementById('a2hs');
  const root = document.documentElement;
  root.classList.remove('invite-compact', 'invite-stack');
  if (sheet.parentElement === inv) document.body.appendChild(sheet);
  if (inv.hidden || sheet.hidden) return;
  root.classList.add('invite-stack');
  inv.appendChild(sheet);
  if (inv.scrollHeight > inv.clientHeight + 1) root.classList.add('invite-compact');
}
window.addEventListener('resize', () => { if (!document.getElementById('invite').hidden) layoutInvite(); });
function showA2hs(force) {
  if (!force && (IS_STANDALONE || !(IS_IOS || IS_ANDROID))) return;
  try { if (!force && Date.now() - (+localStorage.getItem(A2HS_OFF_KEY) || 0) < 14 * 24 * 3600 * 1000) return; } catch {}
  renderA2hs();
  document.getElementById('a2hs').hidden = false;
  document.documentElement.classList.add('a2hs-open');
  layoutInvite();
}
function a2hsClose(installed) {
  document.getElementById('a2hs').hidden = true;
  document.documentElement.classList.remove('a2hs-open');
  layoutInvite(); // 안내 창이 닫히면 초대장 카드만 가운데로
  try { localStorage.setItem(A2HS_OFF_KEY, String(installed ? Date.now() + 365 * 24 * 3600 * 1000 : Date.now())); } catch {}
}
async function a2hsInstall() {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  try { await deferredInstall.userChoice; } catch {}
  deferredInstall = null;
  a2hsClose(true);
}
function inviteClose() {
  document.getElementById('invite').hidden = true;
  layoutInvite(); // 초대장이 닫히면 안내 창은 원래 자리(화면 아래)로
  try { localStorage.setItem('sf_welcome', '1'); } catch {}
}
function inviteStart() {
  inviteClose();
  openAuthDialog();
}
// 초대장은 인트로(로딩 화면)가 아직 덮고 있을 때 미리 깔아 둔다 — 인트로가 걷히면 바로 초대장이 보이고, 뒤의 사이트가 잠깐 비치지 않는다.
async function initWelcome() {
  const root = document.documentElement;
  // 첫 화면이 준비된 뒤(로그인 여부도 확인된 뒤). 너무 오래 걸려도 빈 배경만 보이지 않게 2.5초까지만 기다린다.
  await Promise.race([homeReady, new Promise((r) => setTimeout(r, 2500))]);
  let seen = false;
  try { seen = !!localStorage.getItem('sf_welcome'); } catch {}
  const force = /[?&]invite=1/.test(location.search); // 주소 뒤에 ?invite=1 을 붙이면 언제든 초대장과 안내를 미리 볼 수 있다
  const first = force || (!seen && !currentUser && !new URLSearchParams(location.search).get('share')); // 공유 링크로 온 사람에겐 초대장 대신 그 폴더를 바로 보여준다
  document.getElementById('invite').hidden = !first; // 페이지가 먼저 펼쳐 둔 초대장도, 알고 보니 로그인돼 있으면 여기서 접는다
  if (first) {
    showA2hs(force); // 초대장과 홈 화면 안내는 한 묶음이라 같은 순간에 보여준다
    layoutInvite();
    root.classList.remove('invite-wait');
  } else {
    root.classList.remove('invite-wait');
    setTimeout(() => showA2hs(force), 1500);
  }
}
initWelcome();

// #20 PC: 위쪽 영역(로고·검색·대시보드·필터)은 스크롤하면 올라가고, 카테고리 탭 줄부터만 화면 위에 붙어 있게.
// 위쪽 영역 전체가 붙어 있으면 대시보드 때문에 화면 대부분을 차지해 아래 상품이 조금만 보였다.
(() => {
  const header = document.querySelector('header');
  const chips = document.getElementById('chips');
  if (!header || !chips) return;
  const pin = () => {
    if (innerWidth <= 700) { header.style.top = ''; return; }
    const gap = chips.getBoundingClientRect().top - header.getBoundingClientRect().top; // 위쪽 영역 맨 위 ~ 탭 줄 사이
    header.style.top = -Math.max(0, Math.round(gap)) + 'px';
  };
  pin();
  addEventListener('resize', pin);
  if (window.ResizeObserver) new ResizeObserver(pin).observe(header);
})();
