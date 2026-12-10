// #27 방문 기록(운영자 제외) + 운영자 전용 "방문 통계" 창(30초마다 저절로 새로 고침)
// 쓰기·읽기는 모두 supabase/visits.sql 의 함수로만 한다. 운영자 판별은 서버가 다시 한다(여기는 메뉴를 보일지만 정함).
(() => {
  const OWNERS = ['a102da6a-612b-40b1-9908-acd5225ea19b', '635d59b5-b200-4d4a-9372-753bed57fa80']; // 통계 메뉴를 보는 운영자
  const NO_TRACK = OWNERS.concat('d1a8c090-2565-47e9-a660-37c735c06e8b'); // 기록에서 빼는 계정(+공모전 제출용, 메뉴는 안 보임)
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const noTrack = () => { try { return localStorage.getItem('sf_no_track') === '1'; } catch { return true; } };
  const sid = (() => {
    try {
      let s = localStorage.getItem('sf_sid');
      if (!s) { s = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)); localStorage.setItem('sf_sid', s); }
      return s;
    } catch { return null; }
  })();
  const device = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || matchMedia('(max-width: 700px)').matches ? 'mobile' : 'pc';
  const rpc = (name, args) => (typeof sb !== 'undefined' ? sb.rpc(name, args) : Promise.reject(new Error('no client')));
  // 사람이 아닌 방문은 세지 않는다(12-10 진단: 배포할 때마다 Vercel 점검 프로그램이 2번씩 열어 방문 6건이 찍힘)
  const isBot = navigator.webdriver === true || /HeadlessChrome|bot|crawl|spider|slurp|Lighthouse|PageSpeed|vercel|screenshot|preview/i.test(navigator.userAgent);
  let visited = false;
  const send = (kind, ref) => {
    if (!sid || isBot || noTrack()) return;
    rpc('sf_track', { p_sid: sid, p_kind: kind, p_ref: ref || null, p_device: device }).then(() => {}, () => {});
  };

  // 1) 방문 한 번 — 로그인 정보를 확인하고, 화면을 3초 이상 실제로 보고 있을 때만 보낸다
  //    (운영자·공모전 계정이면 이 기기를 "기록 안 함"으로 표시하고 보내지 않음. 잠깐 열었다 닫는 점검 프로그램은 3초를 못 넘김)
  const seen = () => new Promise((res) => {
    const go = () => setTimeout(() => (document.visibilityState === 'visible' ? res() : document.addEventListener('visibilitychange', go, { once: true })), 3000);
    if (document.visibilityState === 'visible') go(); else document.addEventListener('visibilitychange', go, { once: true });
  });
  const ready = typeof sb !== 'undefined' ? sb.auth.getSession().then(({ data }) => data.session?.user || null, () => null) : Promise.resolve(null);
  ready.then((u) => {
    if (u && NO_TRACK.includes(u.id)) { try { localStorage.setItem('sf_no_track', '1'); } catch {} return; }
    return seen().then(() => { send('visit', null); visited = !isBot && !noTrack(); });
  });

  // 2) 보고 있는 동안 1분마다 "아직 있음"
  const ping = () => { if (visited && sid && !noTrack() && document.visibilityState === 'visible') rpc('sf_ping', { p_sid: sid, p_device: device }).then(() => {}, () => {}); };
  setInterval(ping, 60000);
  document.addEventListener('visibilitychange', ping);

  // 3) 상품을 눌러 쇼핑몰로 갈 때 그 브랜드
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a.card');
    if (a && visited) send('click', a.querySelector('.brand')?.textContent.trim());
  }, true);

  // ---- 운영자 전용 창 ----
  const isOwner = (u) => !!u && OWNERS.includes(u.id);
  const showMenu = (u) => { const g = $('myOwner'); if (g) g.hidden = !isOwner(u); };
  if (typeof sb !== 'undefined') {
    ready.then(showMenu);
    sb.auth.onAuthStateChange((_e, s) => showMenu(s?.user));
  }

  const n = (v) => Number(v || 0).toLocaleString('ko-KR');
  const time = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const day = (s) => { const d = new Date(s); return `${d.getMonth() + 1}.${d.getDate()}`; };
  const list = (rows, empty) => rows && rows.length
    ? `<ol class="st-list">${rows.map((r) => `<li><span>${esc(r.k)}</span><b>${n(r.n)}명</b></li>`).join('')}</ol>`
    : `<p class="st-empty">${empty}</p>`;

  function chart(days) {
    const max = Math.max(1, ...days.map((d) => d.n));
    const label = days.map((d) => `${d.d} ${d.n}명`).join(', ');
    return `<div class="st-chart" role="img" aria-label="최근 7일 방문자: ${esc(label)}">${days.map((d, i) => `
      <div class="st-col" title="${esc(d.d)} · ${n(d.n)}명">
        <span class="st-v">${i === days.length - 1 || d.n === max ? n(d.n) : ''}</span>
        <i style="height:${Math.max(2, Math.round((d.n / max) * 80))}px"></i>
        <small>${esc(d.d.slice(3))}</small>
      </div>`).join('')}</div>`;
  }

  function render(s) {
    const dev = s.devices || {};
    $('statsBody').innerHTML = `
      <p class="st-live"><span class="st-dot" aria-hidden="true"></span>지금 <b>${n(s.live)}명</b> 보는 중<small>회원 ${n(s.live_members)}명 · 최근 2분</small></p>
      <div class="st-tiles">
        <div><small>오늘 방문자</small><b>${n(s.today)}</b><span>회원 ${n(s.today_members)}명</span></div>
        <div><small>최근 7일 방문자</small><b>${n(s.week)}</b><span>휴대폰 ${n(dev.mobile)} · PC ${n(dev.pc)}</span></div>
        <div class="st-wide"><small>가입자(운영자 제외)</small><b>${n(s.users_total)}</b><span>이번 주 +${n(s.users_week)}</span></div>
      </div>
      <h3>최근 7일 방문자</h3>${chart(s.days || [])}
      <h3>많이 누른 브랜드 (7일)</h3>${list(s.brands, '아직 상품을 누른 기록이 없습니다.')}
      <h3>최근 가입</h3>${s.recent_users && s.recent_users.length
        ? `<ol class="st-list">${s.recent_users.map((u) => `<li><span>${esc(u.e)}</span><b>${day(u.at)}</b></li>`).join('')}</ol>`
        : '<p class="st-empty">아직 가입한 사람이 없습니다.</p>'}
      <p class="st-foot">30초마다 저절로 새로 고칩니다 · 마지막 ${time(new Date())}<br>모든 숫자는 한 사람을 한 번만 셉니다(같은 기기, 또는 같은 계정이면 휴대폰·PC가 달라도 1명). 운영자·공모전 계정과 자동 점검 프로그램은 세지 않습니다.</p>`;
  }

  let timer = null;
  async function load() {
    let data, error;
    try { ({ data, error } = await rpc('sf_owner_stats', {})); } catch (e) { error = e; }
    if (error || !data) {
      const missing = /sf_owner_stats|function|404|PGRST/i.test(String(error?.message || error?.code || ''));
      $('statsBody').innerHTML = `<p class="st-empty">${missing ? '통계 준비가 아직 안 됐습니다(데이터베이스 설정 필요).' : '통계를 불러오지 못했습니다. 잠시 뒤 다시 열어 보십시오.'}</p>`;
      return;
    }
    render(data);
  }
  window.openStats = () => {
    const dlg = $('statsDialog');
    if (!dlg) return;
    $('statsBody').innerHTML = '<p class="st-empty">불러오는 중…</p>';
    dlg.showModal();
    load();
    clearInterval(timer);
    timer = setInterval(() => { if (dlg.open && document.visibilityState === 'visible') load(); }, 30000);
  };
  $('statsDialog')?.addEventListener('close', () => { clearInterval(timer); timer = null; });
})();
