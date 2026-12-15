// tests/content_test.js — the reading pages (about.html, how-rates-work.html, guides.html
// and the six guides it lists), the calculator's "About" text, and the examples the
// multi-stop builder, bulk load calculator and lane tracker show a visitor without a plan:
// each page is complete and linked, and every number they publish is the one the
// calculator uses. Table rows and examples carry their numbers in data- attributes;
// they're checked here against netlify/lib/quote-engine.js (truckload, which
// tests/quote_parity_test.js holds to index.html), rates.json, and the constants in
// index.html, bulk.html and multistop.html. Change a multiplier and this test says which row to update.
// Run from the repository root:
//   node tests/content_test.js
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const E = require('../netlify/lib/quote-engine.js');
const { PLAN_PRICE } = require('../netlify/lib/plans.js');
const sitemap = require('../netlify/functions/sitemap.js');

let failures = 0;
const check = (label, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail && !cond ? '  — ' + detail : ''}`); if (!cond) failures++; };
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const near = (a, b, tol = 0.0005) => Math.abs(a - b) <= tol;
// The visible words of a page: no head, scripts, styles or tags
const words = (html) => html.replace(/<head[\s\S]*?<\/head>|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean);
// Every opening tag carrying data-<name>, as { name: value, … } of all its data- attributes
function rows(html, name) {
  const out = [];
  const re = new RegExp(`<[a-z0-9]+\\b[^>]*\\bdata-${name}=(?:"[^"]*"|'[^']*')[^>]*>`, 'g');
  for (const tag of html.match(re) || []) {
    const o = {};
    tag.replace(/\bdata-([a-z-]+)=(?:"([^"]*)"|'([^']*)')/g, (m, k, v1, v2) => { o[k] = v1 != null ? v1 : v2; return m; });
    out.push(o);
  }
  return out;
}
const mult = (input) => E.computeQuote(Object.assign({ miles: 800, trailer: 'van' }, input)).multipliers;

const about = read('about.html');
const how = read('how-rates-work.html');
const index = read('index.html');
const site = read('site.js');

console.log('=== The pages are complete and linked ===');
for (const [file, html, address, minWords] of [['about.html', about, '/about', 350], ['how-rates-work.html', how, '/how-rates-work', 1500]]) {
  check(`${file}: one h1, a title and a description`, (html.match(/<h1[\s>]/g) || []).length === 1
    && /<title>[^<]{20,70}<\/title>/.test(html) && /<meta name="description" content="[^"]{80,260}">/.test(html));
  check(`${file}: canonical at ${address}, and listed in the sitemap`, html.includes(`<link rel="canonical" href="https://quickfreightcalc.com${address}">`)
    && sitemap._internal.PAGES.some((p) => p.path === address && p.file === file));
  check(`${file}: the shared nav and footer, the AdSense verification tag`, html.includes('<script src="/site.js"></script>')
    && html.includes('<footer data-qf-footer></footer>') && html.includes('<meta name="google-adsense-account" content="ca-pub-5621259704181475">'));
  check(`${file}: at least ${minWords} words to read`, words(html).length >= minWords, `${words(html).length} words`);
  check(`${file}: linked from every page's footer`, site.includes(`<a href="/${file}">`));
  check(`${file}: nothing hidden or left to fill in`, !/display:\s*none|max-height:\s*0|TODO|lorem|XXXX/i.test(html));
}
check('about.html: who runs the site and how to reach them', about.includes('QuickFreightCalc LLC') && about.includes('Pennsylvania') && about.includes('mailto:info@quickfreightcalc.com'));
check('about.html: the starting price is the Pro plan’s', about.includes(`Paid plans start at ${PLAN_PRICE.pro.month} a month`));
check('about.html: says who sees ads, and points to the privacy policy', /advertising shown to visitors without a plan/.test(about) && about.includes('href="/privacy.html"'));
check('about.html links to how-rates-work.html, and that page back to the calculator and Market Rates', about.includes('href="/how-rates-work.html"')
  && how.includes('href="/"') && how.includes('href="/rates.html"'));
