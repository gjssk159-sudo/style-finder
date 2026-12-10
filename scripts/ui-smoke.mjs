// 화면 기능 안전망(T-04 0단계). 가짜 데이터로 web/ 을 띄워 지금 기능이 살아 있는지 누르며 확인한다.
// Supabase 로 가는 요청은 전부 가로채 가짜로 답한다 — 실제 데이터베이스·계정에는 아무것도 보내지 않는다.
// 실행: node scripts/ui-smoke.mjs [사진 폴더]   (playwright 필요: npm i 로 이미 있음)
// 리뉴얼 뒤에도 같은 항목이 통과해야 한다(기능 그대로, design-kit DD-2).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const shotDir = process.argv[2];
if (shotDir) mkdirSync(shotDir, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  let p = req.url.split('?')[0];
  if (p === '/') p = '/index.html';
  try { const body = await readFile(join(root, p)); res.writeHead(200, { 'Content-Type': TYPES[extname(p)] || 'application/octet-stream' }); res.end(body); } // 파일을 먼저 읽어야 없는 파일(예: /_vercel/…)에 404를 줄 수 있다
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const BASE = `http://127.0.0.1:${server.address().port}/`;

// ── 가짜 데이터 ──
const REF = 'fipjvgglzlvksepdjxjv';
const UID = '00000000-0000-4000-8000-000000000001';
const brands = ['온결', '무드랩', '소요', '헤이든', '파인스튜디오'].map((n, i) => ({ id: 100 + i, name: n, type: 'cafe24', status: 'ready', added_by: null }));
const products = Array.from({ length: 12 }, (_, i) => ({
  id: 1000 + i, brand: brands[i % 5].name, brand_id: brands[i % 5].id,
  title: ['울 블렌드 오버핏 싱글 코트', '코튼 와이드 데님 팬츠', '라운드넥 캐시미어 니트', '레더 미니 숄더백', '헤비 코튼 후드 집업', '스트라이프 옥스퍼드 셔츠'][i % 6],
  title_norm: '', categories: ['outer'], colors: ['black'], sizes: ['S', 'M', 'L'], min_price: 59000 + i * 1000, max_price: 59000 + i * 1000,
  image: `https://img.test/p${i}.svg`, in_stock: i % 5 !== 3, offer_count: 1, created_at: '2026-11-01T00:00:00Z', first_seen: '2026-11-01',
  offer: [{ source_id: 'a', url: 'https://shop.test/p' + i, price: 59000, in_stock: true }],
}));
const tables = {
  brands, folders: [{ id: 1, name: '내 폴더', share_id: 'abc123', user_id: UID }],
  user_brands: brands.map((b) => ({ folder_id: 1, brand_id: b.id })), product_group: products, qna_posts: [],
};
const OWNER = 'a102da6a-612b-40b1-9908-acd5225ea19b'; // #27 운영자 화면 시험용(이 번호는 비밀이 아니라 web/visits.js 에도 있다)
const STATS = { live: 3, live_members: 1, today: 12, today_members: 4, today_views: 30, week: 58, days: ['12.04', '12.05', '12.06', '12.07', '12.08', '12.09', '12.10'].map((d, i) => ({ d, n: [3, 5, 0, 9, 7, 14, 12][i] })), devices: { mobile: 40, pc: 18 }, refs: [{ k: '직접 입력·앱', n: 30 }, { k: 'instagram.com', n: 20 }], brands: [{ k: '온결', n: 9 }], users_total: 7, users_week: 2, recent_users: [{ e: 'ab***@gmail.com', at: '2026-12-09T03:00:00Z' }] };
const user = { id: UID, email: 'tester@example.com', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-01T00:00:00Z' };
const session = { access_token: 'x.' + Buffer.from(JSON.stringify({ sub: UID, exp: 4102444800 })).toString('base64url') + '.y', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user };

async function open(browser, { login, width = 390, height = 844, uid = UID, bot = false }) {
  const me = { ...user, id: uid }, sess = { ...session, user: me };
  const ua = bot ? undefined : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'; // 사람 브라우저처럼(HeadlessChrome 이름이면 방문을 안 셈)
  const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', locale: 'ko-KR', userAgent: ua });
  const calls = [];
  await ctx.route(/supabase\.co/, (route) => {
    const r = route.request();
    const u = new URL(r.url());
    calls.push({ method: r.method(), path: u.pathname, query: decodeURIComponent(u.search), prefer: r.headers()['prefer'] || '', body: r.postData() || '' });
    if (u.pathname.startsWith('/auth/')) return route.fulfill({ json: me });
    if (u.pathname.startsWith('/functions/')) return route.fulfill({ json: { id: 999, status: 'active' } });
    if (u.pathname === '/rest/v1/rpc/sf_owner_stats') return route.fulfill({ json: STATS, headers: { 'access-control-allow-origin': '*' } });
    if (u.pathname.startsWith('/rest/v1/rpc/')) return route.fulfill({ json: null });
    const rows = tables[u.pathname.replace('/rest/v1/', '')] || [];
    const single = /vnd\.pgrst\.object/.test(r.headers()['accept'] || '');
    const body = r.method() === 'GET' ? (single ? rows[0] || null : rows) : (single ? { id: 999 } : [{ id: 999 }]);
    return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'content-range': `0-${Math.max(0, rows.length - 1)}/${rows.length}`, 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' }, body: JSON.stringify(body) });
  });
  await ctx.route(/img\.test|shop\.test/, (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="4"><rect width="3" height="4" fill="#bbb"/></svg>' }));
  if (login) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), ['sb-' + REF + '-auth-token', JSON.stringify(sess)]);
  // 자동 시험 브라우저는 navigator.webdriver 가 켜져 있어 방문 기록이 막힌다(#27 점검 프로그램 거르기) → 사람처럼 보이게 끈다
  if (!bot) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000); // 못 찾으면 오래 기다리지 않고 실패로 센다
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.dismiss()); // alert/confirm 이 뜨면 닫는다(멈춤 방지)
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(2200);
  return { ctx, page, calls, errors };
}

