// Netlify serverless function — proxies EIA API to avoid CORS
// Deploy to: netlify/functions/diesel-price.js in your GitHub repo
// Set EIA_API_KEY as an environment variable in Netlify dashboard:
//   Site configuration → Environment variables → Add variable
//   Key: EIA_API_KEY   Value: your_eia_key_here
//
// Two ways to call it:
//   ?region=NUS (default) or R10…R50 → this week's price and last week's, for one region
//     { price, period, region, seriesId, previous, previousPeriod }
//   ?history=1[&weeks=60] → weekly prices for the US average and the five EIA regions,
//     oldest week first (Market Rates page)
//     { regions: { NUS: 'U.S. average', … }, latest, weeks: [{ period, NUS, R10, … }, …] }
// EIA posts a new week on Monday afternoons; answers are cached for an hour.
// When EIA refuses the call, the answer is 502 with EIA's reason and never the key:
//     { error: 'EIA returned HTTP 403: <code>. <message>', eia: { status, code, message } }

const SERIES = {
  R10: 'EMD_EPD2D_PTE_R10_DPG', // East Coast
  R20: 'EMD_EPD2D_PTE_R20_DPG', // Midwest
  R30: 'EMD_EPD2D_PTE_R30_DPG', // Gulf Coast
  R40: 'EMD_EPD2D_PTE_R40_DPG', // Rocky Mountain
  R50: 'EMD_EPD2D_PTE_R50_DPG', // West Coast
  NUS: 'EMD_EPD2D_PTE_NUS_DPG', // National Average
};
const REGION_NAME = {
  NUS: 'U.S. average', R10: 'East Coast', R20: 'Midwest', R30: 'Gulf Coast', R40: 'Rocky Mountain', R50: 'West Coast',
};
const BASE = 'https://api.eia.gov/v2/petroleum/pri/gnd/data/';
const DAY = 86400000;