check('how-rates-work.html: every "On this page" link has its section', (how.match(/<a href="#([a-z]+)">/g) || []).length === 11
  && (how.match(/<a href="#([a-z]+)">/g) || []).every((a) => how.includes(`<section id="${a.match(/#([a-z]+)/)[1]}">`)));
check('how-rates-work.html shows ads to visitors without a plan (ads.js); about.html has none', how.includes('<script src="/ads.js" defer></script>') && !about.includes('ads.js'));

console.log('\n=== The calculator page’s About text ===');
const aboutCalc = (index.match(/<section class="about-calc"[\s\S]*?<\/section>/) || [''])[0];
check('in view without a click: no toggle, nothing collapsed', aboutCalc.length > 0 && !/onclick|max-height|opacity:0|display:none/.test(aboutCalc) && !index.includes('toggleSeoBlock'));
check('links to both pages', aboutCalc.includes('href="/how-rates-work.html"') && aboutCalc.includes('href="/about.html"'));

console.log('\n=== how-rates-work.html: truckload numbers are the calculator’s ===');
const regions = rows(how, 'region');
const regionIssues = regions.filter((r) => {
  const tr = (how.match(new RegExp(`<tr data-region="${r.region}">[\\s\\S]*?</tr>`)) || [''])[0];
  const listed = ((tr.match(/<td>([A-Z, ]+)<\/td>/) || [])[1] || '').split(', ').sort().join(',');
  return listed !== E.RATES.regions[r.region].states.slice().sort().join(',');
}).map((r) => r.region);
check('the five regions and their pickup states (rates.json)', regions.length === 5 && regionIssues.length === 0, regionIssues.join(', '));

const dist = rows(how, 'miles');
const distIssues = [];
dist.forEach((r) => E.TRAILERS.forEach((t) => {
  const m = mult({ miles: +r.miles, trailer: t }).distance;
  if (!near(m, +r[t])) distIssues.push(`${r.miles} mi ${t}: page ${r[t]}, calculator ${m}`);
}));
check('distance multipliers at 100, 300, 600, 1,500 and 2,500 miles, by trailer', dist.length === 5 && distIssues.length === 0, distIssues.join('; '));
check('…flat from 600 to 1,000 miles, and the two halfway examples (1.45× and 0.925×)', E.TRAILERS.every((t) => near(mult({ miles: 1000, trailer: t }).distance, 1))
  && near(mult({ miles: 200 }).distance, 1.45) && how.includes('1.45×') && near(mult({ miles: 1250 }).distance, 0.925) && how.includes('0.925×'));

const wt = rows(how, 'weight');
const wtIssues = wt.filter((r) => !near(mult({ weight: +r.weight }).weight, +r.mult)).map((r) => r.weight);
check('weight tiers, and where each one ends', wt.length === 4 && wtIssues.length === 0
  && near(mult({ weight: 10000 }).weight, 0.97) && near(mult({ weight: 30000 }).weight, 1) && near(mult({ weight: 44001 }).weight, 1.08), wtIssues.join(', '));

const comm = rows(how, 'commodity');
const commIssues = comm.filter((r) => !near(mult({ commodity: r.commodity }).commodity, +r.mult)).map((r) => r.commodity);
check('every commodity and its multiplier', comm.length === E.COMMODITIES.length && commIssues.length === 0, commIssues.join(', '));

const hol = rows(how, 'holiday');
const holIssues = hol.filter((r) => !near(mult({ holidays: [r.holiday] }).holidays, +r.mult)).map((r) => r.holiday);
check('every holiday and enforcement week and its multiplier', hol.length === E.HOLIDAY_IDS.length && holIssues.length === 0, holIssues.join(', '));

