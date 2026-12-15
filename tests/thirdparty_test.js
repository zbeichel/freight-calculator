// tests/thirdparty_test.js — Google's scripts load without slowing the pages down:
// the AdSense library loads only when there is an ad to show (real slot IDs, a
// visitor who isn't Pro) and only after the page has loaded, while the
// verification meta tag and ads.txt stay; the Google Ads tag (gtag.js) queues
// right away but loads on the first tap/click/key/scroll or a few seconds after
// load (at once for ad clicks and visitors back from checkout), and so does the site's
// analytics tag (the Tag Manager container site.js starts on every page), which also
// never loads while the address holds a sign-in or invite token. In a real browser
// (needs Playwright with Chromium); Google's scripts are replaced by stubs.
// Run from the repository root:
//   node tests/thirdparty_test.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
let failures = 0;
// Somewhere to click or tap that isn't a link or a control: the hero's subtitle.
const quietSpot = async (page) => { const b = await page.locator('p.hero-sub').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const check = (label, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail && !cond ? '  — ' + detail : ''}`); if (!cond) failures++; };

const GTM = 'GTM-54JQ6TPP';   // the Tag Manager container that carries the site's analytics (site.js)
const PAGES = ['index', '404', 'about', 'api', 'bulk', 'carriers', 'customers', 'deadhead-miles', 'freight-class', 'freight-seasons', 'fuel-surcharge', 'guides', 'how-rates-work', 'lanes',
  'load-to-truck-ratio', 'market-news', 'multistop', 'privacy', 'profile', 'rates', 'signup', 'terms', 'transit-time'];
const PUB = 'ca-pub-5621259704181475';

function serve(realSlots) {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'index.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    let body = fs.readFileSync(file);
    // "After approval" copy of ads.js: real slot IDs in its CONFIG.
    if (realSlots && p === '/ads.js') body = body.toString('utf8').replace(/'XXXXXXXXXX'/g, "'1234567890'");
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

// pro: a subscriber this browser knows about. signedIn 'free' / 'unknown': signed in with no
// plan / with nothing known here yet (verify-pro then answers `verify`).
async function open(browser, url, { wide = false, phone = false, pro = false, signedIn = null, verify = null } = {}) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: wide ? 1700 : 1280, height: 900 } });
  const log = { gtag: [], gtm: [], adsense: [] };
  let page = null;
  await context.addInitScript(([isPro, signed]) => {
    window.__t0 = Date.now();
    if ((!isPro && !signed) || localStorage.getItem('__seeded')) return;
    localStorage.setItem('__seeded', '1');
    localStorage.setItem('sb-xgrmbhmgcsbnazupfybd-auth-token', JSON.stringify({ access_token: 'tok', refresh_token: 'r',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'sam@example.com' } }));
    if (isPro) localStorage.setItem('qfc_pro_status', JSON.stringify({ isActive: true, userId: 'user-1', cachedAt: Date.now() }));
    else if (signed === 'free') localStorage.setItem('qfc_pro_status', JSON.stringify({ isActive: false, userId: 'user-1', cachedAt: Date.now() }));
  }, [pro, signedIn]);
  await context.route('**/*', async (route) => {
    const u = route.request().url();
    const js = (body) => route.fulfill({ status: 200, contentType: 'text/javascript', body });
    if (u.startsWith(url.replace(/\/[^/]*$/, '')) && !u.includes('/.netlify/functions/')) return route.continue();
    if (u.includes('googletagmanager.com/gtag/js')) {
      log.gtag.push({ url: u, at: Date.now() });
      return js('window.__gtagRan = (window.__gtagRan || 0) + 1; window.__gtagQueue = (window.dataLayer || []).map(function(a){ return Array.prototype.slice.call(a); });');
    }
    if (u.includes('googletagmanager.com/gtm.js')) {
      log.gtm.push({ url: u, at: Date.now(), page: page ? page.url() : '' });
      return js('window.__gtmRan = (window.__gtmRan || 0) + 1; window.__gtmQueue = (window.dataLayer || []).map(function(a){ return Array.prototype.slice.call(a); });');
    }
    if (u.includes('pagead2.googlesyndication.com')) {
      log.adsense.push({ url: u, at: Date.now() });
      return js('window.__adsQueued = (window.adsbygoogle || []).length;');
    }
    if (u.includes('/.netlify/functions/verify-pro')) {
      log.verify = (log.verify || 0) + 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(verify || { active: pro, plan: 'plus', paid: true }) });
    }
    if (u.includes('/.netlify/functions/') || u.includes('supabase.co')) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    return route.abort();
  });
  page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url, { waitUntil: 'load' });
  const loadAt = await page.evaluate(() => window.__t0 + performance.getEntriesByType('navigation')[0].loadEventStart);
  return { context, page, errors, log, loadAt };
}

(async () => {
  // ── The pages themselves ───────────────────────────────────────────────────
  console.log('\n=== Pages ===');
  for (const name of PAGES) {
    const html = fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8');
    check(`${name}.html: no AdSense loader in the page`, !/<script[^>]+adsbygoogle\.js/.test(html));
    check(`${name}.html: keeps the AdSense verification tag`, html.includes(`<meta name="google-adsense-account" content="${PUB}">`));
  }
  check('ads.txt still authorizes Google', fs.readFileSync(path.join(ROOT, 'ads.txt'), 'utf8').includes(PUB.replace('ca-', '')));
  // Ads are for the pages someone without a plan can use; the rest don't load ads.js
  const AD_PAGES = ['index', 'rates', 'market-news', 'carriers', 'how-rates-work', 'freight-class', 'fuel-surcharge', 'deadhead-miles', 'load-to-truck-ratio', 'transit-time', 'freight-seasons'];
  for (const name of PAGES) {
    const has = /<script src="\/ads\.js" defer><\/script>/.test(fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8'));
    if (AD_PAGES.includes(name)) check(`${name}.html: loads ads.js`, has);
    else check(`${name}.html: no ads`, !has);
  }
  const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  // The analytics tag is one copy, in site.js, which every page loads in <head>
  const siteJs = fs.readFileSync(path.join(ROOT, 'site.js'), 'utf8');
  check(`site.js starts the Google tag ${GTM}: the queue, gtag('js'), and gtm.js for the container`, siteJs.includes(`var GTM_ID = '${GTM}';`)
    && siteJs.includes("window.gtag('js', new Date());") && siteJs.includes("s.src = 'https://www.googletagmanager.com/gtm.js?id=' + GTM_ID;"));
  for (const name of PAGES) {
    const html = fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8');
    check(`${name}.html: loads site.js in <head> (so it has the tag), with no second copy of the tag in the page`,
      html.indexOf('<script src="/site.js"></script>') > 0 && html.indexOf('<script src="/site.js"></script>') < html.indexOf('</head>')
      && !/googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]+/.test(html));
  }
  const privacy = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
  check('privacy.html says the site uses Google Analytics through Tag Manager, and how to opt out', privacy.includes('<strong>Google Analytics and Google Tag Manager</strong>')
    && privacy.includes('We use Google Analytics, loaded through Google Tag Manager') && privacy.includes('https://tools.google.com/dlpage/gaoptout'));
  check('index.html: no gtag.js <script src> in the page', !/<script[^>]+src="https:\/\/www\.googletagmanager\.com\/gtag\/js/.test(index));
  check('index.html: the gtag() queue is still set up in <head>',
    index.indexOf("gtag('config', 'AW-18077158957')") > 0 && index.indexOf("gtag('config', 'AW-18077158957')") < index.indexOf('</head>'));

  const server = await serve(false);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  // ── Google Ads tag ─────────────────────────────────────────────────────────
  console.log('\n=== Google Ads tag: no interaction ===');
  let t = await open(browser, base + '/');
  check('not requested by the time the page has loaded', t.log.gtag.length === 0);
  const queued = await t.page.evaluate(() => (window.dataLayer || []).map((a) => Array.prototype.slice.call(a)[0]));
  check('js and config are queued right away, js once (site.js starts the queue for both tags)', queued.filter((c) => c === 'js').length === 1 && queued.indexOf('js') < queued.indexOf('config'), JSON.stringify(queued));
  await t.page.waitForTimeout(1500);
  check('still not requested 1.5 s after load', t.log.gtag.length === 0);
  await t.page.waitForFunction(() => window.__gtagRan === 1, null, { timeout: 6000 }).catch(() => {});
  check('loads a few seconds after load', t.log.gtag.length === 1, `${t.log.gtag.length} requests`);
  if (t.log.gtag.length) {
    const after = t.log.gtag[0].at - t.loadAt;
    check('…about 3.5 s after load', after >= 3000 && after < 6000, `${after} ms`);
    check('requests the AW-18077158957 tag', t.log.gtag[0].url.includes('id=AW-18077158957'));
  }
  const seen = await t.page.evaluate(() => (window.__gtagQueue || []).map((a) => a[0] + (a[1] && typeof a[1] === 'string' ? ':' + a[1] : '')));
  check('the tag finds the queued js + config commands', seen.includes('js') && seen.includes('config:AW-18077158957'), JSON.stringify(seen));
  await t.page.mouse.click(...(await quietSpot(t.page)));
  await t.page.keyboard.press('Tab');
  await t.page.mouse.wheel(0, 400);
  await t.page.waitForTimeout(300);
  check('still on the calculator page', new URL(t.page.url()).pathname === '/', t.page.url());
  check('loads only once', t.log.gtag.length === 1 && (await t.page.evaluate(() => window.__gtagRan)) === 1);
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  for (const [label, act] of [
    ['a click', async (p) => p.mouse.click(...(await quietSpot(p)))],
    ['a key', (p) => p.keyboard.press('Tab')],
    ['a scroll', (p) => p.mouse.wheel(0, 500)],
  ]) {
    console.log(`\n=== Google Ads tag: ${label} ===`);
    t = await open(browser, base + '/');
    await t.page.waitForTimeout(300);
    const at = Date.now();
    await act(t.page);
    await t.page.waitForFunction(() => window.__gtagRan === 1, null, { timeout: 3000 }).catch(() => {});
    check(`${label} loads it right away`, t.log.gtag.length === 1 && t.log.gtag[0].at - at < 1500, t.log.gtag.length ? `${t.log.gtag[0].at - at} ms` : 'not loaded');
    await t.page.waitForTimeout(4000);
    check('…and only once (the timer does not load it again)', t.log.gtag.length === 1, `${t.log.gtag.length} requests`);
    await t.context.close();
  }

  console.log('\n=== Google Ads tag: a phone tap ===');
  t = await open(browser, base + '/', { phone: true });
  await t.page.waitForTimeout(300);
  let at = Date.now();
  await t.page.touchscreen.tap(...(await quietSpot(t.page)));
  await t.page.waitForFunction(() => window.__gtagRan === 1, null, { timeout: 3000 }).catch(() => {});
  check('a tap loads it right away', t.log.gtag.length === 1 && t.log.gtag[0].at - at < 1500, t.log.gtag.length ? `${t.log.gtag[0].at - at} ms` : 'not loaded');
  await t.context.close();

  for (const q of ['?gclid=test123', '?gbraid=abc', '?checkout=success']) {
    console.log(`\n=== Google Ads tag: ${q} ===`);
    t = await open(browser, base + '/' + q);
    await t.page.waitForFunction(() => window.__gtagRan === 1, null, { timeout: 3000 }).catch(() => {});
    check(`${q}: loads as soon as the page has loaded`, t.log.gtag.length === 1 && t.log.gtag[0].at - t.loadAt < 1500,
      t.log.gtag.length ? `${t.log.gtag[0].at - t.loadAt} ms after load` : 'not loaded');
    check(`${q}: not before load`, t.log.gtag.length === 1 && t.log.gtag[0].at >= t.loadAt - 50);
    await t.context.close();
  }

  // ── The site's Google tag (Tag Manager container, analytics) ─────────────
  console.log('\n=== Google tag for analytics: the calculator ===');
  t = await open(browser, base + '/');
  check('not requested by the time the page has loaded, or 1.5 s after', t.log.gtm.length === 0 && (await t.page.waitForTimeout(1500), t.log.gtm.length === 0));
  await t.page.waitForFunction(() => window.__gtmRan === 1 && window.__gtagRan === 1, null, { timeout: 6000 }).catch(() => {});
  check(`loads about 3.5 s after load, asking for ${GTM}`, t.log.gtm.length === 1 && t.log.gtm[0].url.endsWith('/gtm.js?id=' + GTM)
    && t.log.gtm[0].at - t.loadAt >= 3000 && t.log.gtm[0].at - t.loadAt < 6000, t.log.gtm.length ? `${t.log.gtm[0].at - t.loadAt} ms, ${t.log.gtm[0].url}` : 'not loaded');
  const gq = await t.page.evaluate(() => (window.__gtmQueue || []).map((a) => a[0] + (a[1] instanceof Date ? ':date' : '')));
  check('it finds the js command with the time the page was opened', gq[0] === 'js:date', JSON.stringify(gq));
  check('the Google Ads tag still loads beside it, once each', t.log.gtag.length === 1 && t.log.gtag[0].url.includes('id=AW-18077158957'));
  await t.page.mouse.wheel(0, 400);
  await t.page.keyboard.press('Tab');
  await t.page.waitForTimeout(300);
  check('loads only once', t.log.gtm.length === 1 && (await t.page.evaluate(() => window.__gtmRan)) === 1);
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  console.log('\n=== Google tag for analytics: the other pages ===');
  for (const [url, opts] of [['/about.html', {}], ['/rates.html', {}], ['/market-news.html', {}], ['/signup.html', {}], ['/profile.html', { pro: true }], ['/404.html', {}]]) {
    t = await open(browser, base + url, opts);
    await t.page.waitForTimeout(200);
    const before = t.log.gtm.length;
    at = Date.now();
    await t.page.keyboard.press('Shift');
    await t.page.waitForFunction(() => window.__gtmRan === 1, null, { timeout: 3000 }).catch(() => {});
    check(`${url}: a key press loads it right away, and not before`, before === 0 && t.log.gtm.length === 1 && t.log.gtm[0].at - at < 1500 && t.log.gtm[0].url.endsWith('id=' + GTM),
      `${before} before, ${t.log.gtm.length} after`);
    check(`${url}: no Google Ads tag here (that one is the calculator’s)`, t.log.gtag.length === 0);
    await t.context.close();
  }
  t = await open(browser, base + '/about.html?gclid=test123');
  await t.page.waitForFunction(() => window.__gtmRan === 1, null, { timeout: 3000 }).catch(() => {});
  check('a visit from an ad click: loads as soon as the page has loaded', t.log.gtm.length === 1 && t.log.gtm[0].at - t.loadAt < 1500 && t.log.gtm[0].at >= t.loadAt - 50);
  await t.context.close();

  // Analytics records the page's address, so no tag while a token is in it
  console.log('\n=== Google tag for analytics: never with a token in the address ===');
  for (const tail of ['#access_token=abc.def&refresh_token=xyz&type=recovery', '?team_invite=' + 'a'.repeat(43), '?code=abc123']) {
    t = await open(browser, base + '/about.html' + tail);
    await t.page.keyboard.press('Shift');
    await t.page.mouse.wheel(0, 300);
    await t.page.waitForTimeout(4600);
    check(`${tail.slice(0, 14)}…: not loaded, on a key press, a scroll or the timer`, t.log.gtm.length === 0, t.log.gtm.map((r) => r.page).join(' | '));
    await t.page.evaluate(() => history.replaceState({}, '', location.pathname));
    await t.page.waitForFunction(() => window.__gtmRan === 1, null, { timeout: 3000 }).catch(() => {});
    check('…and loads within a second or so of the page clearing it', t.log.gtm.length === 1 && !/token|invite|code=/.test(t.log.gtm[0].page), t.log.gtm.map((r) => r.page).join(' | '));
    await t.context.close();
  }

  // ── AdSense ────────────────────────────────────────────────────────────────
  console.log('\n=== AdSense: no slot IDs yet ===');
  for (const opts of [{ wide: true }, { phone: true }]) {
    t = await open(browser, base + '/', opts);
    await t.page.mouse.click(...(await quietSpot(t.page))).catch(() => {});
    await t.page.waitForTimeout(4500);
    check(`${opts.wide ? 'wide window' : 'phone'}: the AdSense library is never requested`, t.log.adsense.length === 0, `${t.log.adsense.length} requests`);
    check(`${opts.wide ? 'wide window' : 'phone'}: the ad units stay hidden`,
      await t.page.evaluate(() => ['ad-left', 'ad-right', 'ad-bottom'].every((id) => getComputedStyle(document.getElementById(id)).display === 'none')));
    check('no page errors', t.errors.length === 0, t.errors.join(' | '));
    await t.context.close();
  }
  server.close();

  const live = await serve(true);
  const liveBase = `http://127.0.0.1:${live.address().port}`;
  console.log('\n=== AdSense: real slot IDs, wide window ===');
  t = await open(browser, liveBase + '/', { wide: true });
  await t.page.waitForFunction(() => window.__adsQueued !== undefined, null, { timeout: 3000 }).catch(() => {});
  check('the library is requested once', t.log.adsense.length === 1, `${t.log.adsense.length} requests`);
  if (t.log.adsense.length) {
    check('…after the page has loaded', t.log.adsense[0].at >= t.loadAt - 50, `${t.log.adsense[0].at - t.loadAt} ms after load`);
    check('…with the publisher ID', t.log.adsense[0].url.endsWith('adsbygoogle.js?client=' + encodeURIComponent(PUB)));
  }
  check('all three units are queued for an ad', (await t.page.evaluate(() => window.__adsQueued)) === 3, String(await t.page.evaluate(() => window.__adsQueued)));
  const units = await t.page.evaluate(() => ['ad-left', 'ad-right', 'ad-bottom'].map((id) => {
    const el = document.getElementById(id); const ins = el.querySelector('ins.adsbygoogle');
    return getComputedStyle(el).display !== 'none' && ins.getAttribute('data-ad-slot') === '1234567890' && ins.getAttribute('data-ad-client') === 'ca-pub-5621259704181475';
  }));
  check('the rails and the banner are shown with their slot IDs', units.every(Boolean), JSON.stringify(units));
  await t.page.setViewportSize({ width: 1200, height: 900 });
  await t.page.setViewportSize({ width: 1700, height: 900 });
  await t.page.waitForTimeout(600);
  check('resizing does not load it again', t.log.adsense.length === 1);
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  console.log('\n=== AdSense: real slot IDs, phone ===');
  t = await open(browser, liveBase + '/', { phone: true });
  await t.page.waitForFunction(() => window.__adsQueued !== undefined, null, { timeout: 3000 }).catch(() => {});
  check('the library is requested once, after load', t.log.adsense.length === 1 && t.log.adsense[0].at >= t.loadAt - 50);
  check('just the bottom banner is queued', (await t.page.evaluate(() => window.__adsQueued)) === 1);
  await t.context.close();

  console.log('\n=== AdSense: real slot IDs, Pro visitor ===');
  t = await open(browser, liveBase + '/', { wide: true, pro: true });
  await t.page.waitForTimeout(2500);
  check('a Pro visitor never downloads the library', t.log.adsense.length === 0, `${t.log.adsense.length} requests`);
  check('…and sees no ad units', await t.page.evaluate(() => ['ad-left', 'ad-right', 'ad-bottom'].every((id) => getComputedStyle(document.getElementById(id)).display === 'none')));
  await t.context.close();

  console.log('\n=== AdSense: the other public pages ===');
  for (const pg of ['/rates.html', '/market-news.html', '/carriers.html']) {
    t = await open(browser, liveBase + pg);
    await t.page.waitForFunction(() => window.__adsQueued !== undefined, null, { timeout: 3000 }).catch(() => {});
    const b = await t.page.evaluate(() => {
      const el = document.getElementById('ad-bottom'); if (!el) return null;
      const ins = el.querySelector('ins.adsbygoogle'); const foot = document.querySelector('.qf-footer');
      return { shown: getComputedStyle(el).display !== 'none', slot: ins.getAttribute('data-ad-slot'), count: document.querySelectorAll('.ad-unit').length,
        aboveFooter: el.nextElementSibling === foot, label: el.querySelector('.ad-label').textContent, fits: document.documentElement.scrollWidth <= innerWidth };
    });
    check(`${pg}: one banner, labelled "Advertisement", just above the footer`, !!b && b.shown && b.slot === '1234567890' && b.count === 1 && b.aboveFooter && b.label === 'Advertisement' && b.fits, JSON.stringify(b));
    check(`${pg}: the library is requested once, after load`, t.log.adsense.length === 1 && t.log.adsense[0].at >= t.loadAt - 50, `${t.log.adsense.length} requests`);
    check(`${pg}: no page errors`, t.errors.length === 0, t.errors.join(' | '));
    await t.context.close();
  }
  const hidden = (pg) => pg.evaluate(() => [...document.querySelectorAll('.ad-unit')].every((e) => getComputedStyle(e).display === 'none'));
  t = await open(browser, liveBase + '/rates.html', { pro: true });
  await t.page.waitForTimeout(2000);
  check('Market Rates, a subscriber: no banner, and the library is never downloaded', t.log.adsense.length === 0 && await hidden(t.page), `${t.log.adsense.length} requests`);
  await t.context.close();
  t = await open(browser, liveBase + '/rates.html', { signedIn: 'free' });
  await t.page.waitForFunction(() => window.__adsQueued !== undefined, null, { timeout: 3000 }).catch(() => {});
  check('…signed in without a plan: the banner shows', t.log.adsense.length === 1 && !(await hidden(t.page)));
  await t.context.close();

  console.log('\n=== AdSense: signed in, plan not known in this browser yet ===');
  const FULL = (active) => ({ active, plan: 'plus', paid: active, unlimitedUntilRenewal: false });
  t = await open(browser, liveBase + '/rates.html', { signedIn: 'unknown', verify: FULL(true) });
  await t.page.waitForTimeout(2500);
  check('a subscriber on a new device: asked once (verify-pro), and no ad is ever requested', t.log.verify >= 1 && t.log.adsense.length === 0 && await hidden(t.page),
    `${t.log.verify} verify, ${t.log.adsense.length} ad requests`);
  await t.context.close();
  t = await open(browser, liveBase + '/rates.html', { signedIn: 'unknown', verify: FULL(false) });
  await t.page.waitForFunction(() => window.__adsQueued !== undefined, null, { timeout: 4000 }).catch(() => {});
  check('an account without a plan: the banner shows once that is known', t.log.adsense.length === 1 && !(await hidden(t.page)), `${t.log.adsense.length} ad requests`);
  await t.context.close();

  console.log('\n=== AdSense: Google has no ad for the banner ===');
  t = await open(browser, liveBase + '/rates.html');
  await t.page.waitForFunction(() => window.__adsQueued !== undefined, null, { timeout: 3000 }).catch(() => {});
  await t.page.evaluate(() => document.querySelector('#ad-bottom ins').setAttribute('data-ad-status', 'unfilled'));
  check('the banner and its "Advertisement" label disappear', await hidden(t.page));
  await t.context.close();

  live.close();
  await browser.close();
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
