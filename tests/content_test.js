// tests/content_test.js — the reading pages (about.html, how-rates-work.html) and the
// calculator's "About" text: each page is complete and linked, and every number
// how-rates-work.html publishes is the one the calculator uses. Its table rows carry the
// numbers in data- attributes; they're checked here against netlify/lib/quote-engine.js
// (truckload, which tests/quote_parity_test.js holds to index.html), rates.json and the
// LTL tables in index.html. Change a multiplier and this test says which row to update.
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

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
