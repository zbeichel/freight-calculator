// tests/pdf_test.js — the Modern / Classic quote PDFs (calculator, quote log,
// multi-stop and bulk), custom colors, white-label and their Profile settings,
// in a real browser (needs Playwright with Chromium). Network calls
// other than this site are stubbed. Run from the repository root:
//   node tests/pdf_test.js [folder for screenshots and a sample PDF]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const os = require('os');
const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'qfc-pdf-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
let failures = 0;
const check = (label, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail && !cond ? '  — ' + detail : ''}`); if (!cond) failures++; };

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'index.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const PROFILE = { companyName: 'Keystone Produce Logistics', contactName: 'Sam Rivera', phone: '(717) 555-0142',
  email: 'quotes@keystone.example', mcNumber: '123456', dotNumber: '7654321', footerText: 'Licensed Freight Broker',
  quotePrefix: 'KPL', quoteStart: 2041, colorScheme: 'midnight' };

async function setup(browser, base, profileOverrides, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  const supa = { row: opts.row || null, patches: [], bumps: [] };
  await context.addInitScript(([profile, signedIn]) => {
    if (localStorage.getItem('__seeded')) return;
    localStorage.setItem('__seeded', '1');
    if (profile) localStorage.setItem('qfc_pro_profile', JSON.stringify(profile));
    if (signedIn) {
      localStorage.setItem('sb-xgrmbhmgcsbnazupfybd-auth-token', JSON.stringify({ access_token: 'tok', refresh_token: 'r',
        expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'sam@example.com' } }));
    }
  }, [opts.noProfile ? null : { ...PROFILE, ...profileOverrides }, !!opts.signedIn]);
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    const json = (b) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
    if (url.startsWith('blob:') || (url.startsWith(base) && !url.includes('/.netlify/functions/'))) return route.continue();
    if (url.includes('/rest/v1/rpc/my_account')) return json({ row: supa.row || null, team: null });
    if (url.includes('/rest/v1/pro_users')) {
      if (route.request().method() === 'PATCH') { supa.patches.push(JSON.parse(route.request().postData())); return route.fulfill({ status: 204, body: '' }); }
      return json(supa.row ? [supa.row] : []);
    }
    if (url.includes('/rest/v1/rpc/bump_quote_counter')) {
      supa.bumps.push({ next: JSON.parse(route.request().postData()).p_next, auth: route.request().headers()['authorization'] || '' });
      if (opts.bumpReturns) return json(opts.bumpReturns);   // the account's counter afterwards
      return route.fulfill({ status: 204, body: '' });
    }
    if (url.includes('/.netlify/functions/verify-pro')) return json({ active: true, plan: (supa.row && supa.row.plan) || 'pro', paid: true, unlimitedUntilRenewal: false });
    if (url.includes('/.netlify/functions/')) return json({});
    if (url.includes('supabase.co')) return json([]);
    if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors, supa };
}

// Fills the calculator and returns the PDF tab it opens.
async function calculatorPDF(t, opts = {}) {
  await t.page.evaluate((o) => {
    const set = (id, v) => { document.getElementById(id).value = v; };
    set('origin', 'Hastings, FL'); set('dest', 'Lancaster, PA'); set('miles', 1042); set('weight', 42000);
    set('trailer', o.trailer || 'reefer'); set('commodity', 'food'); set('margin', 15);
    set('pickup', '2026-11-16'); set('delivery', '2026-11-18');
    set('load-notes', o.notes || 'Keep at 34°F. <b>Appointment</b> required at delivery.');
    applyRegionalRates();
    document.getElementById('diesel-enabled').checked = !!o.diesel;
    if (o.diesel) set('diesel-price', 3.85);
    calc(); calcTransit();
  }, opts);
  const [tab] = await Promise.all([t.context.waitForEvent('page'), t.page.evaluate(() => generateQuotePDF())]);
  await tab.waitForLoadState('load');
  await tab.waitForTimeout(400);
  return tab;
}

// Prints a PDF tab as the browser's print dialog would (Letter, the page's own @page margins) and
// reads it back with poppler: page count, each page's text, and how far down page 2 the first
// dark ink is, in inches. Without poppler installed, returns null.
const { execFileSync } = require('child_process');
const HAVE_POPPLER = (() => { try { execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' }); return true; } catch (e) { return e.code !== 'ENOENT'; } })();
async function printed(tab, name) {
  if (!HAVE_POPPLER) return null;
  const file = path.join(SHOTS, name + '.pdf');
  await tab.emulateMedia({ media: 'print' });
  await tab.pdf({ path: file, format: 'Letter', printBackground: true, preferCSSPageSize: true });
  const pages = Number((execFileSync('pdfinfo', [file]).toString().match(/Pages:\s+(\d+)/) || [])[1] || 0);
  const pageText = (n) => execFileSync('pdftotext', ['-f', String(n), '-l', String(n), '-layout', file, '-']).toString();
  let top2 = null;
  if (pages >= 2) {
    const out = path.join(SHOTS, name + '-page2');
    execFileSync('pdftoppm', ['-f', '2', '-l', '2', '-r', '50', '-gray', '-singlefile', file, out]);
    const buf = fs.readFileSync(out + '.pgm');
    const m = buf.toString('latin1', 0, 64).match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
    const w = +m[1], h = +m[2], off = m[0].length;
    for (let y = 0; y < h && top2 === null; y++) for (let x = 0; x < w; x++) if (buf[off + y * w + x] < 150) { top2 = y / 50; break; }
  }
  return { pages, pageText, top2 };
}
const LONG_NOTES = Array.from({ length: 26 }, (_, i) => `Line ${String(i + 1).padStart(2, '0')}: dock appointment, lumper receipt and temperature log required.`).join('\n');
// The page (1-based) whose text includes `re`, or 0.
const pageWith = (pr, re) => { for (let n = 1; n <= pr.pages; n++) if (re.test(pr.pageText(n))) return n; return 0; };

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  console.log('\n=== Modern PDF from the calculator (default) ===');
  let t = await setup(browser, base, {});
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  let tab = await calculatorPDF(t, { diesel: true });
  let text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  const shownQuote = await t.page.textContent('#r-quote');
  check('Modern by default: "Freight Quote", not "Rate Confirmation"', text.includes('Freight Quote') && !text.includes('Rate Confirmation'));
  check('quote number KPL-YYYYMMDD-2041 and counter advanced', /KPL-\d{8}-2041/.test(text)
    && (await t.page.evaluate(() => JSON.parse(localStorage.getItem('qfc_pro_profile')).quoteStart)) === 2042);
  check('signed out: no account counter to update', t.supa.bumps.length === 0, JSON.stringify(t.supa.bumps));
  check('company, contact strip, MC/DOT', text.includes('Keystone Produce Logistics') && text.includes('(717) 555-0142') && text.includes('MC# 123456') && text.includes('DOT# 7654321'));
  check('lane, dates, miles, equipment, weight, commodity, transit', text.includes('Hastings, FL') && text.includes('Lancaster, PA')
    && text.includes('1,042 mi') && text.includes('Reefer') && text.includes('42,000 lbs') && text.includes('Food / Perishable') && text.includes('2 days'));
  check('all-in rate matches the calculator', text.includes(shownQuote), `${shownQuote}`);
  const lines = await tab.$$eval('.line-item', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  const amounts = lines.map((l) => Number(l.replace(/[^0-9]/g, '')));
  check('breakdown: linehaul + fuel add up to the total', lines.length === 2 && /^Linehaul/.test(lines[0]) && /^Fuel surcharge/.test(lines[1])
    && amounts[0] + amounts[1] === Number(shownQuote.replace(/[^0-9]/g, '')), JSON.stringify(lines));
  check('valid-until time and signature lines', text.includes('Valid until') && text.includes('Accepted by') && text.includes('Authorized by — Sam Rivera'));
  check('notes shown as text (no HTML from notes)', text.includes('<b>Appointment</b>') && !(await tab.$('.notes-text b')));
  await tab.screenshot({ path: path.join(SHOTS, 'modern_screen.png'), fullPage: true });
  await tab.pdf({ path: path.join(SHOTS, 'modern.pdf'), format: 'Letter', printBackground: true });
  await tab.emulateMedia({ media: 'print' });
  const pageCount = await tab.evaluate(() => Math.ceil(document.querySelector('.doc').getBoundingClientRect().height / 1056));
  check('prints on one Letter page', pageCount === 1, String(pageCount));
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));

  console.log('\n=== Modern without fuel: no breakdown ===');
  tab = await calculatorPDF(t, { diesel: false });
  check('no fuel or extra days → just the all-in rate', (await tab.$$('.line-item')).length === 0
    && (await tab.textContent('.terms')).includes('includes linehaul and fuel'));
  await t.context.close();

  console.log('\n=== Breakdown turned off ===');
  t = await setup(browser, base, { pdfBreakdown: false });
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  tab = await calculatorPDF(t, { diesel: true });
  check('pdfBreakdown false → no line items', (await tab.$$('.line-item')).length === 0);
  await t.context.close();

  console.log('\n=== Classic PDF (kept for anyone who chooses it) ===');
  t = await setup(browser, base, { pdfStyle: 'classic' });
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  tab = await calculatorPDF(t, { diesel: true });
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('Classic: the original "Rate Confirmation" template', text.includes('Rate Confirmation') && text.includes('Total Quote to Customer') && !text.includes('Freight Quote'));
  await tab.screenshot({ path: path.join(SHOTS, 'classic_screen.png'), fullPage: true });
  // The QuickFreightCalc logo (site.js QFCNav.logoImg) where the old truck emoji was
  const qfcLogos = (tb) => tb.evaluate(() => [...document.images].filter((i) => i.src.startsWith('data:image/svg+xml')).map((i) => i.complete && i.naturalWidth > 0));
  let lg = await qfcLogos(tab);
  check('Classic: the new logo at the top (no logo uploaded), drawn; no truck emoji', lg.length === 1 && lg[0] && !(await tab.content()).includes('\u{1F69B}'), JSON.stringify(lg));

  console.log('\n=== Quote log PDF ===');
  const logPDF = async (pg, ctx) => {
    const [tb] = await Promise.all([ctx.waitForEvent('page'), pg.evaluate(() => {
      quoteLog.push({ id: 99, orig: 'Chicago, IL', dest: 'Dallas, TX', miles: 925, quote: 2875, rpm: '3.11', trailer: 'van',
        commodity: 'Standard Freight', weight: '38000', pickup: 'Tue, Nov 17', delivery: 'Thu, Nov 19', notes: 'Logged quote' });
      generateQuotePDFFromLog(99);
    })]);
    await tb.waitForLoadState('load');
    return (await tb.textContent('body')).replace(/\s+/g, ' ');
  };
  text = await logPDF(t.page, t.context);
  check('quote log, Classic chosen → Classic (no truck emoji)', text.includes('Rate Confirmation') && !text.includes('\u{1F69B}'));
  await t.context.close();
  t = await setup(browser, base, {});
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof quoteLog !== 'undefined' && window.QFCQuotePDF);
  text = await logPDF(t.page, t.context);
  check('quote log, default → Modern with the logged numbers', text.includes('Freight Quote') && text.includes('Chicago, IL') && text.includes('$2,875')
    && text.includes('$3.11') && text.includes('925 mi') && text.includes('38,000 lbs'));
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  console.log('\n=== Profile: style, breakdown, hide logo, preview, save, load ===');
  t = await setup(browser, base, {}, { signedIn: true, row: { id: 'user-1', is_active: true, plan: 'pro', stripe_customer_id: 'cus_1',
    company_name: 'Keystone Produce Logistics', contact_name: 'Sam Rivera', color_scheme: 'ocean', pdf_style: 'classic', pdf_breakdown: false, hide_logo: true } });
  await t.page.goto(base + '/profile.html'); await t.page.waitForTimeout(1800);
  check('loads saved settings: Classic, breakdown off, hide logo on', await t.page.isChecked('input[name="pdf-style"][value="classic"]')
    && !(await t.page.isChecked('#pdf-breakdown')) && await t.page.isChecked('#hide-logo'));
  check('Classic: sample button and breakdown option hidden, preview says Rate Confirmation',
    !(await t.page.isVisible('#pdf-sample-btn')) && !(await t.page.isVisible('#pdf-breakdown-wrap'))
    && (await t.page.textContent('#preview-title')) === 'Rate Confirmation');
  await t.page.click('input[name="pdf-style"][value="modern"]');
  await t.page.waitForTimeout(500);
  check('Modern: preview switches to the white letterhead', (await t.page.textContent('#preview-title')) === 'Freight Quote'
    && (await t.page.$eval('#preview-header', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(255, 255, 255)');
  await t.page.locator('.section-card:has(#pdf-sample-btn)').screenshot({ path: path.join(SHOTS, 'profile_style.png') });
  const [sample] = await Promise.all([t.context.waitForEvent('page'), t.page.click('#pdf-sample-btn')]);
  await sample.waitForLoadState('load');
  const sampleText = await sample.textContent('body');
  check('sample quote opens with your company and the ocean colors', sampleText.includes('Keystone Produce Logistics') && sampleText.includes('Hastings, FL')
    && (await sample.$eval('.rule', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(8, 145, 178)');
  check('sample doesn\'t use up a quote number', (await t.page.evaluate(() => JSON.parse(localStorage.getItem('qfc_pro_profile') || '{}').quoteStart)) === 2041);
  await t.page.check('#pdf-breakdown');
  await t.page.click('.save-btn'); await t.page.waitForTimeout(800);
  const patch = t.supa.patches.at(-1) || {};
  check('save sends style, breakdown and hide logo to the account', patch.pdf_style === 'modern' && patch.pdf_breakdown === true && patch.hide_logo === true, JSON.stringify(patch));
  const local = await t.page.evaluate(() => JSON.parse(localStorage.getItem('qfc_pro_profile')));
  check('and keeps them in this browser for the PDFs', local.pdfStyle === 'modern' && local.pdfBreakdown === true && local.hideLogo === true);
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  console.log('\n=== Calculator: account settings reach the PDFs, quote counter never goes back ===');
  t = await setup(browser, base, { quoteStart: 2050, hideLogo: false }, { signedIn: true, row: { id: 'user-1', is_active: true, plan: 'pro',
    company_name: 'Keystone Produce Logistics', quote_prefix: 'KPL', quote_counter: 2041, color_scheme: 'midnight', pdf_style: 'classic', pdf_breakdown: true, hide_logo: true,
    email: 'sam@example.com', contact_email: 'quotes@keystone.example' } });
  await t.page.goto(base + '/index.html'); await t.page.waitForTimeout(2000);
  const synced = await t.page.evaluate(() => JSON.parse(localStorage.getItem('qfc_pro_profile')));
  check('sync keeps the higher counter (2050, not 2041)', synced.quoteStart === 2050, String(synced.quoteStart));
  check('sync brings Classic + hide logo from the account', synced.pdfStyle === 'classic' && synced.hideLogo === true);
  check('the email on quotes comes from the account (contact_email), not the sign-in email', synced.email === 'quotes@keystone.example', String(synced.email));
  tab = await calculatorPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  await t.page.waitForTimeout(300);
  check('signed in: the PDF is numbered 2050 and the account’s counter moves to 2051', /KPL-\d{8}-2050/.test(text)
    && JSON.stringify(t.supa.bumps) === JSON.stringify([{ next: 2051, auth: 'Bearer tok' }]), JSON.stringify(t.supa.bumps));
  check('…and the PDF prints the quote email', text.includes('quotes@keystone.example') && !text.includes('sam@example.com'));
  await t.context.close();

  // ── Multi-stop ──────────────────────────────────────────────────────────
  const multiStopPDF = async (t) => {
    await t.page.goto(base + '/multistop.html');
    await t.page.waitForFunction(() => typeof calcTotal === 'function' && window.QFCQuotePDF);
    await t.page.waitForTimeout(800);
    await t.page.evaluate(() => {
      stops = [
        { id: 1, type: 'pickup', location: 'Hastings, FL', miles: 0, weight: '20000', date: '2026-11-16' },
        { id: 2, type: 'pickup', location: 'Palatka, FL', miles: 0, weight: '18000', date: '2026-11-16' },
        { id: 3, type: 'delivery', location: 'Lancaster, PA', miles: 0, weight: '', date: '2026-11-18' },
        { id: 4, type: 'delivery', location: 'Allentown, PA', miles: 0, weight: '', date: '2026-11-18' },
      ];
      stopIdCounter = 4;
      legMiles = { 1: 25, 2: 1010, 3: 80 };
      document.getElementById('ms-diesel-enabled').checked = true;
      document.getElementById('ms-diesel-price').value = 3.85;
      document.getElementById('ms-load-notes').value = 'Two pickups, two drops.';
      calcTotal();
    });
    const [tb] = await Promise.all([t.context.waitForEvent('page'), t.page.evaluate(() => generateMultiStopPDF())]);
    await tb.waitForLoadState('load');
    await tb.waitForTimeout(300);
    return tb;
  };

  console.log('\n=== Multi-stop: Modern ===');
  t = await setup(browser, base, {}, { signedIn: true });
  tab = await multiStopPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  const msTotal = await t.page.textContent('#ms-quote');
  check('Modern multi-stop: title, all four stops in order', text.includes('Multi-Stop Freight Quote')
    && /Hastings, FL.*Palatka, FL.*Lancaster, PA.*Allentown, PA/.test(text));
  check('totals: 1,115 mi, 38,000 lbs, 4 stops (2 pickups, 2 deliveries)', text.includes('Total miles')
    && text.includes('1,115 mi') && text.includes('38,000 lbs') && text.includes('4 stops · 2 pickups · 2 deliveries'));
  check('the two extra stops are marked', (await tab.$$('.s-chip')).length === 2);
  check('all-in rate matches the page', text.includes(msTotal), msTotal);
  const msLines = await tab.$$eval('.line-item', (els) => els.map((e) => Number(e.lastElementChild.textContent.replace(/[^0-9]/g, ''))));
  const msLabels = await tab.$$eval('.line-item', (els) => els.map((e) => e.firstElementChild.textContent));
  check('linehaul + fuel + stop charges add up to the total (margin spread, not shown)',
    msLabels.join('|') === 'Linehaul|Fuel surcharge|Stop charges' && msLines.reduce((a, b) => a + b, 0) === Number(msTotal.replace(/[^0-9]/g, '')),
    msLabels.join('|') + ' ' + msLines.join('+'));
  check('quote numbered in sequence (not random)', /KPL-\d{8}-2041/.test(text));
  await t.page.waitForTimeout(300);
  check('multi-stop: the account’s counter moves to 2042', JSON.stringify(t.supa.bumps.map((b) => b.next)) === '[2042]', JSON.stringify(t.supa.bumps));
  await tab.screenshot({ path: path.join(SHOTS, 'modern_multistop.png'), fullPage: true });
  await tab.emulateMedia({ media: 'print' });
  await tab.pdf({ path: path.join(SHOTS, 'modern_multistop.pdf'), format: 'Letter', printBackground: true });
  const msPages = (fs.readFileSync(path.join(SHOTS, 'modern_multistop.pdf')).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  check('a 4-stop quote prints on one Letter page', msPages === 1, msPages + ' pages');
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  console.log('\n=== Multi-stop: Classic ===');
  t = await setup(browser, base, { pdfStyle: 'classic' }, { signedIn: true });
  tab = await multiStopPDF(t);
  check('Classic multi-stop: the original template', (await tab.textContent('body')).includes('Multi-Stop Rate Confirmation'));
  lg = await qfcLogos(tab);
  check('Classic multi-stop: the new logo at the top, drawn; no truck emoji', lg.length === 1 && lg[0] && !(await tab.content()).includes('\u{1F69B}'), JSON.stringify(lg));
  const cms = await tab.evaluate(() => {
    const cells = {};
    document.querySelectorAll('.charges-grid .detail-cell').forEach((c) => {
      cells[c.querySelector('.detail-cell-label').textContent.trim()] = c.querySelector('.detail-cell-value').textContent.trim();
    });
    return { cells, body: document.body.textContent.replace(/\s+/g, ' ') };
  });
  const cmsTotal = Number((await t.page.textContent('#ms-quote')).replace(/[^0-9]/g, ''));
  const num = (v) => Number(String(v || '').replace(/[^0-9.]/g, ''));
  check('Classic multi-stop: linehaul + stop charges add up to the total (margin spread)',
    num(cms.cells['Linehaul']) + num(cms.cells['Stop Charges']) === cmsTotal, JSON.stringify(cms.cells) + ' total ' + cmsTotal);
  check('Classic multi-stop: extra stops show what the customer pays ($150 + 15% = $172.50), never the $150 fee',
    (cms.body.match(/\+\$172\.50 stop charge/g) || []).length === 2 && !cms.body.includes('$150 stop fee') && cms.cells['Stop Charges'] === '$345');
  await t.context.close();

  // ── A browser that has never opened the calculator ────────────────────
  console.log('\n=== A new device: Multi-stop and Bulk load the account’s settings themselves ===');
  const NEW_DEVICE = { signedIn: true, noProfile: true, bumpReturns: 2090, row: { id: 'user-1', is_active: true, plan: 'max', email: 'sam@example.com',
    company_name: 'Keystone Produce Logistics', quote_prefix: 'KPL', quote_counter: 2077, color_scheme: 'midnight', pdf_style: 'modern' } };
  t = await setup(browser, base, {}, NEW_DEVICE);
  tab = await multiStopPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('multi-stop: the account’s company and next number (it printed “QFC-…-1001” and our name)',
    text.includes('Keystone Produce Logistics') && /KPL-\d{8}-2077/.test(text) && !/QFC-\d{8}-1001/.test(text), text.slice(0, 240));
  await t.page.waitForTimeout(300);
  check('…and when the account is further along (another device printed up to 2089), this browser goes on from 2090',
    (await t.page.evaluate(() => JSON.parse(localStorage.getItem('qfc_pro_profile')).quoteStart)) === 2090);
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  // ── Bulk ────────────────────────────────────────────────────────────────
  const bulkPDF = async (t) => {
    await t.page.goto(base + '/bulk.html');
    await t.page.waitForFunction(() => typeof generateBulkPDF === 'function' && window.QFCQuotePDF);
    await t.page.waitForTimeout(800);
    await t.page.waitForFunction(() => !!localStorage.getItem('qfc_pro_profile'), null, { timeout: 3000 }).catch(() => {});
    await t.page.evaluate(() => {
      const set = (id, v) => { document.getElementById(id).value = v; };
      set('origin', 'Presque Isle, ME'); set('dest', 'Hanover, PA'); set('loaded-miles', 712); set('deadhead-miles', 40);
      set('cwt', 450); set('target-rpm', 2.5); set('offered-rate', 4.35);
      calc();
    });
    const [tb] = await Promise.all([t.context.waitForEvent('page'), t.page.evaluate(() => generateBulkPDF())]);
    await tb.waitForLoadState('load');
    await tb.waitForTimeout(300);
    return tb;
  };

  console.log('\n=== Bulk: Modern ===');
  t = await setup(browser, base, {}, { signedIn: true });
  tab = await bulkPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('Modern bulk: title, B-numbered quote, lane and deadhead', text.includes('Bulk Load Quote') && /KPL-B-\d{8}-2041/.test(text)
    && text.includes('Presque Isle, ME') && text.includes('Hanover, PA') && text.includes('712 loaded mi') && text.includes('40 mi deadhead'));
  check('rate per cwt, base and fuel lines, total load revenue', text.includes('$4.35 / cwt') && text.includes('Base rate')
    && text.includes('$4.35 × 450 cwt') && text.includes('Fuel surcharge') && text.includes('Total load revenue'));
  check('no target comparison: the PDF goes to the customer, your minimum rate stays on the page',
    !/target/i.test(text) && !/profit margin over|short of/.test(text));
  check('no "valid until" or signatures on the bulk sheet (same as Classic)', !text.includes('Valid until') && !text.includes('Accepted by'));
  await t.page.waitForTimeout(300);
  check('bulk: the account’s counter moves to 2042', JSON.stringify(t.supa.bumps.map((b) => b.next)) === '[2042]', JSON.stringify(t.supa.bumps));
  await tab.screenshot({ path: path.join(SHOTS, 'modern_bulk.png'), fullPage: true });
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();

  console.log('\n=== Bulk: Classic ===');
  t = await setup(browser, base, { pdfStyle: 'classic' }, { signedIn: true });
  tab = await bulkPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('Classic bulk: the original template', text.includes('Total Load Revenue') && text.includes('Calculation Settings'));
  check('Classic bulk: no target comparison either', !/target/i.test(text) && !/profit margin over|short of/.test(text));
  lg = await qfcLogos(tab);
  check('Classic bulk: the new logo at the top and on the Bulk badge, drawn; no potato', lg.length === 2 && lg.every(Boolean)
    && (await tab.$eval('.bulk-badge', (e) => !!e.querySelector('img') && /^Bulk · /.test(e.textContent.trim()))) && !(await tab.content()).includes('\u{1F954}'), JSON.stringify(lg));
  await t.context.close();

  console.log('\n=== Classic, no company name: the logo in the footer ===');
  t = await setup(browser, base, { pdfStyle: 'classic', companyName: '' });
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  tab = await calculatorPDF(t, { trailer: 'van' });
  lg = await qfcLogos(tab);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('calculator: logo at the top, on the Dry Van badge and before "QuickFreightCalc · quickfreightcalc.com"', lg.length === 3 && lg.every(Boolean)
    && (await tab.$eval('.trailer-badge', (e) => !!e.querySelector('img') && e.textContent.trim() === 'Dry Van'))
    && text.includes('QuickFreightCalc · quickfreightcalc.com'), JSON.stringify(lg));
  await tab.screenshot({ path: path.join(SHOTS, 'classic_no_company.png'), fullPage: true });
  await t.context.close();
  t = await setup(browser, base, { pdfStyle: 'classic', companyName: '' }, { signedIn: true });
  tab = await multiStopPDF(t);
  lg = await qfcLogos(tab);
  check('multi-stop: logo at the top and before "QuickFreightCalc" in the footer', lg.length === 2 && lg.every(Boolean), JSON.stringify(lg));
  await t.context.close();
  t = await setup(browser, base, { pdfStyle: 'classic', companyName: '' }, { signedIn: true });
  tab = await bulkPDF(t);
  lg = await qfcLogos(tab);
  check('bulk: logo at the top, on the Bulk badge and before "QuickFreightCalc" in the footer', lg.length === 3 && lg.every(Boolean), JSON.stringify(lg));
  await t.context.close();

  // ── Custom colors ───────────────────────────────────────────────────────
  console.log('\n=== Custom colors ===');
  const custom = { colorScheme: 'custom', pdfAccent: '#7c3aed', pdfInk: '#123456' };
  t = await setup(browser, base, custom);
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  tab = await calculatorPDF(t, { diesel: true });
  check('Modern: your accent on the rule, your heading color on the title',
    (await tab.$eval('.rule', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(124, 58, 237)'
    && (await tab.$eval('.title', (e) => getComputedStyle(e).color)) === 'rgb(18, 52, 86)');
  await tab.screenshot({ path: path.join(SHOTS, 'modern_custom.png'), fullPage: true });
  await t.context.close();
  t = await setup(browser, base, { ...custom, pdfStyle: 'classic' });
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  tab = await calculatorPDF(t, { diesel: true });
  check('Classic: header bar in your heading color, accent bar in your accent',
    (await tab.$eval('.doc-header', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(18, 52, 86)'
    && (await tab.$eval('.accent-bar', (e) => getComputedStyle(e).backgroundImage)).includes('rgb(124, 58, 237)'));
  await tab.screenshot({ path: path.join(SHOTS, 'classic_custom.png'), fullPage: true });
  await t.context.close();
  t = await setup(browser, base, { colorScheme: 'custom', pdfAccent: 'red;}</style><script>window.__x=1</script>', pdfInk: '#f5f5f5' });
  await t.page.goto(base + '/index.html');
  await t.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
  tab = await calculatorPDF(t, {});
  check('a bad color value is ignored (default accent), never added to the page',
    (await tab.$eval('.rule', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(240, 165, 0)'
    && !(await tab.content()).includes('window.__x') && !(await tab.evaluate(() => window.__x)));
  check('a heading color too light for paper falls back to near-black on Modern',
    (await tab.$eval('.title', (e) => getComputedStyle(e).color)) === 'rgb(31, 41, 55)');
  await t.context.close();

  console.log('\n=== Profile: custom color pickers ===');
  t = await setup(browser, base, {}, { signedIn: true, row: { id: 'user-1', is_active: true, plan: 'pro', stripe_customer_id: 'cus_1',
    company_name: 'Keystone Produce Logistics', color_scheme: 'midnight' } });
  await t.page.goto(base + '/profile.html'); await t.page.waitForTimeout(1800);
  check('pickers hidden until Custom is chosen', !(await t.page.isVisible('#custom-colors')));
  await t.page.click('#scheme-custom');
  check('Custom card shows the pickers', await t.page.isVisible('#custom-colors') && await t.page.$eval('#scheme-custom', (e) => e.classList.contains('active')));
  await t.page.evaluate(() => {
    const a = document.getElementById('pdf-accent'); a.value = '#0f766e'; a.dispatchEvent(new Event('input', { bubbles: true }));
    const i = document.getElementById('pdf-ink'); i.value = '#3b0764'; i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await t.page.waitForTimeout(450);
  check('live preview uses the picked colors (Modern)', (await t.page.$eval('#preview-bar', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(15, 118, 110)'
    && (await t.page.$eval('#preview-title', (e) => getComputedStyle(e).color)) === 'rgb(59, 7, 100)');
  check('hex codes shown under the pickers', (await t.page.textContent('#pdf-accent-hex')) === '#0F766E' && (await t.page.textContent('#pdf-ink-hex')) === '#3B0764');
  await t.page.click('input[name="pdf-style"][value="classic"]');
  await t.page.waitForTimeout(450);
  check('live preview uses them for Classic too', (await t.page.$eval('#preview-header', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(59, 7, 100)');
  await t.page.locator('.section-card:has(#scheme-grid)').screenshot({ path: path.join(SHOTS, 'profile_custom_colors.png') });
  await t.page.click('.save-btn'); await t.page.waitForTimeout(800);
  const cpatch = t.supa.patches.at(-1) || {};
  check('save sends Custom with both colors', cpatch.color_scheme === 'custom' && cpatch.pdf_accent === '#0f766e' && cpatch.pdf_ink === '#3b0764', JSON.stringify(cpatch));
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();
  t = await setup(browser, base, {}, { signedIn: true, row: { id: 'user-1', is_active: true, plan: 'pro', stripe_customer_id: 'cus_1',
    color_scheme: 'custom', pdf_accent: '#0f766e', pdf_ink: '#3b0764' } });
  await t.page.goto(base + '/profile.html'); await t.page.waitForTimeout(1800);
  check('loads saved custom colors from the account', await t.page.$eval('#scheme-custom', (e) => e.classList.contains('active'))
    && (await t.page.inputValue('#pdf-accent')) === '#0f766e' && (await t.page.inputValue('#pdf-ink')) === '#3b0764');
  await t.context.close();

  // ── White-label ─────────────────────────────────────────────────────────
  console.log('\n=== White-label ===');
  const wl = { pdfWhiteLabel: true, pdfValidHours: 48, pdfTerms: 'Net 30. Detention after 2 free hours is <b>$75</b>/hr.' };
  const freshCalc = async (overrides) => {
    const tt = await setup(browser, base, overrides);
    await tt.page.goto(base + '/index.html');
    await tt.page.waitForFunction(() => typeof regionalRates !== 'undefined' && regionalRates !== null && window.QFCQuotePDF);
    return tt;
  };
  t = await freshCalc({ ...wl, plan: 'pro' });
  tab = await calculatorPDF(t, { diesel: true });
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('Pro: white-label settings have no effect (branding and standard terms stay)', text.includes('Prepared with QuickFreightCalc')
    && text.includes('valid for 24 hours from issue') && !text.includes('Net 30'));
  await t.context.close();

  t = await freshCalc({ ...wl, plan: 'max' });
  tab = await calculatorPDF(t, { diesel: true });
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  const in48h = new Date(Date.now() + 48 * 3600 * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  check('Team, Modern: no QuickFreightCalc anywhere on the quote', !text.includes('QuickFreightCalc'));
  check('your own terms, shown as text', text.includes('Net 30. Detention after 2 free hours is <b>$75</b>/hr.') && !(await tab.$('.terms b')));
  check('valid until 48 hours after issue', (await tab.$eval('.meta', (e) => e.textContent)).includes(in48h), in48h);
  await tab.screenshot({ path: path.join(SHOTS, 'modern_white_label.png'), fullPage: true });
  await t.context.close();

  t = await freshCalc({ pdfWhiteLabel: true, comp: true, plan: 'pro' });
  tab = await calculatorPDF(t, {});
  check('comp account (coworker): white-label too', !(await tab.textContent('body')).includes('QuickFreightCalc'));
  await t.context.close();

  t = await freshCalc({ ...wl, plan: 'max', pdfStyle: 'classic' });
  tab = await calculatorPDF(t, { trailer: 'van' });
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('Team, Classic: no "Powered by QuickFreightCalc", your terms in the footer', !text.includes('QuickFreightCalc')
    && text.includes('Net 30') && !text.includes('valid for 24 hours'));
  check('…and no QuickFreightCalc logo anywhere, not even on the dry van badge', (await qfcLogos(tab)).length === 0
    && (await tab.$eval('.trailer-badge', (e) => !e.querySelector('img') && e.textContent.trim() === 'Dry Van')));
  await t.context.close();

  t = await setup(browser, base, { ...wl, plan: 'max', pdfStyle: 'classic' }, { signedIn: true });
  tab = await multiStopPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('Team, Classic multi-stop: white-label footer and terms', !text.includes('QuickFreightCalc') && text.includes('Net 30'));
  check('…and no QuickFreightCalc logo at the top', (await qfcLogos(tab)).length === 0);
  await t.context.close();
  t = await setup(browser, base, { ...wl, plan: 'api', pdfStyle: 'classic' }, { signedIn: true });
  tab = await bulkPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('an account still on the retired API plan reads as Team, Classic bulk: white-label footer and terms', !text.includes('QuickFreightCalc') && text.includes('Net 30'));
  check('…and no QuickFreightCalc logo, not even on the Bulk badge', (await qfcLogos(tab)).length === 0
    && (await tab.$eval('.bulk-badge', (e) => !e.querySelector('img') && /^Bulk · /.test(e.textContent.trim()))));
  await t.context.close();
  t = await setup(browser, base, { ...wl, plan: 'max' }, { signedIn: true });
  tab = await multiStopPDF(t);
  check('Team, Modern multi-stop: white-label', !(await tab.textContent('body')).includes('QuickFreightCalc'));
  await t.context.close();

  // White-label with no company name: the Classic header stays blank instead of falling back to ours.
  const wlBare = { ...wl, plan: 'max', pdfStyle: 'classic', companyName: '' };
  t = await freshCalc(wlBare);
  tab = await calculatorPDF(t, {});
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('white-label Classic, no company name: no "QuickFreightCalc / Freight Rate Calculator" header', !text.includes('QuickFreightCalc') && !/Freight Rate Calculator/i.test(text));
  text = await logPDF(t.page, t.context);
  check('…the quote log’s Classic PDF too', !text.includes('QuickFreightCalc') && !/Freight Rate Calculator/i.test(text));
  await t.context.close();
  t = await setup(browser, base, wlBare, { signedIn: true });
  tab = await multiStopPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('…multi-stop', !text.includes('QuickFreightCalc') && !/Freight Rate Calculator/i.test(text));
  await t.context.close();
  t = await setup(browser, base, { ...wlBare, plan: 'api' }, { signedIn: true });
  tab = await bulkPDF(t);
  text = (await tab.textContent('body')).replace(/\s+/g, ' ');
  check('…and bulk', !text.includes('QuickFreightCalc') && !/Bulk Load Calculator/i.test(text));
  await t.context.close();
  t = await freshCalc({ pdfStyle: 'classic', companyName: '', plan: 'max' });
  tab = await calculatorPDF(t, {});
  check('not white-label, no company name: our name stays in the Classic header', (await tab.textContent('body')).includes('QuickFreightCalc'));
  await t.context.close();

  // ── Quotes that run onto a second page ─────────────────────────────────
  console.log('\n=== Two-page PDFs: page margins, Notes and signatures kept together ===');
  if (!HAVE_POPPLER) console.log('SKIP  poppler (pdfinfo, pdftotext, pdftoppm) is not installed');
  else {
    t = await freshCalc({});
    tab = await calculatorPDF(t, { diesel: true, notes: LONG_NOTES });
    let pr = await printed(tab, 'modern_two_pages');
    check('Modern with long notes: two Letter pages', pr.pages === 2, pr.pages + ' pages');
    check('…page 2 starts below a top margin (not at the paper’s edge)', pr.top2 !== null && pr.top2 >= 0.4, pr.top2 + ' in');
    const notesPage = pageWith(pr, /Line 01:/);
    check('…the Notes heading is on the same page as its first line', notesPage > 0 && /\bnotes\b/i.test(pr.pageText(notesPage).split('Line 01:')[0]),
      'notes start on page ' + notesPage);
    check('…and page 1 doesn’t end on a lone Notes heading', !/\bnotes\s*$/i.test(pr.pageText(1).trim()));
    execFileSync('pdftoppm', ['-r', '60', '-png', path.join(SHOTS, 'modern_two_pages.pdf'), path.join(SHOTS, 'modern_two_pages')]);
    await t.context.close();

    t = await freshCalc({ pdfStyle: 'classic' });
    tab = await calculatorPDF(t, { diesel: true, notes: LONG_NOTES });
    pr = await printed(tab, 'classic_two_pages');
    check('Classic with long notes: two Letter pages', pr.pages === 2, pr.pages + ' pages');
    check('…page 2 starts below a top margin', pr.top2 !== null && pr.top2 >= 0.35, pr.top2 + ' in');
    const sigPage = pageWith(pr, /Acceptance\s*&\s*Authorization/i);
    check('…the signature block stays on one page', sigPage > 0 && /Carrier \/ Driver Acceptance/i.test(pr.pageText(sigPage))
      && /Broker \/ Shipper Authorization/i.test(pr.pageText(sigPage)) && (pr.pageText(sigPage).match(/Printed Name/gi) || []).length === 2, 'page ' + sigPage);
    execFileSync('pdftoppm', ['-r', '60', '-png', path.join(SHOTS, 'classic_two_pages.pdf'), path.join(SHOTS, 'classic_two_pages')]);
    await t.context.close();
  }

  console.log('\n=== Profile: white-label section ===');
  const acct = { id: 'user-1', is_active: true, stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', company_name: 'Keystone Produce Logistics' };
  t = await setup(browser, base, {}, { signedIn: true, row: { ...acct, plan: 'pro' } });
  await t.page.goto(base + '/profile.html'); await t.page.waitForTimeout(1800);
  check('Pro: section locked, with the way to get it', await t.page.isVisible('#wl-locked') && await t.page.isDisabled('#pdf-white-label')
    && await t.page.isDisabled('#pdf-terms') && /Team plan \(\$24\.99\/month\)/.test(await t.page.textContent('#wl-locked')));;
  await t.page.locator('#white-label-card').screenshot({ path: path.join(SHOTS, 'profile_white_label_locked.png') });
  await t.context.close();
  t = await setup(browser, base, {}, { signedIn: true, row: { ...acct, plan: 'max', pdf_white_label: true, pdf_valid_hours: 72, pdf_terms: 'Net 30.' } });
  await t.page.goto(base + '/profile.html'); await t.page.waitForTimeout(1800);
  check('Team: section open, saved settings loaded', !(await t.page.isVisible('#wl-locked')) && !(await t.page.isDisabled('#pdf-white-label'))
    && await t.page.isChecked('#pdf-white-label') && (await t.page.inputValue('#pdf-valid-hours')) === '72' && (await t.page.inputValue('#pdf-terms')) === 'Net 30.');
  await t.page.fill('#pdf-terms', 'Net 30. Quote valid for 3 days.');
  await t.page.click('.save-btn'); await t.page.waitForTimeout(800);
  const wpatch = t.supa.patches.at(-1) || {};
  check('save sends white-label, validity and terms', wpatch.pdf_white_label === true && wpatch.pdf_valid_hours === 72 && wpatch.pdf_terms === 'Net 30. Quote valid for 3 days.', JSON.stringify(wpatch));
  const wlocal = await t.page.evaluate(() => JSON.parse(localStorage.getItem('qfc_pro_profile')));
  check('and keeps them, with the plan, for the PDFs in this browser', wlocal.pdfWhiteLabel === true && wlocal.plan === 'max' && wlocal.pdfValidHours === 72);
  await t.page.locator('#white-label-card').screenshot({ path: path.join(SHOTS, 'profile_white_label.png') });
  check('no page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.context.close();
  t = await setup(browser, base, {}, { signedIn: true, row: { id: 'user-1', is_active: true, plan: 'pro', company_name: 'EK Bare' } });
  await t.page.goto(base + '/profile.html'); await t.page.waitForTimeout(1800);
  check('comp account: section open', !(await t.page.isVisible('#wl-locked')) && !(await t.page.isDisabled('#pdf-white-label')));
  await t.context.close();

  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : `\nALL PDF CHECKS PASSED (screenshots in ${SHOTS})`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
