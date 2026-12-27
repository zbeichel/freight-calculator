// tests/diesel_test.js — the diesel-price function: this week's price for one region (the
// calculator, multi-stop and bulk pages) and weekly history for the US average and the five
// EIA regions (Market Rates page). EIA is replaced by a stub; no network.
// Run from the repository root:
//   node tests/diesel_test.js
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
let failures = 0;
const check = (label, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail && !cond ? '  — ' + detail : ''}`); if (!cond) failures++; };

const fn = require(path.join(ROOT, 'netlify/functions/diesel-price.js'));
const { SERIES } = fn._internal;
const CODES = Object.keys(SERIES);

// Weekly EIA rows for every series, newest first or oldest first as asked, like the real API.
function weeks(n, endIso) {
  const end = Date.parse(endIso + 'T00:00:00Z');
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(end - i * 7 * 86400000).toISOString().slice(0, 10));
  return out;
}
const PRICE = (code, i) => 3.5 + CODES.indexOf(code) * 0.1 + i * 0.01;
function eiaRows(n, endIso) {
  const rows = [];
  weeks(n, endIso).forEach((period, i) => CODES.forEach((code) => rows.push({ period, series: SERIES[code], value: String(PRICE(code, i).toFixed(3)), units: '$/GAL' })));
  return rows;
}

// calls: what EIA was asked. savedCalls: reads of the saved price (the published Market News
// updates), which answer with `saved`: rows, a status, or 'down' for a network failure.
let calls = [];
let savedCalls = [];
let reply = null;
let saved = 503;
const news = (week, now, extra) => ({ week_of: week, glance: [{ measure: 'Van spot rate ($/mi)', now: '$2.41' }, { measure: 'Diesel U.S. average ($/gal)', now, week: '-$0.229', year: '+$1.242' }].concat(extra || []) });
global.fetch = async (url) => {
  if (url.includes('supabase.co')) {
    savedCalls.push(url);
    if (saved === 'down') throw new Error('network down');
    return typeof saved === 'number' ? { ok: false, status: saved, json: async () => ({}) } : { ok: true, status: 200, json: async () => saved };
  }
  if (reply === 'down') throw new Error('fetch failed');
  calls.push(url);
  const r = typeof reply === 'function' ? reply(url) : reply;
  // text: the raw body, for an error EIA answers with (JSON, or an HTML page)
  return { ok: r.status === 200, status: r.status, json: async () => r.body, text: async () => (r.text !== undefined ? r.text : JSON.stringify(r.body)) };
};
const run = async (q) => { const res = await fn.handler({ queryStringParameters: q }); return { ...res, json: JSON.parse(res.body) }; };

(async () => {
  process.env.EIA_API_KEY = 'test-key';

  console.log('\n=== This week, one region ===');
  reply = (url) => {
    const desc = /sort\[0\]\[direction\]=desc/.test(url);
    const code = CODES.find((c) => url.includes(SERIES[c]));
    const rows = eiaRows(2, '2026-11-09').filter((r) => r.series === SERIES[code]);
    return { status: 200, body: { response: { data: desc ? rows.reverse() : rows } } };
  };
  calls = [];
  let r = await run({});
  check('US average by default: price, period, last week', r.statusCode === 200 && r.json.region === 'NUS' && r.json.period === '2026-11-09'
    && r.json.price === PRICE('NUS', 1) && r.json.previous === PRICE('NUS', 0) && r.json.previousPeriod === '2026-11-02', JSON.stringify(r.json));
  check('asks EIA for the two newest weeks of that series only', calls.length === 1 && calls[0].includes(SERIES.NUS) && /length=2/.test(calls[0]) && !calls[0].includes(SERIES.R10));
  check('cached: 30 minutes in the browser, an hour at Netlify', r.headers['Cache-Control'] === 'public, max-age=1800' && /durable, max-age=3600/.test(r.headers['Netlify-CDN-Cache-Control']));
  r = await run({ region: 'R30' });
  check('a region (Gulf Coast)', r.statusCode === 200 && r.json.region === 'R30' && r.json.price === PRICE('R30', 1));
  r = await run({ region: 'XX' });
  check('an unknown region is refused', r.statusCode === 400 && r.json.error === 'Invalid region');

  console.log('\n=== Weekly history ===');
  reply = (url) => ({ status: 200, body: { response: { data: eiaRows(70, '2026-11-09') } } });
  calls = [];
  r = await run({ history: '1' });
  const w = r.json.weeks || [];
  check('one EIA call for all six series, from a start date, oldest first', calls.length === 1 && CODES.every((c) => calls[0].includes(SERIES[c]))
    && /&start=\d{4}-\d{2}-\d{2}/.test(calls[0]) && /direction\]=asc/.test(calls[0]), calls[0]);
  check('60 weeks by default, oldest first, ending with the latest week', w.length === 60 && w[0].period < w[59].period && w[59].period === '2026-11-09' && r.json.latest === '2026-11-09', `${w.length} ${w[0] && w[0].period}`);
  check('every week has the US average and the five regions', w.every((x) => CODES.every((c) => typeof x[c] === 'number')) && w[59].R50 === Number(PRICE('R50', 69).toFixed(3)), JSON.stringify(w[59]));
  check('the region names come along', r.json.regions.NUS === 'U.S. average' && r.json.regions.R10 === 'East Coast' && r.json.regions.R40 === 'Rocky Mountain');
  check('cached like the weekly price', r.headers['Cache-Control'] === 'public, max-age=1800');
  r = await run({ history: '1', weeks: '13' });
  check('weeks=13 gives 13 weeks', r.json.weeks.length === 13 && r.json.weeks[12].period === '2026-11-09');
  r = await run({ history: '1', weeks: '9999' });
  const start = Date.parse(calls[calls.length - 1].match(/&start=(\d{4}-\d{2}-\d{2})/)[1] + 'T00:00:00Z');
  const back = Math.round((Date.now() - start) / (7 * 86400000));
  check('weeks is capped at 104 (asks EIA for about two years)', back >= 104 && back <= 106 && r.json.weeks.length === 70, `${back} weeks back`);
  r = await run({ history: '1', weeks: 'abc' });
  check('a bad weeks value uses 60', r.json.weeks.length === 60);

  reply = () => ({ status: 200, body: { response: { data: eiaRows(3, '2026-11-09').concat([{ period: '2026-11-16', series: SERIES.R10, value: '' }, { period: '2026-11-16', series: 'SOMETHING_ELSE', value: '4.1' }]) } } });
  r = await run({ history: '1' });
  check('blank values and other series are left out; a week needs the US average', r.json.weeks.length === 3 && r.json.latest === '2026-11-09');

  console.log('\n=== Errors ===');
  reply = () => ({ status: 503, body: {} });
  r = await run({ history: '1' });
  check('EIA down: 502 and the reason, not cached', r.statusCode === 502 && /HTTP 503/.test(r.json.error) && !r.headers['Cache-Control']);
  reply = () => ({ status: 200, body: { response: { data: [] } } });
  r = await run({});
  check('no rows: 502', r.statusCode === 502 && r.json.error === 'No data');

  console.log('\n=== When EIA refuses the call: its reason, never the key ===');
  const KEY = 'AbCdEf0123456789AbCdEf0123456789AbCdEf01';
  process.env.EIA_API_KEY = KEY;
  const leaks = (res) => res.body.includes(KEY) || /api_key=(?!\[key\])/.test(res.body) || res.body.includes('api.eia.gov');
  reply = () => ({ status: 403, text: JSON.stringify({ error: { code: 'API_KEY_INVALID', message: 'An invalid api_key was supplied. Get one at https://www.eia.gov/opendata/register.php' } }) });
  for (const [label, q] of [['one region', {}], ['history', { history: '1' }]]) {
    r = await run(q);
    check(`${label}: 502 with EIA's code and message`, r.statusCode === 502 && r.json.eia && r.json.eia.status === 403 && r.json.eia.code === 'API_KEY_INVALID'
      && /^An invalid api_key was supplied/.test(r.json.eia.message) && /^EIA returned HTTP 403: API_KEY_INVALID\. An invalid api_key was supplied/.test(r.json.error)
      && !r.headers['Cache-Control'] && !leaks(r), r.body);
  }
  reply = () => ({ status: 403, text: `<!DOCTYPE html><html><head><title>API key missing</title></head><body>\n<h1>API_KEY_MISSING</h1>\n<p>No api_key was supplied.  Please <a href="/opendata/">register</a> for one.</p><p>More.</p></body></html>` });
  r = await run({});
  check('an HTML error page: its heading and first sentence, without the tags', r.statusCode === 502 && r.json.eia.code === 'API_KEY_MISSING'
    && r.json.eia.message === 'No api_key was supplied. Please register for one.' && r.json.error === 'EIA returned HTTP 403: API_KEY_MISSING. No api_key was supplied. Please register for one.', r.body);
  reply = (url) => ({ status: 403, text: JSON.stringify({ error: `Forbidden: key ${KEY} is not allowed`, code: 403, request: url }) });
  for (const q of [{}, { history: '1' }]) {
    r = await run(q);
    check(`EIA echoing the key back (${q.history ? 'history' : 'one region'}): the key is cut out, and the request URL is never passed on`, r.statusCode === 502 && !leaks(r)
      && r.json.eia.message === 'Forbidden: key [key] is not allowed' && r.json.eia.code === '403', r.body);
  }
  reply = (url) => ({ status: 400, text: `Bad request for ${url}` });
  r = await run({});
  check('plain text that quotes the request: the address is cut out, key and all', r.statusCode === 502 && !leaks(r) && r.json.eia.message === 'Bad request for [request]', r.body);
  reply = () => ({ status: 400, text: 'Bad parameter api_key=' + KEY.slice(0, 20) + ' (too short)' });
  r = await run({});
  check('a partial key after api_key= is blanked too', r.statusCode === 502 && !r.body.includes(KEY.slice(0, 20)) && r.json.eia.message === 'Bad parameter api_key=[key] (too short)', r.body);
  reply = () => ({ status: 403, text: '<html><body>' + 'x'.repeat(5000) + '</body></html>' });
  r = await run({});
  check('a page with nothing to quote: just the status', r.statusCode === 502 && r.json.error === 'EIA returned HTTP 403' && r.json.eia.code === null && r.json.eia.message === null, r.body);
  reply = () => ({ status: 403, text: 'y'.repeat(5000) });
  r = await run({});
  check('a long answer is cut short', r.json.eia.message.length <= 300 && r.body.length < 1000, String(r.body.length));
  reply = () => ({ status: 503, text: '' });
  r = await run({});
  check('an empty answer: just the status', r.statusCode === 502 && r.json.error === 'EIA returned HTTP 503', r.body);

  console.log('\n=== The key as pasted ===');
  process.env.EIA_API_KEY = `  ${KEY}\n`;
  calls = [];
  reply = () => ({ status: 200, body: { response: { data: eiaRows(2, '2026-11-09').filter((x) => x.series === SERIES.NUS).reverse() } } });
  r = await run({});
  check('spaces and a line break pasted around the key are trimmed before EIA is asked', r.statusCode === 200 && calls.length === 1 && calls[0].includes(`api_key=${KEY}&`) && !/api_key=(\s|%20|%0A)/.test(calls[0]), calls[0] && calls[0].replace(KEY, '[key]'));
  calls = [];
  r = await run({ history: '1' });
  check('…for history too', calls.length === 1 && calls[0].includes(`api_key=${KEY}&`));
  process.env.EIA_API_KEY = '   ';
  calls = [];
  r = await run({});
  check('a key that is only spaces counts as not set: 500, EIA not asked', r.statusCode === 500 && /EIA_API_KEY/.test(r.json.error) && calls.length === 0, r.body);
  delete process.env.EIA_API_KEY;
  r = await run({ history: '1' });
  check('no EIA key: 500', r.statusCode === 500 && /EIA_API_KEY/.test(r.json.error));

  console.log('\n=== The saved price, when the live one fails ===');
  process.env.EIA_API_KEY = KEY;
  const DENIED = { status: 403, text: '<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY><H1>Access Denied</H1>\nYou don\'t have permission to access "http&#58;&#47;&#47;api&#46;eia&#46;gov&#47;v2&#47;" on this server.<P>Reference&#32;&#35;18&#46;abc</P></BODY></HTML>' };
  const liveRows = { status: 200, body: { response: { data: eiaRows(2, '2026-11-09').filter((x) => x.series === SERIES.NUS).reverse() } } };
  saved = [news('2026-12-21', '$4.786'), news('2026-12-14', '$5.015'), news('2026-12-07', '$5.286')];

  reply = () => liveRows; savedCalls = [];
  r = await run({});
  check('EIA answering: the live price, and the saved one is never read', r.statusCode === 200 && r.json.price === PRICE('NUS', 1) && r.json.saved === undefined && savedCalls.length === 0, r.body);

  reply = () => DENIED; calls = []; savedCalls = [];
  r = await run({});
  check('EIA refusing: 200 with the newest published U.S. average and its week', r.statusCode === 200 && r.json.price === 4.786 && r.json.period === '2026-12-21'
    && r.json.region === 'NUS' && r.json.seriesId === SERIES.NUS && r.json.saved === true && r.json.asked === 'NUS', r.body);
  check('…with last week\'s, from the update before it', r.json.previous === 5.015 && r.json.previousPeriod === '2026-12-14', r.body);
  check('…and why the live price failed, without the key', /^EIA returned HTTP 403: Access Denied/.test(r.json.liveError) && r.json.eia.status === 403 && !leaks(r), r.body);
  check('EIA was asked first, then the published updates, newest first', calls.length === 1 && savedCalls.length === 1
    && /market_updates\?/.test(savedCalls[0]) && /status=eq\.published/.test(savedCalls[0]) && /order=week_of\.desc/.test(savedCalls[0]), savedCalls[0]);
  check('cached for ten minutes at most, not the live hour, and never served stale', r.headers['Cache-Control'] === 'public, max-age=300'
    && r.headers['Netlify-CDN-Cache-Control'] === 'public, durable, max-age=600', JSON.stringify(r.headers));

  r = await run({ region: 'R30' });
  check('a region asked for: the U.S. average, said to be the U.S. average, with what was asked', r.statusCode === 200 && r.json.price === 4.786
    && r.json.region === 'NUS' && r.json.seriesId === SERIES.NUS && r.json.asked === 'R30' && r.json.saved === true, r.body);
  r = await run({ region: 'XX' });
  check('an unknown region is still refused', r.statusCode === 400);
  savedCalls = [];
  r = await run({ history: '1' });
  check('history has no saved copy: 502 with EIA\'s reason, as before', r.statusCode === 502 && /Access Denied/.test(r.json.error) && savedCalls.length === 0, r.body);

  for (const [label, how] of [['EIA down (503)', () => ({ status: 503, text: '' })], ['EIA with no rows', () => ({ status: 200, body: { response: { data: [] } } })], ['EIA unreachable', 'down']]) {
    reply = how;
    r = await run({});
    check(`${label}: the saved price`, r.statusCode === 200 && r.json.saved === true && r.json.price === 4.786 && typeof r.json.liveError === 'string' && r.json.liveError.length > 0, r.body);
  }
  delete process.env.EIA_API_KEY; calls = [];
  r = await run({});
  check('no EIA key: the saved price, EIA not asked', r.statusCode === 200 && r.json.saved === true && r.json.price === 4.786 && /EIA_API_KEY/.test(r.json.liveError) && calls.length === 0, r.body);
  process.env.EIA_API_KEY = KEY;
  reply = () => DENIED;

  saved = [news('2026-12-21', '$4.786'), news('2026-12-07', '$5.286')];
  r = await run({});
  check('a skipped week: no "last week" is made up', r.json.price === 4.786 && r.json.previous === null && r.json.previousPeriod === null, r.body);
  saved = [{ week_of: '2026-12-21', glance: [{ measure: 'Van spot rate ($/mi)', now: '$2.41' }] }, news('2026-12-14', 'n/a'), news('2026-12-07', '$5.286')];
  r = await run({});
  check('updates without the figure are passed over for the newest that has it', r.statusCode === 200 && r.json.price === 5.286 && r.json.period === '2026-12-07', r.body);
  saved = [{ week_of: '2026-12-21', glance: [{ measure: 'Diesel, Midwest ($/gal)', now: '$4.61' }, { measure: 'Diesel futures', now: '$2.10' }, { measure: 'Diesel U.S. average ($/gal)', now: '$47.86' }] }];
  r = await run({});
  check('a regional figure, another diesel measure or an impossible price is not taken for it', r.statusCode === 502 && /Access Denied/.test(r.json.error), r.body);
  for (const [label, what] of [['nothing published', []], ['the updates can\'t be read (500)', 500], ['the updates can\'t be reached', 'down'], ['an answer that isn\'t a list', { message: 'no' }]]) {
    saved = what;
    r = await run({});
    check(`${label}: 502 with EIA's reason, not cached`, r.statusCode === 502 && /^EIA returned HTTP 403: Access Denied/.test(r.json.error) && r.json.eia.status === 403 && !r.headers['Cache-Control'], r.body);
  }
  saved = 503;
  delete process.env.EIA_API_KEY;

  console.log(failures ? `\n${failures} DIESEL CHECK(S) FAILED` : '\nALL DIESEL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