// Successful answers are cached by the browser for 30 minutes and by Netlify's CDN for an
// hour (served stale for up to a day while it refreshes), so EIA sees a handful of calls.
const CACHED = {
  'Content-Type': 'application/json',
  'Cache-Control': 'public, max-age=1800',
  'Netlify-CDN-Cache-Control': 'public, durable, max-age=3600, stale-while-revalidate=86400',
};
const json = (statusCode, body, headers) => ({ statusCode, headers: headers || { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Why EIA refused, in EIA's own words, for the error this function answers with: the code and
// message from its JSON ({ error: { code, message } } or { error, code }), or the heading and
// first sentence of the HTML page it sends for some errors (a missing key, for one). The API
// key never goes out, nor the request: the key, any api_key=… and the request's address are cut
// from whatever EIA echoes back.
function clip(text, apiKey, max) {
  let t = String(text == null ? '' : text);
  for (const k of [apiKey, encodeURIComponent(apiKey || '')]) if (k) t = t.split(k).join('[key]');
  t = t.replace(/(https?:)?\/\/api\.eia\.gov[^\s"'<>]*/gi, '[request]').replace(/api_key=[^&\s"'<>]*/gi, 'api_key=[key]').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
function tagText(html, tag) {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(html);
  return m ? m[1].replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'") : '';
}
function eiaReason(body, apiKey) {
  const raw = String(body == null ? '' : body).trim();
  if (!raw) return { code: null, message: null };
  let code = '', message = '';
  try {
    const d = JSON.parse(raw);
    const e = d && d.error;
    if (e && typeof e === 'object') { code = e.code; message = e.message; }
    else { code = d && d.code; message = typeof e === 'string' ? e : d && d.message; }
  } catch (err) {
    if (/<[a-z!]/i.test(raw)) {
      code = tagText(raw, 'h1') || tagText(raw, 'h2') || tagText(raw, 'title');
      message = tagText(raw, 'p');
    } else message = raw;
  }
  return { code: clip(code, apiKey, 80) || null, message: clip(message, apiKey, 300) || null };
}
// An Error for an answer EIA refused: "EIA returned HTTP 403: API_KEY_MISSING. No api_key was supplied."
async function eiaError(resp, apiKey) {
  let body = '';
  try { body = typeof resp.text === 'function' ? await resp.text() : ''; } catch (e) {}
  const reason = eiaReason(body, apiKey);
  const said = [reason.code, reason.message].filter(Boolean).join('. ');
  const err = new Error(`EIA returned HTTP ${resp.status}` + (said ? `: ${said}` : ''));
  err.eia = { status: resp.status, code: reason.code, message: reason.message };
  return err;
}

// The weekly rows EIA returns for several series, as one row per week, oldest first.
function weeksFromRows(rows) {
  const byPeriod = new Map();
  const code = Object.fromEntries(Object.entries(SERIES).map(([k, v]) => [v, k]));
  for (const r of rows || []) {
    const key = code[r.series];
    const v = parseFloat(r.value);
    if (!key || !r.period || !Number.isFinite(v)) continue;
    if (!byPeriod.has(r.period)) byPeriod.set(r.period, { period: r.period });
    byPeriod.get(r.period)[key] = Math.round(v * 1000) / 1000;
  }
  return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
}

async function history(event, apiKey) {
  const asked = parseInt(event.queryStringParameters?.weeks, 10);
  const weeks = Math.min(104, Math.max(4, Number.isFinite(asked) ? asked : 60));
  const start = new Date(Date.now() - (weeks * 7 + 6) * DAY).toISOString().slice(0, 10);
  const url = BASE + `?api_key=${apiKey}&frequency=weekly&data[0]=value`
    + Object.values(SERIES).map((s) => `&facets[series][]=${s}`).join('')
    + `&start=${start}&sort[0][column]=period&sort[0][direction]=asc&length=5000`;
  const resp = await fetch(url);
  if (!resp.ok) throw await eiaError(resp, apiKey);
  const data = await resp.json();
  const all = weeksFromRows(data?.response?.data).filter((w) => Number.isFinite(w.NUS));
  if (!all.length) throw new Error('No data');
  const list = all.slice(-weeks);
  return json(200, { regions: REGION_NAME, latest: list[list.length - 1].period, weeks: list }, CACHED);
}

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  // Trimmed: a space or line break pasted in with the key makes EIA refuse it
  const apiKey = String(process.env.EIA_API_KEY || '').trim();
  const wantsHistory = q.history !== undefined && q.history !== '0' && q.history !== 'false';

  const region = q.region || 'NUS';
  const seriesId = SERIES[region];
  if (!wantsHistory && !seriesId) return json(400, { error: 'Invalid region' });
  if (!apiKey) return json(500, { error: 'EIA_API_KEY not configured' });

  try {
    if (wantsHistory) return await history(event, apiKey);

    const url = BASE
      + `?api_key=${apiKey}`
      + `&frequency=weekly`
      + `&data[0]=value`
      + `&facets[series][]=${seriesId}`
      + `&sort[0][column]=period`
      + `&sort[0][direction]=desc`
      + `&length=2`;
    const resp = await fetch(url);
    if (!resp.ok) throw await eiaError(resp, apiKey);
    const data = await resp.json();

    const rows = data?.response?.data;
    if (!rows || rows.length === 0) throw new Error('No data');

    const latest = rows[0];
    const price = parseFloat(latest.value);
    const period = latest.period;
    // The week before, for the weekly change on the Market Rates page.
    const before = rows[1] ? parseFloat(rows[1].value) : NaN;

    if (isNaN(price)) throw new Error('Invalid price');

    return json(200, {
      price, period, region, seriesId,
      previous: isNaN(before) ? null : before,
      previousPeriod: rows[1] ? rows[1].period : null,
    }, CACHED);
  } catch (err) {
    // err.eia: what EIA said when it refused ({ status, code, message }), never the key
    return json(502, err.eia ? { error: err.message, eia: err.eia } : { error: err.message });
  }
};

exports._internal = { SERIES, REGION_NAME, weeksFromRows, eiaReason };