const seas = rows(how, 'season');
const seasIssues = seas.filter((r) => {
  const year = Array.from({ length: 12 }, (_, i) => mult({ trailer: 'reefer', seasonRegion: r.season, pickupDate: `2026-${String(i + 1).padStart(2, '0')}-15` }).season);
  return !(near(Math.max(...year), +r.peak) && year.indexOf(Math.max(...year)) + 1 === +r['peak-month'] && near(Math.min(...year), +r.low));
}).map((r) => r.season);
const reeferPeaks = E.SEASON_REGIONS.filter((s) => s !== 'national').map((s) => Math.max(...Array.from({ length: 12 }, (_, i) =>
  mult({ trailer: 'reefer', seasonRegion: s, pickupDate: `2026-${String(i + 1).padStart(2, '0')}-15` }).season)));
check('the four season examples: peak month, peak and low for reefers', seas.length === 4 && seasIssues.length === 0, seasIssues.join(', '));
check('…twelve markets and a national average', E.SEASON_REGIONS.length === 13 && E.SEASON_REGIONS.includes('national') && how.includes('twelve markets'));
check('…and reefer peaks no higher than the 13% the page gives', Math.max(...reeferPeaks) <= 1.13 + 1e-9, String(Math.max(...reeferPeaks)));

const lt = E.RATES.loadToTruck;
check('load-to-truck: normal ratios of 6, 10 and 25, and the rate moves 15% of the difference, at most 12%',
  lt.van.base === 6 && lt.reefer.base === 10 && lt.flatbed.base === 25 && how.includes('6 loads per truck for vans, 10 for reefers, 25 for flatbeds')
  && how.includes('15% of the difference, capped at 12%') && mult({ capacity: true }).capacity <= 1.12 + 1e-9 && mult({ capacity: true }).capacity >= 0.88 - 1e-9);
check('your own read of the market: 10% below to 30% above', E.MP_MIN === -10 && E.MP_MAX === 30 && how.includes('from 10% below to 30% above'));

const fsc = rows(how, 'fsc-diesel')[0] || {};
const fscQuote = E.computeQuote({ miles: 100, dieselPrice: +fsc['fsc-diesel'] });
check('fuel surcharge: (diesel − $1.25) ÷ 6.5, and the $3.85 example', near(fscQuote.fuelSurchargePerMile, +fsc['fsc-result'], 0.001)
  && E.computeQuote({ miles: 100, dieselPrice: 1.25 }).fuelSurchargePerMile === 0 && near(E.computeQuote({ miles: 100, dieselPrice: 7.75 }).fuelSurchargePerMile, 1, 0.001));

const transit = E.computeQuote({ miles: 1200, pickupDate: '2026-12-01', deliveryDate: '2026-12-06', extraDayRate: 200 });
check('transit: a day for every 500 miles, and a charge for each day beyond', transit.extraDays === 2 && transit.extraDayCharge === 400 && how.includes('A 1,200-mile load is three days'));
check('…$200 a day unless you change it (the calculator’s box)', /id="extra-day-rate" value="200"/.test(index) && how.includes('$200 a day'));
check('a first quote uses a 15% margin', near(E.computeQuote({ miles: 100 }).marginPercent, 15) && how.includes('with a 15% margin'));

const ex = rows(how, 'example')[0] || {};
const exQ = E.presentQuote(E.computeQuote(JSON.parse(ex.example || '{}')));
check('the worked example is what the calculator’s math gives for those inputs', near(exQ.breakdown.multipliers.distance, +ex['example-distance'])
  && near(exQ.breakdown.multipliers.weight, +ex['example-weight']) && near(exQ.total, +ex['example-total'], 0.005)
  && how.includes('$3,632.61') && exQ.breakdown.cost === 3632.61 && how.includes('$544.89') && exQ.breakdown.margin === 544.89
  && how.includes('<strong>$4,177.50</strong>, or $3.48 a mile') && exQ.ratePerMile === 3.48, JSON.stringify(exQ));
// The example names the month its base rate is from, so it stays true after rates.json moves on
const dec = E.RATES.history.find((h) => h.label === 'Dec 2026');
check('…at December 2026’s Midwest van rate (rates.json history)', !!dec && dec.regions.midwest.van === +ex['example-base'] && how.includes("December 2026's rates"));