const results = [];
async function check(name, fn) {
  try { const ok = await fn(); results.push([ok ? '통과' : '실패', name]); }
  catch (e) { results.push(['실패', `${name} — ${e.message.split('\n')[0].slice(0, 90)}`]); }
}
const tab = (page, name) => page.locator(`.tabbar [data-tab="${name}"]`).click();
const isOpen = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; if (el.tagName === 'DIALOG') return el.open; return !el.hidden && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0; }, sel);
const shot = async (page, n) => { if (shotDir) await page.screenshot({ path: join(shotDir, n + '.png') }); };
const closeAll = (page) => page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

const browser = await chromium.launch();

// 1) 로그인 전
{
  const s = await open(browser, { login: false });
  await check('로그인 전: 초대 안내와 로그인 버튼이 보인다', async () => (await s.page.getByText('로그인 / 회원가입').first().isVisible()));
  await check('로그인 전: 로그인 버튼을 누르면 로그인 창이 열린다', async () => { await s.page.getByText('로그인 / 회원가입').first().click(); await s.page.waitForTimeout(400); return isOpen(s.page, '#authDialog'); });
  await shot(s.page, '1-logged-out');
  await check('로그인 전: 화면 오류 없음', async () => s.errors.length === 0 || (console.log(s.errors), false));
  await s.ctx.close();
}

