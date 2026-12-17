// tests/toolgate_test.js — the multi-stop builder, bulk load calculator and lane tracker
// for someone without a plan: the page stays (it used to send them to sign-up), with an
// explanation of the tool in place of the tool, and a subscriber still gets the tool with
// nothing flashing first (tool-gate.js, each page's <section class="tool-intro">).
// A subscriber whose hour-long sign-in has run out is refreshed first (QFCNav.freshSession),
// not shown the page for someone without a plan.
// In a real browser (needs Playwright with Chromium); verify-pro is faked.
// Run from the repository root (screenshots go to the directory you name):
//   node tests/toolgate_test.js [screenshot dir]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.argv[2] || null;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml' };
let failures = 0;
const check = (label, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail && !cond ? '  — ' + detail : ''}`); if (!cond) failures++; };

const TOOLS = [['multistop', 'The multi-stop builder'], ['bulk', 'The bulk load calculator'], ['lanes', 'The lane rate tracker']];

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'index.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

// who: 'visitor' (not signed in), 'free' (signed in, verify-pro says no plan), 'pro' (this browser
// already knows the plan), 'new-device' (signed in with a plan this browser hasn't heard about yet),
// 'returning' (a subscriber back after more than an hour: the stored sign-in has run out and has
// to be refreshed before verify-pro will accept it), 'signed-out-elsewhere' (the same, but the
// sign-in can't be refreshed any more)
async function open(browser, base, url, who, { phone = false, verifyDelay = 0 } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  await context.addInitScript((w) => {
    window.__seen = [];   // every state the page has been in, from before it painted
    new MutationObserver(() => { if (document.documentElement) window.__seen.push(document.documentElement.className); })
      .observe(document, { attributes: true, subtree: true, attributeFilter: ['class'] });
    if (w === 'visitor') return;
    const old = w === 'returning' || w === 'signed-out-elsewhere';
    if (localStorage.getItem('__seeded')) return;   // a reload keeps what the page stored
    localStorage.setItem('__seeded', '1');
    localStorage.setItem('sb-xgrmbhmgcsbnazupfybd-auth-token', JSON.stringify({ access_token: old ? 'tok-old' : 'tok', refresh_token: old ? 'r-old' : 'r',
      expires_at: Math.floor(Date.now() / 1000) + (old ? -7200 : 3600), user: { id: 'user-1', email: 'sam@example.com' } }));
    if (w === 'pro' || old) localStorage.setItem('qfc_pro_status', JSON.stringify({ isActive: true, userId: 'user-1', cachedAt: Date.now() }));
  }, who);
  const active = who === 'pro' || who === 'new-device' || who === 'returning';
  const calls = { verify: 0, refresh: 0, tokens: [] };
  await context.route('**/*', async (route) => {
    const u = route.request().url();
    if (u.includes('/.netlify/functions/verify-pro')) {
      calls.verify++;
      const sent = JSON.parse(route.request().postData() || '{}').accessToken;
      calls.tokens.push(sent);
      // As the real function answers a sign-in that has run out
      if (sent === 'tok-old') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ active: false, reason: 'Invalid session' }) });
      if (verifyDelay) await new Promise((r) => setTimeout(r, verifyDelay));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ active, plan: active ? 'pro' : null, paid: active }) });
    }
    if (u.includes('/auth/v1/token') && u.includes('grant_type=refresh_token')) {
      calls.refresh++;
      if (who === 'signed-out-elsewhere') return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error_code: 'refresh_token_not_found' }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: 'tok-new', refresh_token: 'r-new', expires_in: 3600,
        user: { id: 'user-1', email: 'sam@example.com' } }) });
    }
    if (u.startsWith(base) && !u.includes('/.netlify/functions/')) return route.continue();
    if (u.includes('/.netlify/functions/') || u.includes('supabase.co')) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => { if (!/Chart is not defined|google/i.test(e.message)) errors.push(e.message); });
  await page.goto(base + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.qf-footer .qf-footer-col');
  return { context, page, errors, calls };
}
const state = (page) => page.evaluate(() => ({
  path: location.pathname, cls: document.documentElement.className, seen: window.__seen,
  intro: !!document.querySelector('.tool-intro') && getComputedStyle(document.querySelector('.tool-intro')).display !== 'none',
  tool: getComputedStyle(document.querySelector('main.main')).display !== 'none',
  sideways: document.documentElement.scrollWidth - window.innerWidth,
}));

(async () => {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();

  console.log('=== In the page as sent ===');
  for (const [name, title] of TOOLS) {
    const html = fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8');
    const intro = (html.match(/<section class="tool-intro"[\s\S]*?<\/section>/) || [''])[0];
    check(`${name}.html: tool-gate.js loads in <head>, before the page paints`, html.indexOf('<script src="/tool-gate.js"></script>') > 0
      && html.indexOf('<script src="/tool-gate.js"></script>') < html.indexOf('</head>'));
    check(`${name}.html: the explanation is in the page itself, between the hero and the tool`, intro.length > 1500
      && html.indexOf('<section class="hero">') < html.indexOf('<section class="tool-intro"') && html.indexOf('<section class="tool-intro"') < html.indexOf('<main class="main'));
    check(`${name}.html: it names the tool, the plans page and the free calculator`, intro.includes(`${title} comes with every paid plan`)
      && intro.includes('href="/signup.html"') && intro.includes('<a class="qf-btn qf-btn-ghost" href="/">Free calculator</a>'));
    check(`${name}.html: nobody is sent to the sign-up page any more`, !/location\.href\s*=\s*'\/signup\.html\?reason=pro-required'/.test(html));
  }

  console.log('\n=== A visitor without a plan ===');
  for (const [name, title] of TOOLS) {
    const t = await open(browser, base, `/${name}.html`, 'visitor');
    await t.page.waitForTimeout(600);
    const s = await state(t.page);
    check(`${name}: the page stays, with the explanation shown and the tool put away`, s.path === `/${name}.html` && s.intro && !s.tool, JSON.stringify(s));
    check(`${name}: the tool was never on screen`, s.seen.every((c) => !/tool-open/.test(c)), s.seen.join(' | '));
    check(`${name}: heading, lock line, example and both buttons in view`, await t.page.isVisible('.hero h1') && (await t.page.textContent('.ti-plan-text b')) === `${title} comes with every paid plan`
      && await t.page.isVisible('.ti-example') && await t.page.isVisible('.ti-plan-actions a[href="/signup.html"]') && await t.page.isVisible('.ti-plan-actions a[href="/"]'));
    check(`${name}: no page errors, no sideways scrolling`, t.errors.length === 0 && s.sideways <= 1, t.errors.join(' | ') + ` ${s.sideways}px`);
    if (SHOTS) await t.page.screenshot({ path: path.join(SHOTS, `tool-intro-${name}.png`), fullPage: true });
    await t.context.close();
  }
  let t = await open(browser, base, '/multistop.html', 'visitor');
  await t.page.click('.ti-plan-actions a[href="/signup.html"]');
  await t.page.waitForURL('**/signup.html');
  check('"See plans" goes to the plans page', new URL(t.page.url()).pathname === '/signup.html');
  await t.context.close();

  t = await open(browser, base, '/bulk.html', 'visitor', { phone: true });
  await t.page.waitForTimeout(500);
  let s = await state(t.page);
  const stacked = await t.page.evaluate(() => { const a = document.querySelector('.ti-text').getBoundingClientRect(), b = document.querySelector('.ti-example').getBoundingClientRect(); return b.top >= a.bottom - 1; });
  check('phone: the example sits under the text, nothing scrolls sideways', s.intro && !s.tool && stacked && s.sideways <= 1, `${s.sideways}px`);
  if (SHOTS) await t.page.screenshot({ path: path.join(SHOTS, 'tool-intro-bulk-phone.png'), fullPage: true });
  await t.context.close();

  console.log('\n=== Signed in without a plan ===');
  t = await open(browser, base, '/lanes.html', 'free');
  await t.page.waitForTimeout(700);
  s = await state(t.page);
  check('verify-pro is asked, and the explanation stays', t.calls.verify >= 1 && s.path === '/lanes.html' && s.intro && !s.tool, JSON.stringify(s));
  await t.context.close();

  console.log('\n=== A subscriber ===');
  for (const [name] of TOOLS) {
    t = await open(browser, base, `/${name}.html`, 'pro');
    await t.page.waitForTimeout(700);
    s = await state(t.page);
    check(`${name}: the tool, and the explanation never shown`, s.tool && !s.intro && s.seen.every((c) => !/tool-locked/.test(c)), JSON.stringify(s));
    await t.context.close();
  }
  t = await open(browser, base, '/multistop.html', 'new-device', { verifyDelay: 500 });
  s = await state(t.page);
  check('on a browser that doesn’t know the plan yet: the explanation while verify-pro is asked…', s.intro && !s.tool, JSON.stringify(s));
  await t.page.waitForFunction(() => document.documentElement.classList.contains('tool-open'), null, { timeout: 5000 }).catch(() => {});
  s = await state(t.page);
  check('…then the tool', s.tool && !s.intro && t.calls.verify >= 1, JSON.stringify(s));
  await t.context.close();

  console.log('\n=== A subscriber back after more than an hour (the stored sign-in has run out) ===');
  for (const [name] of TOOLS) {
    t = await open(browser, base, `/${name}.html`, 'returning');
    await t.page.waitForTimeout(1200);
    s = await state(t.page);
    const stored = await t.page.evaluate(() => JSON.parse(localStorage.getItem('sb-xgrmbhmgcsbnazupfybd-auth-token')));
    check(`${name}: the sign-in is refreshed first, and they get the tool, never the "comes with a paid plan" explanation`,
      s.tool && !s.intro && s.seen.every((c) => !/tool-locked/.test(c)), JSON.stringify({ cls: s.cls, seen: s.seen, tokens: t.calls.tokens }));
    check(`${name}: verify-pro is asked with the new sign-in, which is kept for the page's other calls`, t.calls.tokens.includes('tok-new') && !t.calls.tokens.includes('tok-old')
      && stored.access_token === 'tok-new' && stored.refresh_token === 'r-new' && stored.expires_at > Date.now() / 1000 + 3000, JSON.stringify({ tokens: t.calls.tokens, stored }));
    check(`${name}: refreshed once, however many parts of the page ask`, t.calls.refresh === 1, String(t.calls.refresh));
    check(`${name}: no page errors`, t.errors.length === 0, t.errors.join(' | '));
    await t.context.close();
  }
  t = await open(browser, base, '/multistop.html', 'signed-out-elsewhere');
  await t.page.waitForTimeout(1200);
  s = await state(t.page);
  check('a sign-in that can’t be refreshed any more: the tool is put away, and no errors', s.intro && !s.tool && t.errors.length === 0, JSON.stringify(s) + t.errors.join(' | '));
  check('…and it asks them to sign in again instead of saying the tool comes with a paid plan', (await t.page.textContent('.ti-plan-text b')) === 'Your sign-in has expired'
    && (await t.page.textContent('.ti-plan-actions .qf-btn-primary')) === 'Sign in' && (await t.page.getAttribute('.ti-plan-actions .qf-btn-primary', 'href')) === '/signup.html?login'
    && t.calls.refresh >= 1 && !t.calls.tokens.includes('tok-new'), await t.page.textContent('.ti-plan-text'));
  await t.context.close();

  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