console.log('\n=== how-rates-work.html: LTL numbers are the calculator’s (index.html) ===');
const obj = (name) => Function(`return (${(index.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\});`)) || [])[1]})`)();
const arr = (name) => Function(`return (${(index.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]);`)) || [])[1]})`)();
const LTL_CWT = obj('LTL_CWT'), DENSITY_CLASS = arr('DENSITY_CLASS'), ACC = obj('ACC');
const ltl = rows(how, 'density');
const ltlIssues = ltl.filter((r, i) => !(DENSITY_CLASS[i] && DENSITY_CLASS[i].min === +r.density && DENSITY_CLASS[i].cls === r.class && LTL_CWT[r.class] === +r.cwt)).map((r) => r.class);
check('all eighteen classes: density threshold and rate per 100 lbs', ltl.length === 18 && DENSITY_CLASS.length === 18 && Object.keys(LTL_CWT).length === 18 && ltlIssues.length === 0, ltlIssues.join(', '));
const acc = rows(how, 'acc');
const accIssues = acc.filter((r) => !(ACC[r.acc] && ACC[r.acc].type === 'flat' && ACC[r.acc].val === +r.val)).map((r) => r.acc);
check('every flat accessorial and its charge', acc.length === Object.values(ACC).filter((a) => a.type === 'flat').length && accIssues.length === 0, accIssues.join(', '));
check('the minimum charge and the weights LTL covers', new RegExp(`const LTL_MIN_CHARGE = ${(rows(how, 'ltl-min')[0] || {})['ltl-min']};`).test(index)
  && /const LTL_MAX_WEIGHT = 15000;/.test(index) && /Math\.max\(150,weight/.test(index) && how.includes('from 150 to 15,000 lbs'));


// ── The guides ───────────────────────────────────────────────────────────────
// A tag carrying data-<name>, with or without a value, as { name: value, … } of all its data- attributes
function tags(html, name) {
  const out = [];
  for (const tag of html.match(new RegExp(`<[a-z0-9]+\\b[^>]*\\sdata-${name}(?=[\\s=>])[^>]*>`, 'g')) || []) {
    const o = {};
    tag.replace(/\sdata-([a-z0-9-]+)(?:="([^"]*)")?/g, (m, k, v) => { o[k] = v == null ? '' : v; return m; });
    out.push(o);
  }
  return out;
}
const GUIDES = [
  ['freight-class', 'Freight class', 600], ['fuel-surcharge', 'Fuel surcharge', 600], ['deadhead-miles', 'Deadhead miles', 600],
  ['load-to-truck-ratio', 'Load-to-truck ratio', 600], ['transit-time', 'Transit time', 600], ['freight-seasons', 'Freight seasons', 600],
];
const guides = read('guides.html');
const G = {};
GUIDES.forEach(([slug]) => { G[slug] = read(slug + '.html'); });
const reeferYear = (season) => Array.from({ length: 12 }, (_, i) => mult({ trailer: 'reefer', seasonRegion: season, pickupDate: `2026-${String(i + 1).padStart(2, '0')}-15` }).season);
const nationalYear = (trailer) => Array.from({ length: 12 }, (_, i) => mult({ trailer, seasonRegion: 'national', pickupDate: `2026-${String(i + 1).padStart(2, '0')}-15` }).season);

console.log('\n=== The guides: complete, linked, and where a visitor can find them ===');
check('guides.html: one h1, a title, a description, canonical at /guides, in the sitemap', (guides.match(/<h1[\s>]/g) || []).length === 1
  && /<title>[^<]{20,75}<\/title>/.test(guides) && /<meta name="description" content="[^"]{80,260}">/.test(guides)
  && guides.includes('<link rel="canonical" href="https://quickfreightcalc.com/guides">') && sitemap._internal.PAGES.some((p) => p.path === '/guides' && p.file === 'guides.html'));
check('guides.html links to all seven guides, the rates guide first', GUIDES.every(([slug]) => guides.includes(`href="/${slug}.html"`))
  && guides.includes('href="/how-rates-work.html"') && guides.indexOf('href="/how-rates-work.html"') < Math.min(...GUIDES.map(([slug]) => guides.indexOf(`href="/${slug}.html"`))));