// 2) 로그인 후
{
  const s = await open(browser, { login: true });
  const p = s.page;
  await check('홈: 내 폴더 브랜드 상품을 불러온다', async () => s.calls.some((c) => c.path.endsWith('/product_group') && /brand_id=in\./.test(c.query)));
  await check('홈: 상품 카드가 그려진다', async () => (await p.locator('#grid .card').count()) > 0);
  // 2026-12-08: 목록과 개수를 한 요청으로 세면 서버가 4~8초 걸리거나 시간 초과 → 목록은 개수 없이, 개수는 따로(HEAD)
  await check('속도: 상품 목록과 전체 개수를 따로 묻는다', async () =>
    s.calls.some((c) => c.method === 'GET' && c.path.endsWith('/product_group') && /select=id,brand,title/.test(c.query)) &&
    !s.calls.some((c) => c.path.endsWith('/product_group') && /select=id,brand,title/.test(c.query) && /count=/.test(c.prefer)) &&
    s.calls.some((c) => c.method === 'HEAD' && c.path.endsWith('/product_group') && /count=exact/.test(c.prefer)));
  await check('필터: 조건이 2개 이상이면 "필터 초기화"가 나오고 누르면 모두 빠진다', async () => {
    await p.evaluate(() => { colorSel = ['black']; document.getElementById('priceMin').value = '10000'; go(); });
    const btn = p.locator('#meta .mtag-reset');
    await btn.waitFor({ timeout: 3000 });
    await btn.click(); await p.waitForTimeout(800);
    return p.evaluate(() => colorSel.length === 0 && !document.getElementById('priceMin').value && !document.querySelector('#meta .mtag-reset'));
  });
  await shot(p, '2-home');
  await check('검색: 검색어를 넣으면 그 말로 상품을 찾는다', async () => {
    const n = s.calls.length; await p.fill('#q', '코트'); await p.press('#q', 'Enter'); await p.waitForTimeout(1500);
    return s.calls.slice(n).some((c) => c.path.endsWith('/product_group') && c.query.includes('코트'));
  });
  try { await p.fill('#q', ''); await p.press('#q', 'Enter'); await p.waitForTimeout(800); } catch {}
  await check('분류: 분류 칩을 누르면 그 분류로 거른다', async () => {
    const chip = p.locator('#chips button, #chips .chip').nth(1); const n = s.calls.length; await chip.click(); await p.waitForTimeout(1500);
    return s.calls.slice(n).some((c) => c.path.endsWith('/product_group') && /categories/.test(c.query));
  });
  await check('폴더: 폴더 관리 창이 열리고 담은 브랜드 5개가 보인다', async () => {
    await tab(p, 'folder'); await p.waitForTimeout(700); await shot(p, '3-folder');
    return (await isOpen(p, '#folderDialog')) && (await p.locator('#folderList input[type=checkbox]').count()) >= 5;
  });
  await check('폴더: 브랜드 체크를 풀면 폴더에서 빼는 요청을 보낸다', async () => {
    const n = s.calls.length; await p.locator('#folderList input[type=checkbox]:checked').nth(1).click(); await p.waitForTimeout(900);
    return s.calls.slice(n).some((c) => c.path.endsWith('/user_brands') && c.method === 'DELETE');
  });
  await closeAll(p);
  await check('등록: 브랜드 등록 창이 열리고 주소를 넣어 등록 요청을 보낸다', async () => {
    await tab(p, 'add'); await p.waitForTimeout(500); if (!(await isOpen(p, '#addDialog'))) return false; await shot(p, '4-add');
    const n = s.calls.length; await p.fill('#addUrl', 'https://brand.test'); await p.locator('#addDialog').getByText('등록하기').click(); await p.waitForTimeout(1500);
    return s.calls.slice(n).some((c) => c.path.startsWith('/functions/') || (c.path.endsWith('/brands') && c.method !== 'GET'));
  });
  await closeAll(p);
  await check('AI: AI 서비스 화면이 열린다', async () => { await tab(p, 'ai'); await p.waitForTimeout(600); await shot(p, '5-ai'); return isOpen(p, '#aiView'); });
  try { await tab(p, 'home'); await p.waitForTimeout(500); } catch {}
  await check('마이: 마이 창이 열린다', async () => { await tab(p, 'my'); await p.waitForTimeout(600); await shot(p, '6-my'); return isOpen(p, '#myView'); });
  await closeAll(p);
  try { await tab(p, 'home'); await p.waitForTimeout(400); } catch {} // 마이는 전체 화면이라(#17) 홈으로 돌아와서 문의 버튼을 누른다
  await check('질문하기: 질문 창이 열린다', async () => { await p.locator('#qaFab').click(); await p.waitForTimeout(600); await shot(p, '7-qa'); return isOpen(p, '#qaPanel'); });
  await check('로그인 후: 화면 오류 없음', async () => s.errors.length === 0 || (console.log(s.errors), false));
  await s.ctx.close();
}

// 3) PC 폭(#28, 2026-12-09 제보: PC에서 마이를 열면 메뉴가 안 눌리고, 뒤로가기 하면 사이트를 나감, 랭킹이 안 보임)
{
  const s = await open(browser, { login: true, width: 1440, height: 900 });
  const p = s.page;
  await check('PC: 랭킹 줄이 보인다', async () => p.evaluate(() => { const r = document.getElementById('rank'); return !r.hidden && getComputedStyle(r).display !== 'none'; }));
  await check('PC: Mypage를 열어도 위 메뉴(내 폴더·AI 서비스)가 눌린다', async () => {
    await p.locator('#authArea .my-btn').click(); await p.waitForTimeout(400);
    await p.locator('#folderNavBtn').click({ timeout: 2000 }); await p.waitForTimeout(300);
    const folder = await isOpen(p, '#folderDialog'); await closeAll(p);
    await p.locator('.nav-links .nav-ai').click({ timeout: 2000 }); await p.waitForTimeout(300);
    return folder && isOpen(p, '#aiView');
  });
  await check('뒤로가기: Mypage에서 뒤로가기 하면 사이트 안 홈으로 돌아온다', async () => {
    await p.locator('.ai-back').click(); await p.waitForTimeout(500);
    await p.locator('#authArea .my-btn').click(); await p.waitForTimeout(400);
    await p.goBack(); await p.waitForTimeout(700);
    return p.url().startsWith(BASE) && p.evaluate(() => document.getElementById('myView').hidden);
  });
  await check('PC: 화면 오류 없음', async () => s.errors.length === 0 || (console.log(s.errors), false));
  await s.ctx.close();
}