check('guides.html: the shared nav and footer, the verification tag, and no ads', guides.includes('<script src="/site.js"></script>') && guides.includes('<footer data-qf-footer></footer>')
  && guides.includes('<meta name="google-adsense-account" content="ca-pub-5621259704181475">') && !guides.includes('ads.js'));
// Not in the top bar (it was full already): under the tools in the Tools menu, in the phone menu, in the footer, on the calculator
check('Guides is in the Tools menu, the phone menu and the footer, and not a link of its own in the top bar', site.includes('<a href="/guides.html" class="qf-dd-guides">')
  && site.includes(`'<div class="qf-mobile-label">Learn</div><a href="/guides.html">'`) && site.includes('<a href="/guides.html">Guides</a><a href="/how-rates-work.html">')
  && !/'<a href="\/guides\.html"' \+ \(here\(/.test(site));
check('the calculator’s About text links to the guides', aboutCalc.includes('<a href="/guides.html">Freight guides →</a>'));
check('how-rates-work.html has the way back to all guides', how.includes('<a class="crumb" href="/guides.html">← All guides</a>'));
for (const [slug, name, minWords] of GUIDES) {
  const html = G[slug];
  const more = (html.match(/<section class="more"[\s\S]*?<\/section>/) || [''])[0];
  check(`${slug}.html: one h1, a title, a description, canonical at /${slug}, in the sitemap`, (html.match(/<h1[\s>]/g) || []).length === 1
    && /<title>[^<]{20,75}<\/title>/.test(html) && /<meta name="description" content="[^"]{80,260}">/.test(html)
    && html.includes(`<link rel="canonical" href="https://quickfreightcalc.com/${slug}">`) && sitemap._internal.PAGES.some((p) => p.path === '/' + slug && p.file === slug + '.html'));
  check(`${slug}.html: nav, footer, verification tag, ads for visitors without a plan, the shared guide styles`, html.includes('<script src="/site.js"></script>')
    && html.includes('<footer data-qf-footer></footer>') && html.includes('<meta name="google-adsense-account" content="ca-pub-5621259704181475">')
    && html.includes('<script src="/ads.js" defer></script>') && html.includes('<link rel="stylesheet" href="/guide.css">'));
  check(`${slug}.html: at least ${minWords} words, nothing hidden or left to fill in`, words(html).length >= minWords && !/display:\s*none|max-height:\s*0|TODO|lorem|XXXX/i.test(html), `${words(html).length} words`);
  check(`${slug}.html: back to all guides, on to the calculator, and to other guides (not itself)`, html.includes('<a class="crumb" href="/guides.html">← All guides</a>')
    && /href="\/"/.test(html) && (more.match(/href="\/[a-z-]+\.html"/g) || []).length >= 3 && !more.includes(`href="/${slug}.html"`));
  check(`…and guides.html calls it "${name}"`, new RegExp(`href="/${slug}\\.html"[^>]*>[\\s\\S]{0,200}?${name}`).test(guides));
}

console.log('\n=== freight-class.html: the calculator’s class table and LTL rates ===');
const fc = G['freight-class'];
const fcRows = rows(fc, 'density').filter((r) => 'class' in r && !('density-example' in r)).sort((a, b) => +b.density - +a.density);
const fcIssues = fcRows.filter((r, i) => !(DENSITY_CLASS[i] && DENSITY_CLASS[i].min === +r.density && DENSITY_CLASS[i].cls === r.class)).map((r) => r.class);
check('all eighteen classes and the density each starts at', fcRows.length === 18 && fcIssues.length === 0, fcIssues.join(', '));
const classFor = (pcf) => DENSITY_CLASS.find((d) => pcf >= d.min).cls;
const dens = tags(fc, 'density-example');
const densIssues = dens.filter((d) => {
  const pcf = +d.lbs / ((+d.l * +d.w * +d.h) / 1728);
  return !(near(pcf, +d.pcf, 0.0051) && classFor(pcf) === d.expect);
}).map((d) => d['density-example']);
check('both density examples: pounds per cubic foot, and the class it lands in', dens.length === 2 && densIssues.length === 0, densIssues.join(', '));
const costs = tags(fc, 'cost-example');
const costIssues = costs.filter((c) => !(LTL_CWT[c.class] === +c.cwt && near((+c.lbs / 100) * +c.cwt, +c.linehaul, 0.005))).map((c) => c['cost-example']);
check('both cost examples: the class’s rate per 100 lbs, times the weight', costs.length === 2 && costIssues.length === 0, costIssues.join(', '));
check('the minimum charge', new RegExp(`const LTL_MIN_CHARGE = ${(tags(fc, 'ltl-min')[0] || {})['ltl-min']};`).test(index));
check('says the calculator’s table is the older eighteen-class guideline, and what changed in July 2025', fc.includes('July 19, 2025') && /13/.test(fc));

console.log('\n=== fuel-surcharge.html ===');
const fs2 = G['fuel-surcharge'];
const fsBase = tags(fs2, 'fsc-baseline')[0] || {};
const fsRows = rows(fs2, 'fsc-diesel');
const fsIssues = fsRows.filter((r) => !(near(E.computeQuote({ miles: 100, dieselPrice: +r['fsc-diesel'] }).fuelSurchargePerMile, +r['fsc-result'], 0.005)
  && near((+r['fsc-diesel'] - +fsBase['fsc-baseline']) / +fsBase['fsc-mpg'], +r['fsc-result'], 0.005))).map((r) => r['fsc-diesel']);
check('truckload: (diesel − $1.25) ÷ 6.5 at five diesel prices, as the calculator works it out', fsRows.length === 5 && fsIssues.length === 0
  && E.computeQuote({ miles: 100, dieselPrice: +fsBase['fsc-baseline'] }).fuelSurchargePerMile === 0, fsIssues.join(', '));
const bulkPage = read('bulk.html');
const bfe = tags(fs2, 'bulk-fsc-example')[0] || {};
check('bulk: 1% for every $0.05 over the base, the tool’s $1.30 base, and the worked percentage', (tags(fs2, 'bulk-fsc-step')[0] || {})['bulk-fsc-step'] === '0.05'
  && /const pct = \(DIESEL_PRICE - base\) \/ 0\.05;/.test(bulkPage) && new RegExp(`value="${bfe.base}" oninput="calc\\(\\)" id="fsc-pct-base"`).test(bulkPage)
  && near((+bfe.diesel - +bfe.base) / 0.05, +bfe.pct, 0.001));

console.log('\n=== deadhead-miles.html: the profitability tool’s numbers ===');
const dh = G['deadhead-miles'];
const dhCost = {};
tags(dh, 'cost').forEach((r) => { dhCost[r.cost] = r; });
const profDefaults = (index.match(/const PROF_DRIVER_DEFAULT = ([\d.]+), PROF_FIXED_DEFAULT = ([\d.]+);/) || []).slice(1).map(Number);
check('fuel at diesel ÷ 6.5 mpg; the tool’s driver and fixed costs; and their total', !!dhCost.fuel && /diesel \/ 6\.5 \* 100/.test(index)
  && near(Math.round(+dhCost.fuel.diesel / +dhCost.fuel.mpg * 100) / 100, +dhCost.fuel.val) && +dhCost.fuel.mpg === 6.5
  && +dhCost.driver.val === profDefaults[0] && +dhCost.fixed.val === profDefaults[1]
  && near(+dhCost.fuel.val + +dhCost.driver.val + +dhCost.fixed.val, +dhCost.total.val), JSON.stringify(dhCost));
const pe = tags(dh, 'profit-example')[0] || {};
check('the same load with 100 and with 250 empty miles: rate less cost on every mile', +pe.cpm === +dhCost.total.val
  && near(+pe.rate - (+pe.loaded + +pe.dh1) * +pe.cpm, +pe.profit1, 0.005) && near(+pe.rate - (+pe.loaded + +pe.dh2) * +pe.cpm, +pe.profit2, 0.005), JSON.stringify(pe));
const vd = tags(dh, 'verdict')[0] || {};
check('accept, marginal, decline: the tool’s own test', new RegExp(`if\\(profit > ${vd['accept-profit']} && \\(hours===0 \\|\\| pph > ${vd['accept-hourly']}\\)\\)`).test(index)
  && /\} else if\(profit < 0\)\{\s*v\.className = 'prof-verdict decline'/.test(index));

console.log('\n=== load-to-truck-ratio.html ===');
const ltr = G['load-to-truck-ratio'];
const ltBases = tags(ltr, 'lt-base');
check('the normal ratio for each trailer', ltBases.length === 3 && ltBases.every((r) => lt[r['lt-base']].base === +r.val));
const ltRule = tags(ltr, 'lt-share')[0] || {};
const ltIssues = [];
for (const r of tags(ltr, 'lt-example')) {
  const trailer = r['lt-example'], was = E.RATES.loadToTruck[trailer].current;
  E.RATES.loadToTruck[trailer].current = +r.ratio;                       // what the calculator does with this ratio in its box
  const m = mult({ trailer, capacity: true }).capacity;
  E.RATES.loadToTruck[trailer].current = was;
  const byRule = Math.max(-ltRule['lt-cap'], Math.min(+ltRule['lt-cap'], ((+r.ratio - lt[trailer].base) / lt[trailer].base) * +ltRule['lt-share']));
  if (!(near(m, 1 + +r.adj / 100) && near(byRule, +r.adj / 100))) ltIssues.push(`${trailer} at ${r.ratio}: page ${r.adj}%, calculator ${((m - 1) * 100).toFixed(2)}%`);
}
check('the four examples, by the page’s rule (15% of the difference, 12% at most) and by the calculator', tags(ltr, 'lt-example').length === 4 && ltIssues.length === 0
  && ltRule['lt-share'] === '0.15' && ltRule['lt-cap'] === '0.12', ltIssues.join('; '));

console.log('\n=== transit-time.html ===');
const tt = G['transit-time'];
const hos = {};
tags(tt, 'hos').forEach((r) => { hos[r.hos] = r; });
check('hours of service as the trip planner has them: 11 driving, 30 minutes after 8, 10 off', !!hos.drive && !!hos.break && !!hos.rest
  && new RegExp(`MAX_DRIVE:\\s+${hos.drive.hours} \\* 3600`).test(index) && new RegExp(`BREAK_AFTER:\\s+${hos.break.after} \\* 3600`).test(index)
  && new RegExp(`BREAK_DUR:\\s+${hos.break.minutes} \\* 60`).test(index) && new RegExp(`REST_DUR:\\s+${hos.rest.hours} \\* 3600`).test(index));
const ttRows = rows(tt, 'transit-miles');
const ttIssues = ttRows.filter((r) => 10 - E.computeQuote({ miles: +r['transit-miles'], pickupDate: '2026-12-01', deliveryDate: '2026-12-11', extraDayRate: 200 }).extraDays !== +r.days).map((r) => r['transit-miles']);
check('a day for every 500 miles, at five distances', ttRows.length === 5 && ttIssues.length === 0, ttIssues.join(', '));
const he = tags(tt, 'hos-example')[0] || {};
// 20 hours of driving: 11 the first day (a break after 8), 10 off, 9 the second day (a break after 8)
check('the two-day example adds up: driving, two breaks and a night off', +he['drive-hours'] === 20 && near(20 + 2 * 0.5 + 10, +he['elapsed-hours']));
check('the charge for each day past standard', new RegExp(`id="extra-day-rate" value="${(tags(tt, 'extra-day')[0] || {})['extra-day']}"`).test(index));

console.log('\n=== freight-seasons.html ===');
const fse = G['freight-seasons'];
const seasonRows = rows(fse, 'season');
const seasonIssues = seasonRows.filter((r) => {
  const year = reeferYear(r.season);
  return !(E.SEASON_REGIONS.includes(r.season) && near(Math.max(...year), +r.peak) && year.indexOf(Math.max(...year)) + 1 === +r['peak-month']);
}).map((r) => r.season);
check('nine produce and storage markets: the month each peaks and how far, for reefers', seasonRows.length === 9 && seasonIssues.length === 0, seasonIssues.join(', '));
const natIssues = tags(fse, 'national').filter((r) => {
  const year = nationalYear(r.national);
  return !(near(Math.max(...year), +r.peak) && year.indexOf(Math.max(...year)) + 1 === +r['peak-month'] && near(Math.min(...year), +r.low));
}).map((r) => r.national);
check('the national pattern for vans and flatbeds: peak month, peak and low', tags(fse, 'national').length === 2 && natIssues.length === 0, natIssues.join(', '));
const fseHol = rows(fse, 'holiday');
const fseHolIssues = fseHol.filter((r) => !(E.HOLIDAY_IDS.includes(r.holiday) && near(mult({ holidays: [r.holiday] }).holidays, +r.mult))).map((r) => r.holiday);
check('the four holiday and enforcement weeks it lists', fseHol.length === 4 && fseHolIssues.length === 0, fseHolIssues.join(', '));

console.log('\n=== The examples on the multi-stop, bulk and lane tracker pages ===');
const msPage = read('multistop.html'), lanesPage = read('lanes.html');
const intro = (html) => (html.match(/<section class="tool-intro"[\s\S]*?<\/section>/) || [''])[0];
const ms = tags(intro(msPage), 'ms-example')[0] || {};
const msLine = +ms.miles * +ms.rate, msStops = +ms['extra-stops'] * +ms['stop-fee'], msMargin = (msLine + msStops) * +ms.margin / 100;
check('multi-stop: three legs make the miles; linehaul, stop fees and margin make the total', near(80 + 150 + 170, +ms.miles) && ['80 mi', '150 mi', '170 mi'].every((x) => intro(msPage).includes(x))
  && near(msLine + msStops + msMargin, +ms.total, 0.005) && intro(msPage).includes('$1,120') && intro(msPage).includes('$300') && intro(msPage).includes('$213')
  && intro(msPage).includes('$1,633') && intro(msPage).includes(`$${(+ms.total / +ms.miles).toFixed(2)}`), JSON.stringify(ms));
check('…with the builder’s own stop fee', new RegExp(`id="ms-stop-fee" value="${ms['stop-fee']}"`).test(msPage));
const be = tags(intro(bulkPage), 'bulk-example')[0] || {};
check('bulk: the rate per cwt the target needs, what the offer pays per mile, and how far short it is', near(+be.miles * +be.target / +be.cwt, +be.required, 0.005)
  && near(+be.offer * +be.cwt, +be['offer-total'], 0.005) && near(+be['offer-total'] / +be.miles, +be['offer-rpm'], 0.005)
  && near((+be.required - +be.offer) * +be.cwt, +be.short, 0.005) && intro(bulkPage).includes('$5.70') && intro(bulkPage).includes('$2,625') && intro(bulkPage).includes('$225'), JSON.stringify(be));
const laneRows = tags(intro(lanesPage), 'lane-month');
const laneIssues = laneRows.filter((r) => {
  const h = E.RATES.history.find((x) => x.label === r['lane-month']);
  return !(h && h.regions.midwest.van === +r.midwest && h.regions.national.van === +r.national);
}).map((r) => r['lane-month']);
check('lane tracker: the Midwest and national van rates are the months’ own (rates.json history)', laneRows.length === 4 && laneIssues.length === 0, laneIssues.join(', '));
check('…from the first month on record to the last', laneRows[0]['lane-month'] === E.RATES.history[0].label
  && E.RATES.history.some((h) => h.label === laneRows[3]['lane-month']) && (intro(lanesPage).match(/<polyline /g) || []).length === 2);
for (const [file, html] of [['multistop.html', msPage], ['bulk.html', bulkPage], ['lanes.html', lanesPage]]) {
  check(`${file}: at least 250 words for a visitor to read, the starting price is the Pro plan’s, and no ads`, words(intro(html)).length >= 250
    && intro(html).includes(`Plans start at ${PLAN_PRICE.pro.month} a month`) && !html.includes('ads.js'), `${words(intro(html)).length} words`);
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