// 4) 방문 통계(#27, 2026-12-10): 일반 회원은 방문이 기록되고 통계 메뉴는 안 보임, 운영자는 기록 안 되고 통계 창이 열림
{
  const s = await open(browser, { login: true });
  const p = s.page;
  await p.waitForTimeout(1500); // 방문은 화면을 3초 넘게 볼 때 보낸다
  await check('방문 기록: 일반 회원이 화면을 3초 넘게 보면 방문 1건을 보낸다(브라우저 번호·기기 포함)', async () => s.calls.filter((c) => c.path === '/rest/v1/rpc/sf_track').length === 1 && s.calls.some((c) => c.path === '/rest/v1/rpc/sf_track' && /"p_kind":"visit"/.test(c.body) && /"p_sid":"[^"]{8,}"/.test(c.body) && /"p_device":"mobile"/.test(c.body)));
  await check('방문 기록: 상품을 누르면 그 브랜드를 보낸다', async () => {
    await p.evaluate(() => { const a = document.querySelector('a.card'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); });
    await p.waitForTimeout(400);
    return s.calls.some((c) => c.path === '/rest/v1/rpc/sf_track' && /"p_kind":"click"/.test(c.body) && /"p_ref":"(온결|무드랩|소요|헤이든|파인스튜디오)"/.test(c.body));
  });
  await s.ctx.close();
}
{
  // 12-10 진단: 배포 때마다 점검 프로그램(자동 브라우저)이 열어 방문이 찍혔다 → 자동 브라우저는 세지 않는다
  const s = await open(browser, { login: true, bot: true });
  await s.page.waitForTimeout(2000);
  await check('방문 기록: 자동 점검 프로그램(webdriver)은 방문으로 세지 않는다', async () => !s.calls.some((c) => c.path === '/rest/v1/rpc/sf_track'));
  await s.ctx.close();
}
{
  const s = await open(browser, { login: true });
  const p = s.page;
  await check('방문 통계: 일반 회원 Mypage에는 "방문 통계" 메뉴가 없다', async () => p.evaluate(() => document.getElementById('myOwner').hidden));
  await s.ctx.close();
}
{
  const s = await open(browser, { login: true, uid: OWNER });
  const p = s.page;
  await check('방문 통계: 운영자 방문은 기록하지 않는다', async () => !s.calls.some((c) => c.path === '/rest/v1/rpc/sf_track'));
  await check('방문 통계: 운영자 Mypage → 방문 통계를 누르면 지금 접속·오늘·7일·가입자·7일 그래프가 보인다', async () => {
    await p.locator('.tabbar [data-tab=my]').click(); await p.waitForTimeout(400);
    await p.locator('#myOwner [data-my=stats]').click(); await p.waitForTimeout(800);
    return p.evaluate(() => {
      const t = document.getElementById('statsBody').textContent.replace(/\s+/g, ' ');
      return statsDialog.open && /지금 3명 보는 중/.test(t) && /오늘 방문자\s*12/.test(t) && /58/.test(t) && /가입자/.test(t) && document.querySelectorAll('.st-chart .st-col').length === 7 && /ab\*\*\*@gmail\.com/.test(t);
    });
  });
  await check('방문 통계: 화면 오류 없음', async () => s.errors.length === 0 || (console.log(s.errors), false));
  await s.ctx.close();
}
{
  // 공모전 제출용 계정(12-10 사용자 요청): 통계 메뉴는 안 보이고, 방문도 기록하지 않는다
  const s = await open(browser, { login: true, uid: 'd1a8c090-2565-47e9-a660-37c735c06e8b' });
  await check('방문 통계: 공모전 계정은 메뉴가 안 보이고 방문도 기록하지 않는다', async () => (await s.page.evaluate(() => document.getElementById('myOwner').hidden)) && !s.calls.some((c) => c.path === '/rest/v1/rpc/sf_track'));
  await s.ctx.close();
}

await browser.close();
server.close();
for (const [r, n] of results) console.log(`${r} ${n}`);
const fails = results.filter((r) => r[0] === '실패').length;
console.log(fails ? `실패 ${fails}건 / ${results.length}` : `모두 통과 ${results.length}건`);
process.exit(fails ? 1 : 0);
