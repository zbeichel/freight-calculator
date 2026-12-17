// tests/plans_test.js — the paid plans and the January 1, 2027 changeover:
// daily limits (routes.js), checkout, plan switches (change-plan.js), the
// Stripe webhook, verify-pro and the scheduled apply-plan-changes job.
// Stripe, Supabase and Google are stubbed: nothing leaves this machine.
// Run from the repository root: node tests/plans_test.js
const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { EventEmitter } = require('events');
const fn = (name) => path.join(__dirname, '..', 'netlify/functions', name);

let passed = 0;
function ok(cond, label, detail) {
  assert.ok(cond, label + (detail ? ' — ' + detail : ''));
  passed++;
  console.log('PASS  ' + label);
}

// ── https stub (create-checkout, change-plan, stripe-webhook, verify-pro) ──
let calls = [];
let respond = () => ({ status: 500, body: {} });
function fakeRequest(opts, cb) {
  const req = new EventEmitter();
  let body = '';
  req.write = (chunk) => { body += chunk; };
  req.end = () => setImmediate(() => {
    const call = { method: opts.method || 'GET', host: opts.hostname, path: opts.path, body };
    calls.push(call);
    const r = respond(call);
    const res = new EventEmitter();
    res.statusCode = r.status;
    cb(res);
    res.emit('data', typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    res.emit('end');
  });
  return req;
}
https.request = fakeRequest;
https.get = (opts, cb) => { const r = fakeRequest({ ...opts, method: 'GET' }, cb); r.end(); return r; };

// ── fetch stub (routes.js, the webhook's subscription read, apply-plan-changes) ──
let fcalls = [];
let fetchRespond = () => { throw new Error('unexpected fetch'); };
global.fetch = async (url, opts = {}) => {
  url = String(url);
  fcalls.push({ url, opts });
  const r = fetchRespond(url, opts);
  const status = r.status || 200;
  return { ok: status < 400, status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
};

process.env.GMAPS_API_KEY = 'k';
process.env.SUPABASE_SERVICE_KEY = 'svc';
process.env.STRIPE_SECRET_KEY = 'sk_test_x';
process.env.STRIPE_PRICE_ID = 'price_original';   // the original $4.99 Pro price
process.env.STRIPE_PRICE_ID_PRO = 'price_pro';     // new $9.99 Pro
process.env.STRIPE_PRICE_ID_TEAM = 'price_team';   // $24.99 Team (the plan's key is 'max')
process.env.STRIPE_PRICE_ID_PRO_YEARLY = 'price_pro_year';     // $99/year
process.env.STRIPE_PRICE_ID_TEAM_YEARLY = 'price_team_year';   // $249/year
// The plans that were retired into Team; their prices can stay set
process.env.STRIPE_PRICE_ID_PLUS = 'price_plus';
process.env.STRIPE_PRICE_ID_MAX = 'price_max';
process.env.STRIPE_PRICE_ID_API = 'price_api';
process.env.STRIPE_PRICE_ID_PLUS_YEARLY = 'price_plus_year';
process.env.STRIPE_PRICE_ID_MAX_YEARLY = 'price_max_year';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

const realNow = Date.now;
const at = (iso) => { Date.now = () => Date.parse(iso); };
const secs = (iso) => Date.parse(iso) / 1000;
const JAN1 = '2027-01-01T05:00:00.000Z';

(async () => {
  // ═══ routes.js — daily quotes per plan ═════════════════════════════════════
  const routes = require(fn('routes.js'));
  let proRow = null;
  let laneAllowed = true;
  let seatOn = null;   // a team owner whose plan user-1 has a seat on (effective_account)
  fetchRespond = (url) => {
    if (url.endsWith('/auth/v1/user')) return { body: { id: 'user-1' } };
    if (url.includes('/rest/v1/rpc/effective_account')) {
      return { body: { account_id: seatOn || 'user-1', role: seatOn ? 'member' : null, seated: !!seatOn, owner_id: seatOn, team_size: seatOn ? 3 : 1, row: proRow } };
    }
    if (url.includes('/rest/v1/rpc/record_lane_usage')) return { body: { allowed: laneAllowed, used: laneAllowed ? 7 : 100 } };
    if (url.includes('/rest/v1/rpc/lanes_used_today')) return { body: 42 };
    if (url.startsWith('https://routes.googleapis.com/')) return { body: { routes: [{ distanceMeters: 1609, duration: '60s' }] } };
    throw new Error('unexpected fetch ' + url);
  };
  async function run(row, nowIso, allowed = true) {
    proRow = row; laneAllowed = allowed; fcalls = []; at(nowIso);
    const res = await routes.handler({
      httpMethod: 'POST',
      headers: { 'x-nf-client-connection-ip': '198.51.100.7', ...(row ? { authorization: 'Bearer tok' } : {}) },
      body: JSON.stringify({ origin: 'Lancaster, PA', destination: 'New York, NY' }),
    });
    Date.now = realNow;
    return JSON.parse(res.body);
  }
  const rpc = () => fcalls.filter((c) => c.url.includes('record_lane_usage')).map((c) => JSON.parse(c.opts.body));
  const google = () => fcalls.filter((c) => c.url.startsWith('https://routes.googleapis.com/')).length;
  const active = (extra) => ({ is_active: true, plan: 'pro', grandfathered: false, billing_period_start: '2026-11-20T10:00:00Z', stripe_subscription_id: 'sub_1', ...extra });

  await run(null, '2026-11-21T15:00:00Z');
  ok(rpc()[0].p_limit === 5 && rpc()[0].p_identity === 'ip:198.51.100.7', 'free: 5 quotes a day, counted by IP');
  let r = await run(null, '2026-11-21T15:00:00Z', false);
  ok(r.limit && r.plan === 'free' && google() === 0, 'free over the limit: Pro offered, no Google call');
  await run(active(), '2026-11-21T15:00:00Z');
  ok(rpc()[0].p_limit === 100 && rpc()[0].p_identity === 'user:user-1', 'new Pro subscriber: 100 a day from the start');
  r = await run(active(), '2026-11-21T15:00:00Z', false);
  ok(r.plan === 'pro' && /Team plan \(\$24\.99\/mo\)/.test(r.error) && /300 a day/.test(r.error) && !/Pro Plus|Pro Max/.test(r.error) && google() === 0,
     'Pro over the limit: offers the Team plan');
  for (const [plan, limit] of [['max', 300], ['plus', 300], ['api', 300], ['unlimited', 100]]) {
    await run(active({ plan }), '2026-11-21T15:00:00Z');
    ok(rpc()[0].p_limit === limit, `${plan}: ${limit} a day` + (plan === 'plus' || plan === 'api' ? ' (a retired plan reads as Team)' : ''));
  }
  r = await run(active({ plan: 'max' }), '2026-11-21T15:00:00Z', false);
  ok(r.plan === 'max' && /300 quotes/.test(r.error) && /manually/.test(r.error), 'Team over the limit: miles by hand, no upsell');

  const original = (extra) => active({ grandfathered: true, billing_period_start: null, ...extra });
  await run(original(), '2026-11-20T15:00:00Z');
  ok(rpc().length === 0 && google() === 1, 'original plan in November: unlimited');
  await run(original({ billing_period_start: '2026-12-15T10:00:00Z' }), '2026-12-20T15:00:00Z');
  ok(rpc().length === 0, 'original plan, renewed Dec 15: still unlimited');
  await run(original({ billing_period_start: '2027-01-01T00:30:00Z' }), '2027-01-02T15:00:00Z');
  ok(rpc().length === 0, 'renewed Dec 31 at 7:30 pm Eastern: unlimited until the next bill');
  await run(original({ plan: 'max', billing_period_start: '2027-01-15T10:00:00Z' }), '2027-01-16T15:00:00Z');
  ok(rpc()[0].p_limit === 300, 'first bill on or after Jan 1 (on Team): 300 a day');
  await run(original({ billing_period_start: '2027-01-15T10:00:00Z' }), '2027-01-16T15:00:00Z');
  ok(rpc()[0].p_limit === 100, 'first bill on or after Jan 1 (on Pro): 100 a day');
  await run(original({ billing_period_start: '2026-12-15T10:00:00Z' }), '2027-02-04T15:00:00Z');
  ok(rpc()[0].p_limit === 100, 'renewal never recorded: limited after the Feb 3 backstop');
  await run(original({ is_active: false }), '2026-11-20T15:00:00Z');
  ok(rpc()[0].p_limit === 5 && rpc()[0].p_identity === 'user:user-1', 'cancelled account: free limit');
  const comp = { is_active: true, plan: 'pro', grandfathered: true, billing_period_start: null, stripe_subscription_id: null };
  await run(comp, '2026-11-20T15:00:00Z');
  ok(rpc().length === 0 && google() === 1, 'comp account (coworker): unlimited now');
  await run(comp, '2027-03-01T15:00:00Z');
  ok(rpc().length === 0 && google() === 1, 'comp account: still unlimited after January (no backstop)');
  await run({ ...comp, is_active: false }, '2027-03-01T15:00:00Z');
  ok(rpc()[0].p_limit === 5, 'comp access turned off: free limit');

  // The usage meter: every answer says how many of today's quotes are used
  r = await run(active({ plan: 'max' }), '2026-11-21T15:00:00Z');
  ok(r.routes && r.usage && r.usage.used === 7 && r.usage.limit === 300 && r.usage.plan === 'max' && r.usage.trial === false,
     'usage meter: the answer says 7 of 300 used today', JSON.stringify(r.usage));
  r = await run(null, '2026-11-21T15:00:00Z', false);
  ok(r.usage && r.usage.used === 100 && r.usage.limit === 5 && r.usage.plan === 'free', 'usage meter: over the limit, still told how many');
  r = await run(comp, '2026-11-21T15:00:00Z');
  ok(r.usage && r.usage.limit === null && r.usage.used === null, 'usage meter: comp account has no limit (nothing to show)');
  async function usageOnly(row) {
    proRow = row; fcalls = []; at('2026-11-21T15:00:00Z');
    const res = await routes.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '198.51.100.7', ...(row ? { authorization: 'Bearer tok' } : {}) },
      body: JSON.stringify({ usage: true }) });
    Date.now = realNow;
    return JSON.parse(res.body);
  }
  r = await usageOnly(active());
  ok(r.usage && r.usage.used === 42 && r.usage.limit === 100 && google() === 0 && rpc().length === 0,
     'usage meter on page load: today\'s count read, nothing counted, no Google call');
  r = await usageOnly(null);
  ok(r.usage && r.usage.limit === 5 && r.usage.plan === 'free' && fcalls.some((c) => c.url.includes('lanes_used_today') && JSON.parse(c.opts.body).p_identity === 'ip:198.51.100.7'),
     'usage meter, not signed in: the 5 free quotes, counted by IP');

  // A free trial: 100 a day whatever the plan, back to the plan's own limit after it
  await run(active({ plan: 'max', trial_ends_at: '2026-11-30T10:00:00Z' }), '2026-11-21T15:00:00Z');
  ok(rpc()[0].p_limit === 100, 'free trial of Team: 100 a day during the trial');
  r = await run(active({ plan: 'max', trial_ends_at: '2026-11-30T10:00:00Z' }), '2026-11-21T15:00:00Z', false);
  ok(r.trial === true && /free trial/.test(r.error) && !/Team plan \(/.test(r.error) && r.usage.trial === true && google() === 0,
     'free trial over 100: told it\'s the trial\'s limit, no upsell');
  await run(active({ plan: 'max', trial_ends_at: '2026-11-20T10:00:00Z' }), '2026-11-21T15:00:00Z');
  ok(rpc()[0].p_limit === 300, 'trial over (paid now): the plan\'s 300 a day');

  // A team member quotes on the owner's plan and shares the owner's daily limit
  seatOn = 'owner-1';
  await run(active({ plan: 'max' }), '2026-11-21T15:00:00Z');
  ok(rpc()[0].p_limit === 300 && rpc()[0].p_identity === 'user:owner-1', 'team member: the owner\'s Team limit, counted for the whole team');
  r = await run(active({ plan: 'max' }), '2026-11-21T15:00:00Z', false);
  ok(r.plan === 'max' && /^Your team has used today's 300 quotes/.test(r.error) && google() === 0, 'team over the limit: worded for the team, no upsell');
  seatOn = null;

  // ═══ create-checkout.js ═══════════════════════════════════════════════════
  const checkout = require(fn('create-checkout.js'));
  let checkoutRow = null;
  respond = (c) => {
    if (c.path === '/auth/v1/user') return { status: 200, body: { id: 'user-1' } };
    if (c.path.startsWith('/rest/v1/pro_users')) return { status: 200, body: checkoutRow ? [checkoutRow] : [] };
    if (c.path === '/v1/checkout/sessions') return { status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_test' } };
    return { status: 404, body: {} };
  };
  const startCheckout = (plan) => checkout.handler({ httpMethod: 'POST',
    body: JSON.stringify({ userId: 'user-1', email: 'a@b.co', accessToken: 'tok', ...(plan ? { plan } : {}) }) });
  const sessionParams = () => new URLSearchParams(calls.find((c) => c.path === '/v1/checkout/sessions').body);
  for (const [plan, price, sold] of [[undefined, 'price_pro', 'pro'], ['pro', 'price_pro', 'pro'], ['max', 'price_team', 'max'],
    ['plus', 'price_pro', 'pro'], ['api', 'price_pro', 'pro']]) {
    calls = []; checkoutRow = { is_active: false };
    const res = await startCheckout(plan);
    ok(res.statusCode === 200 && sessionParams().get('line_items[0][price]') === price
       && sessionParams().get('metadata[plan]') === sold,
       `new signup, ${plan || 'no plan named'}: ${sold === 'max' ? 'Team' : 'Pro'} sold at ${price}` + (plan === 'plus' || plan === 'api' ? ' (a retired plan is never sold)' : ''));
  }
  delete process.env.STRIPE_PRICE_ID_PRO;
  calls = []; checkoutRow = null;
  await startCheckout();
  ok(sessionParams().get('line_items[0][price]') === 'price_original', 'new Pro price not set yet: Pro still sold at the original price');
  process.env.STRIPE_PRICE_ID_PRO = 'price_pro';
  calls = []; checkoutRow = { is_active: true, plan: 'pro', stripe_subscription_id: 'sub_1' };
  let res = await startCheckout('max');
  ok(res.statusCode === 409 && !calls.some((c) => c.path === '/v1/checkout/sessions'), 'already subscribed: 409, no second subscription');
  // Not active here, but the earlier subscription is still open in Stripe (a failed payment):
  // it's fixed in the billing portal, never replaced by a second subscription.
  let subStatus = 'past_due';
  const respondCheckout = respond;
  respond = (c) => c.path === '/v1/subscriptions/sub_old' && c.method === 'GET'
    ? { status: 200, body: { id: 'sub_old', status: subStatus } } : respondCheckout(c);
  checkoutRow = { is_active: false, plan: 'max', stripe_customer_id: 'cus_old', stripe_subscription_id: 'sub_old' };
  for (const st of ['past_due', 'unpaid', 'incomplete']) {
    calls = []; subStatus = st;
    res = await startCheckout('max');
    ok(res.statusCode === 409 && JSON.parse(res.body).error === 'payment_issue' && /Manage billing/.test(JSON.parse(res.body).message)
       && !calls.some((c) => c.path === '/v1/checkout/sessions'), `earlier subscription ${st}: 409 payment_issue, no second subscription`);
  }
  calls = []; subStatus = 'active';
  res = await startCheckout('max');
  ok(res.statusCode === 409 && JSON.parse(res.body).error === 'already_subscribed' && !calls.some((c) => c.path === '/v1/checkout/sessions'),
     'Stripe says active though the account doesn’t: 409, no second subscription');
  for (const st of ['canceled', 'incomplete_expired']) {
    calls = []; subStatus = st;
    res = await startCheckout('max');
    ok(res.statusCode === 200 && calls.some((c) => c.path === '/v1/checkout/sessions'), `earlier subscription ${st}: a new checkout`);
  }
  respond = (c) => c.path.startsWith('/v1/subscriptions/') ? { status: 500, body: { error: { message: 'Stripe down' } } } : respondCheckout(c);
  calls = [];
  res = await startCheckout('max');
  ok(res.statusCode === 200, 'the subscription lookup fails: checkout still opens');
  respond = respondCheckout;
  // Back to the site checkout was opened on: the dev deploy returns to dev, the live site to
  // the live site, and a host that isn't ours never gets a link.
  const fromHost = (host) => checkout.handler({ httpMethod: 'POST', headers: host ? { host } : {},
    body: JSON.stringify({ userId: 'user-1', email: 'a@b.co', accessToken: 'tok', plan: 'pro' }) });
  checkoutRow = { is_active: false };
  for (const [host, want] of [['dev--quickfreightcalculator.netlify.app', 'https://dev--quickfreightcalculator.netlify.app'],
    ['quickfreightcalc.com', 'https://quickfreightcalc.com'], ['evil.example.com', 'https://quickfreightcalc.com'], [null, 'https://quickfreightcalc.com']]) {
    calls = [];
    await fromHost(host);
    ok(sessionParams().get('success_url') === want + '/?checkout=success' && sessionParams().get('cancel_url') === want + '/signup.html?checkout=cancelled&plan=pro',
       `checkout opened from ${host || 'no host'}: Stripe's Back and success links go to ${want}`, sessionParams().get('success_url') + ' ' + sessionParams().get('cancel_url'));
  }
  calls = [];
  await checkout.handler({ httpMethod: 'POST', headers: { host: 'quickfreightcalc.com' },
    body: JSON.stringify({ userId: 'user-1', email: 'a@b.co', accessToken: 'tok', plan: 'max', interval: 'year' }) });
  ok(sessionParams().get('cancel_url') === 'https://quickfreightcalc.com/signup.html?checkout=cancelled&plan=max&interval=year',
     'Back from Stripe returns to Pricing with the plan and billing that were chosen (Team, yearly), not Pro', sessionParams().get('cancel_url'));
  calls = []; checkoutRow = { is_active: false, stripe_subscription_id: 'team' };
  res = await startCheckout('max');
  ok(res.statusCode === 200 && !calls.some((c) => c.path.startsWith('/v1/subscriptions/')), 'a team seat’s marker isn’t a Stripe subscription: no lookup');
  calls = []; checkoutRow = null; delete process.env.STRIPE_PRICE_ID_TEAM;
  res = await startCheckout('max');
  ok(res.statusCode === 503 && /Team isn't available yet/.test(JSON.parse(res.body).error) && !calls.some((c) => c.path === '/v1/checkout/sessions'),
     'Team price not set up: friendly 503, and never sold at the retired Pro Max price');
  process.env.STRIPE_PRICE_ID_TEAM = 'price_team';

  // Yearly billing
  const startYearly = (plan, interval) => checkout.handler({ httpMethod: 'POST',
    body: JSON.stringify({ userId: 'user-1', email: 'a@b.co', accessToken: 'tok', plan, interval }) });
  for (const [plan, price] of [['pro', 'price_pro_year'], ['max', 'price_team_year']]) {
    calls = []; checkoutRow = { is_active: false, stripe_customer_id: 'cus_old' };
    res = await startYearly(plan, 'year');
    ok(res.statusCode === 200 && sessionParams().get('line_items[0][price]') === price && sessionParams().get('metadata[interval]') === 'year'
       && JSON.parse(res.body).interval === 'year', `yearly ${plan}: sold at ${price}`);
  }
  calls = []; checkoutRow = null; delete process.env.STRIPE_PRICE_ID_TEAM_YEARLY;
  res = await startYearly('max', 'year');
  ok(res.statusCode === 503 && /Yearly billing for Team isn't available yet/.test(JSON.parse(res.body).error) && !calls.some((c) => c.path === '/v1/checkout/sessions'),
     'yearly price not set: friendly 503, no checkout');
  ok(JSON.stringify(require('../netlify/lib/plans.js').yearlyPlans()) === '["pro"]', 'yearlyPlans: only the plans whose yearly price is set');
  process.env.STRIPE_PRICE_ID_TEAM_YEARLY = 'price_team_year';

  // The free trial: either plan, first subscription only
  const trialDays = () => sessionParams().get('subscription_data[trial_period_days]');
  for (const [plan, interval, rowNow, days, label] of [
    ['pro', 'month', null, '7', 'first subscription, Pro: 7-day free trial'],
    ['max', 'month', null, '7', 'first subscription, Team: 7-day free trial'],
    ['max', 'year', { is_active: false }, '7', 'first subscription, Team yearly: 7-day free trial'],
    ['pro', 'month', { is_active: false, stripe_customer_id: 'cus_old' }, null, 'had a subscription before: no second trial'],
    ['max', 'month', { is_active: false, stripe_subscription_id: 'sub_old' }, null, 'an old subscription on file: no trial'],
  ]) {
    calls = []; checkoutRow = rowNow;
    res = await startYearly(plan, interval);
    ok(res.statusCode === 200 && trialDays() === days && JSON.parse(res.body).trialDays === (days ? 7 : 0)
       && (days ? sessionParams().get('payment_method_collection') === 'always'
            && sessionParams().get('subscription_data[trial_settings][end_behavior][missing_payment_method]') === 'cancel' : true),
       label);
  }

  // Yearly prices are new-plan prices, never the original plan
  const P = require('../netlify/lib/plans.js');
  ok(!P.isOriginalPlanPrice('price_team_year') && !P.isOriginalPlanPrice('price_pro_year') && P.isOriginalPlanPrice('price_original'),
     'a yearly price is a new plan, not the original $4.99 plan');
  ok(P.planForPriceIds(['price_team_year']) === 'max' && P.planForPriceIds(['price_team']) === 'max' && P.planForPriceIds(['price_pro_year']) === 'pro'
     && P.planForPriceIds(['price_original']) === 'pro',
     'prices map to their plans');
  ok(P.intervalForPriceIds(['price_team_year']) === 'year' && P.intervalForPriceIds(['price_team']) === 'month' && P.intervalForPriceIds(['price_original']) === 'month',
     'billing interval from the price');
  // The plans that were retired: a subscription or a row still on one is on Team
  ok(['price_plus', 'price_max', 'price_api', 'price_plus_year', 'price_max_year'].every((id) => P.planForPriceIds([id]) === 'max' && !P.isOriginalPlanPrice(id))
     && P.intervalForPriceIds(['price_max_year']) === 'year' && P.intervalForPriceIds(['price_api']) === 'month',
     'a subscription on a retired plan\'s price: Team, not the original plan');
  ok(P.normalizePlan('plus') === 'max' && P.normalizePlan('api') === 'max' && P.normalizePlan('max') === 'max' && P.normalizePlan('nope') === 'pro'
     && P.PLAN_NAME.max === 'Team' && JSON.stringify(P.PLANS) === '["pro","max"]',
     'two plans, Pro and Team; a row on a retired plan reads as Team');
  ok(P.chosenPlan('max') === 'max' && P.chosenPlan('pro') === 'pro' && P.chosenPlan('plus') === 'pro' && P.chosenPlan('api') === 'pro' && P.chosenPlan(null) === 'pro',
     'a January choice of a retired plan falls back to Pro: nobody is moved to a price they didn\'t pick');
  ok(P.priceIdFor('max') === 'price_team' && P.priceIdFor('max', 'year') === 'price_team_year' && P.PLAN_PRICE.max.month === '$24.99' && P.PLAN_PRICE.max.year === '$249'
     && P.PLAN_DAILY_LIMIT.max === 3 * P.PLAN_DAILY_LIMIT.pro,
     'Team: $24.99 a month or $249 a year, three times Pro\'s daily quotes');
  ok(P.teamSize({ is_active: true, plan: 'max', stripe_subscription_id: 'sub_1' }) === 3 && P.teamSize({ is_active: true, plan: 'pro', stripe_subscription_id: 'sub_1' }) === 1
     && P.teamSize({ is_active: true, plan: 'api', stripe_subscription_id: null }) === 3 && P.teamSize({ is_active: false, plan: 'max', stripe_subscription_id: 'sub_1' }) === 1,
     'team size: three on Team (and comp accounts), one on Pro');

  // ═══ change-plan.js ═══════════════════════════════════════════════════════
  const changePlan = require(fn('change-plan.js'));
  let row = null; let sub = null; let updateReply = null;
  respond = (c) => {
    if (c.path === '/auth/v1/user') return { status: 200, body: { id: 'user-1' } };
    if (c.path.startsWith('/rest/v1/pro_users') && c.method === 'GET') return { status: 200, body: row ? [row] : [] };
    if (c.path.startsWith('/rest/v1/pro_users') && c.method === 'PATCH') return { status: 204, body: '' };
    if (c.path === '/v1/subscriptions/sub_1' && c.method === 'GET') return { status: 200, body: sub };
    if (c.path === '/v1/subscriptions/sub_1' && c.method === 'POST') return updateReply(new URLSearchParams(c.body));
    return { status: 404, body: {} };
  };
  const subWith = (price, end = '2026-12-10T12:00:00Z', extra = {}) => ({ id: 'sub_1', status: 'active',
    current_period_start: secs('2026-11-10T12:00:00Z'), current_period_end: secs(end),
    items: { data: [{ id: 'si_1', price: { id: price } }] }, ...extra });
  const applied = (p) => ({ status: 200, body: { ...subWith(p.get('items[0][price]')), pending_update: null } });
  const change = async (plan) => {
    const x = await changePlan.handler({ httpMethod: 'POST', body: JSON.stringify({ userId: 'user-1', accessToken: 'tok', plan }) });
    return { code: x.statusCode, ...JSON.parse(x.body) };
  };
  const posts = () => calls.filter((c) => c.method === 'POST' && c.path === '/v1/subscriptions/sub_1');
  const update = () => new URLSearchParams(posts()[0].body);
  const patched = () => JSON.parse(calls.find((c) => c.method === 'PATCH').body);
  const paidRow = () => ({ is_active: true, plan: 'pro', stripe_subscription_id: 'sub_1' });
  at('2026-11-20T15:00:00Z');

  calls = []; row = paidRow(); sub = subWith('price_original'); updateReply = applied;
  let o = await change('max');
  ok(o.status === 'ok' && o.atRenewal === true && o.startsAt === JAN1 && posts().length === 0
     && patched().next_plan === 'max' && patched().grandfathered === true && !('plan' in patched()),
     'original plan picks Team in November: choice saved, nothing sent to Stripe or charged');
  calls = []; sub = subWith('price_original', '2027-01-10T12:00:00Z');
  o = await change('max');
  ok(o.atRenewal === true && update().get('items[0][price]') === 'price_team' && update().get('proration_behavior') === 'none'
     && !update().get('payment_behavior') && patched().plan === 'max' && patched().next_plan === 'max',
     'next bill already after Jan 1: switched to Team now, no proration, nothing charged');
  calls = []; sub = subWith('price_original', '2027-01-10T12:00:00Z', { cancel_at_period_end: true });
  o = await change('max');
  ok(o.status === 'ok' && posts().length === 0 && patched().next_plan === 'max', 'cancelling at period end: choice saved, Stripe left alone');
  for (const gone of ['plus', 'api']) {
    calls = []; sub = subWith('price_original');
    o = await change(gone);
    ok(o.code === 400 && posts().length === 0 && !calls.some((c) => c.method === 'PATCH'), `asks for the retired "${gone}" plan: refused, nothing changed`);
  }
  calls = []; sub = subWith('price_pro');
  o = await change('max');
  ok(update().get('items[0][price]') === 'price_team' && update().get('proration_behavior') === 'always_invoice' && update().get('payment_behavior') === 'pending_if_incomplete',
     'Pro → Team: prorated now, applied once paid');
  calls = []; row.plan = 'max'; sub = subWith('price_team');
  o = await change('pro');
  ok(update().get('items[0][price]') === 'price_pro' && update().get('proration_behavior') === 'create_prorations' && !update().get('payment_behavior'), 'Team → Pro: credit on next invoice');
  calls = []; row.plan = 'pro'; sub = subWith('price_pro');
  updateReply = () => ({ status: 200, body: { ...subWith('price_pro'), pending_update: { expires_at: 1 }, latest_invoice: { hosted_invoice_url: 'https://invoice.stripe.com/i/acct/inv_1' } } });
  o = await change('max');
  ok(o.status === 'needs_payment' && o.url.startsWith('https://invoice.stripe.com/') && !calls.some((c) => c.method === 'PATCH'), 'card needs attention: invoice link, plan unchanged');
  updateReply = applied;
  calls = []; sub = subWith('price_team'); row.plan = 'max';
  o = await change('max');
  ok(o.status === 'ok' && o.unchanged && posts().length === 0, 'already on that price: nothing sent to Stripe');
  calls = []; sub = subWith('price_max'); row.plan = 'max';
  o = await change('pro');
  ok(o.status === 'ok' && update().get('items[0][price]') === 'price_pro' && update().get('proration_behavior') === 'create_prorations' && patched().plan === 'pro',
     'still on the retired Pro Max price → Pro: a downgrade, credit on next invoice');
  calls = []; row = { is_active: true, plan: 'pro', stripe_subscription_id: null };
  o = await change('max');
  ok(o.code === 400 && o.error === 'not_billed_by_stripe' && !calls.some((c) => c.host === 'api.stripe.com'), 'comp account: told to contact you');
  calls = []; row = { is_active: false, stripe_subscription_id: 'sub_1' };
  o = await change('max');
  ok(o.code === 400 && o.error === 'not_subscribed', 'inactive account: must subscribe first');
  const bad = await changePlan.handler({ httpMethod: 'POST', body: JSON.stringify({ userId: 'someone-else', accessToken: 'tok', plan: 'max' }) });
  ok(bad.statusCode === 401, 'token for a different user: 401');

  // Monthly ↔ yearly
  const changeTo = async (plan, interval) => {
    const x = await changePlan.handler({ httpMethod: 'POST', body: JSON.stringify({ userId: 'user-1', accessToken: 'tok', plan, interval }) });
    return { code: x.statusCode, ...JSON.parse(x.body) };
  };
  calls = []; row = paidRow(); sub = subWith('price_pro');
  o = await changeTo('pro', 'year');
  ok(o.status === 'ok' && o.interval === 'year' && update().get('items[0][price]') === 'price_pro_year'
     && update().get('proration_behavior') === 'always_invoice' && update().get('payment_behavior') === 'pending_if_incomplete'
     && patched().billing_interval === 'year' && patched().plan === 'pro',
     'Pro monthly → yearly: the year charged now (less the unused month), applied once paid');
  calls = []; sub = subWith('price_pro_year');
  o = await changeTo('max');
  ok(update().get('items[0][price]') === 'price_team_year' && o.interval === 'year', 'yearly Pro → Team: stays yearly');
  calls = []; row.plan = 'max'; sub = subWith('price_team_year');
  o = await changeTo('max', 'month');
  ok(update().get('items[0][price]') === 'price_team' && update().get('proration_behavior') === 'always_invoice'
     && !update().get('payment_behavior') && patched().billing_interval === 'month',
     'yearly → monthly: new monthly period now, the unused year credited');
  calls = []; row = { ...paidRow(), grandfathered: true, billing_period_start: null }; sub = subWith('price_original');
  o = await changeTo('max', 'year');
  ok(o.code === 400 && o.error === 'yearly_after_january' && posts().length === 0 && !calls.some((c) => c.method === 'PATCH'),
     'original plan asks for yearly: after the January move, nothing changed');
  calls = []; row = { ...paidRow(), grandfathered: true, billing_period_start: '2027-01-12T10:00:00Z' }; sub = subWith('price_pro', '2027-02-12T10:00:00Z');
  o = await changeTo('pro', 'year');
  ok(o.status === 'ok' && update().get('items[0][price]') === 'price_pro_year', 'after the January move: yearly is available');
  calls = []; row = paidRow(); sub = subWith('price_pro'); delete process.env.STRIPE_PRICE_ID_PRO_YEARLY;
  o = await changeTo('pro', 'year');
  ok(o.code === 503 && o.error === 'not_available' && posts().length === 0, 'yearly price not set: 503, nothing changed');
  process.env.STRIPE_PRICE_ID_PRO_YEARLY = 'price_pro_year';
  const badInterval = await changePlan.handler({ httpMethod: 'POST', body: JSON.stringify({ userId: 'user-1', accessToken: 'tok', plan: 'max', interval: 'week' }) });
  ok(badInterval.statusCode === 400, 'unknown billing interval: 400');

  // On a free trial: change plans freely, nothing charged, the trial's end date kept
  calls = []; row = paidRow(); row.plan = 'max'; sub = subWith('price_team', '2026-12-01T12:00:00Z', { status: 'trialing', trial_end: secs('2026-12-01T12:00:00Z') });
  o = await changeTo('pro');
  ok(o.status === 'ok' && update().get('items[0][price]') === 'price_pro' && update().get('proration_behavior') === 'none'
     && update().get('trial_end') === String(secs('2026-12-01T12:00:00Z')) && !update().get('payment_behavior'),
     'trial of Team → Pro: nothing charged, trial still ends Dec 1');
  calls = []; row.plan = 'pro'; sub = subWith('price_pro', '2026-12-01T12:00:00Z', { status: 'trialing', trial_end: secs('2026-12-01T12:00:00Z') });
  o = await changeTo('pro', 'year');
  ok(update().get('items[0][price]') === 'price_pro_year' && update().get('proration_behavior') === 'none' && update().get('trial_end'),
     'trial, monthly → yearly: nothing charged now, the year billed when the trial ends');
  Date.now = realNow;

  // ═══ create-portal.js ═════════════════════════════════════════════════════
  const createPortal = require(fn('create-portal.js'));
  let portalRow = { stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' };
  let portalReply = () => ({ status: 200, body: { url: 'https://billing.stripe.com/p/session/x' } });
  respond = (c) => {
    if (c.path === '/auth/v1/user') return { status: 200, body: { id: 'user-1' } };
    if (c.path.startsWith('/rest/v1/pro_users')) return { status: 200, body: portalRow ? [portalRow] : [] };
    if (c.path === '/v1/billing_portal/sessions') return portalReply(new URLSearchParams(c.body));
    return { status: 404, body: {} };
  };
  const portal = async (extra = {}, userId = 'user-1') => {
    const x = await createPortal.handler({ httpMethod: 'POST', body: JSON.stringify({ userId, accessToken: 'tok', ...extra }) });
    return { code: x.statusCode, ...JSON.parse(x.body) };
  };
  const sessions = () => calls.filter((c) => c.path === '/v1/billing_portal/sessions').map((c) => new URLSearchParams(c.body));
  calls = [];
  o = await portal();
  ok(o.code === 200 && /^https:\/\/billing\.stripe\.com\//.test(o.url) && sessions().length === 1 && sessions()[0].get('customer') === 'cus_1'
     && /\/profile\.html$/.test(sessions()[0].get('return_url')) && !sessions()[0].get('flow_data[type]'),
     'Manage billing: the portal home for this customer, back to Profile afterwards');
  calls = [];
  o = await portal({ flow: 'cancel' });
  ok(o.code === 200 && sessions().length === 1 && sessions()[0].get('flow_data[type]') === 'subscription_cancel'
     && sessions()[0].get('flow_data[subscription_cancel][subscription]') === 'sub_1' && sessions()[0].get('customer') === 'cus_1',
     'Cancel subscription: the portal opens on cancelling this subscription');
  calls = [];
  portalReply = (p) => (p.get('flow_data[type]') ? { status: 400, body: { error: { message: 'This subscription is already set to cancel.' } } }
    : { status: 200, body: { url: 'https://billing.stripe.com/p/session/home' } });
  o = await portal({ flow: 'cancel' });
  ok(o.code === 200 && o.url === 'https://billing.stripe.com/p/session/home' && sessions().length === 2 && !sessions()[1].get('flow_data[type]'),
     "…and if Stripe won't open that page, the portal home opens instead");
  calls = []; portalRow = { stripe_customer_id: 'cus_1', stripe_subscription_id: null };
  portalReply = () => ({ status: 200, body: { url: 'https://billing.stripe.com/p/session/x' } });
  o = await portal({ flow: 'cancel' });
  ok(o.code === 200 && sessions().length === 1 && !sessions()[0].get('flow_data[type]'), 'no subscription on file (it ended): the portal home, for invoices and the card');
  calls = [];
  o = await portal({ flow: 'cancel' }, 'user-2');
  ok(o.code === 401 && sessions().length === 0, "someone else's account: refused, nothing sent to Stripe");
  calls = []; portalRow = null;
  o = await portal();
  ok(o.code === 400 && sessions().length === 0, 'no Stripe customer: no portal');

  // ═══ stripe-webhook.js ════════════════════════════════════════════════════
  const webhook = require(fn('stripe-webhook.js'));
  const patches = [];
  respond = (c) => {
    if (c.method === 'GET' && c.path.startsWith('/rest/v1/pro_users')) return { status: 200, body: [{ id: 'user-1', is_active: true }] };
    if (c.method === 'PATCH') { patches.push(JSON.parse(c.body)); return { status: 200, body: '' }; }
    return { status: 200, body: {} };
  };
  let newSubPrice = 'price_team';
  fetchRespond = (url) => {
    if (url.startsWith('https://api.stripe.com/v1/subscriptions/')) {
      return { body: { id: 'sub_1', current_period_start: secs('2026-11-20T10:00:00Z'), current_period_end: secs('2026-12-20T10:00:00Z'),
        items: { data: [{ price: { id: newSubPrice } }] } } };
    }
    throw new Error('unexpected fetch ' + url);
  };
  const send = (evt) => {
    const payload = JSON.stringify(evt);
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', 'whsec_test').update(`${t}.${payload}`).digest('hex');
    return webhook.handler({ httpMethod: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body: payload });
  };
  const checkoutEvent = (plan) => ({ type: 'checkout.session.completed', data: { object: { client_reference_id: 'user-1',
    customer: 'cus_1', subscription: 'sub_1', metadata: plan ? { plan } : {} } } });
  await send(checkoutEvent('max'));
  let p = patches.at(-1);
  ok(p.plan === 'max' && p.is_active === true && p.grandfathered === false && p.next_plan === 'max'
     && p.billing_period_start === '2026-11-20T10:00:00.000Z' && p.renews_at === '2026-12-20T10:00:00.000Z',
     'webhook: new Team checkout → new plan from day one, billing period recorded');
  ok(p.cancel_at === null, 'webhook: new checkout → not set to end');
  ok(p.billing_interval === 'month' && p.trial_ends_at === null && p.trial_reminder_sent_at === null, 'webhook: checkout records monthly billing, no trial');
  newSubPrice = 'price_original';
  await send(checkoutEvent());
  ok(patches.at(-1).grandfathered === true, 'webhook: checkout at the original price (new Pro price not set) → original plan');
  ok(patches.at(-1).next_plan === null, 'webhook: …with the January plan still to choose');
  const updated = (price, extra = {}) => ({ type: 'customer.subscription.updated', data: { object: { id: 'sub_1', status: 'active',
    metadata: { userId: 'user-1' }, current_period_start: secs('2026-12-15T10:00:00Z'), current_period_end: secs('2027-01-15T10:00:00Z'),
    items: { data: [{ price: { id: price } }] }, ...extra } } });
  await send(updated('price_original'));
  p = patches.at(-1);
  ok(p.plan === 'pro' && p.grandfathered === true && p.billing_period_start === '2026-12-15T10:00:00.000Z',
     'webhook: renewal on the original price → stays marked, period recorded');
  ok(p.cancel_at === null, 'webhook: renewal → not set to end');
  await send(updated('price_original', { cancel_at_period_end: true, cancel_at: secs('2027-01-15T10:00:00Z') }));
  ok(patches.at(-1).cancel_at === '2027-01-15T10:00:00.000Z' && patches.at(-1).is_active === true,
     'webhook: set to cancel at the end of the period → cancel_at recorded, still active');
  await send(updated('price_original', { cancel_at_period_end: true }));
  ok(patches.at(-1).cancel_at === '2027-01-15T10:00:00.000Z', 'webhook: …from the period end when Stripe leaves cancel_at out');
  await send(updated('price_original', { cancel_at_period_end: false, cancel_at: null }));
  ok(patches.at(-1).cancel_at === null, 'webhook: renewed again → cancel_at cleared');
  await send(updated('price_team'));
  p = patches.at(-1);
  ok(p.plan === 'max' && !('grandfathered' in p), 'webhook: new price → plan from the price, marker untouched');
  ok(p.billing_interval === 'month' && p.trial_ends_at === null, 'webhook: monthly, not on a trial');
  await send(updated('price_team_year'));
  ok(patches.at(-1).plan === 'max' && patches.at(-1).billing_interval === 'year' && !('grandfathered' in patches.at(-1)),
     'webhook: yearly Team → Team, billed yearly (not the original plan)');
  await send(updated('price_plus'));
  ok(patches.at(-1).plan === 'max' && !('grandfathered' in patches.at(-1)), 'webhook: a subscription still on a retired plan\'s price → Team, not the original plan');
  await send(updated('price_pro', { status: 'trialing', trial_end: secs('2026-12-03T10:00:00Z') }));
  ok(patches.at(-1).is_active === true && patches.at(-1).plan === 'pro' && patches.at(-1).trial_ends_at === '2026-12-03T10:00:00.000Z',
     'webhook: on a free trial of Pro → active, with the trial\'s end');
  await send({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', metadata: { userId: 'user-1' } } } });
  p = patches.at(-1);
  ok(p.is_active === false && p.plan === 'pro' && p.grandfathered === false && p.next_plan === null && p.cancel_at === null,
     'webhook: cancelled → inactive; a later subscription starts on the new plans');

  // ═══ verify-pro.js ════════════════════════════════════════════════════════
  const verify = require(fn('verify-pro.js'));
  let vrow = null;
  let vseat = null;   // { owner } while user-1 has a seat on someone's team
  let vacks = [];     // plan_notice_events rows: user-1 clicked "Got it" or "Choose my plan"
  let eventsDown = false;
  const eventReads = [];
  respond = (c) => {
    if (c.path === '/auth/v1/user') return { status: 200, body: { id: 'user-1' } };
    return { status: 404, body: {} };
  };
  fetchRespond = (url, opts) => {
    if (url.includes('/rest/v1/rpc/effective_account')) {
      return { body: { account_id: vseat ? vseat.owner : 'user-1', role: vseat ? 'member' : null, seated: !!vseat, owner_id: vseat && vseat.owner, team_size: vseat ? 3 : 1, row: vrow } };
    }
    if (url.includes('/rest/v1/plan_notice_events')) {
      eventReads.push({ url, opts });
      return eventsDown ? { status: 500, body: {} } : { body: vacks };
    }
    throw new Error('unexpected fetch ' + url);
  };
  const vp = async () => JSON.parse((await verify.handler({ httpMethod: 'POST', body: JSON.stringify({ userId: 'user-1', accessToken: 'tok' }) })).body);
  at('2026-11-20T15:00:00Z');
  vrow = { is_active: true, plan: 'pro', next_plan: 'max', grandfathered: true, billing_period_start: null, stripe_subscription_id: 'sub_1' };
  let v = await vp();
  ok(v.active && v.paid && v.unlimitedUntilRenewal === true && v.nextPlan === 'max' && v.newPlansStart === JAN1,
     'verify-pro: original plan → unlimited until January, with the chosen plan');
  ok(v.planChosen === true && v.cancelAt === null, 'verify-pro: …marked as chosen, not set to end');
  ok(v.noticeAcknowledged === false && eventReads.length === 0, 'verify-pro: …chosen, so the notice is over: whether they said "Got it" isn\'t even asked');
  ok(v.interval === 'month' && v.trialEndsAt === null && v.trialEligible === false, 'verify-pro: monthly, no trial, can\'t start one (subscribed)');
  vrow.next_plan = 'plus';
  v = await vp();
  ok(v.nextPlan === 'pro', 'verify-pro: chose a plan that was since retired → moves to Pro, never to a price they didn\'t pick');
  vrow.next_plan = null;
  v = await vp();
  ok(v.nextPlan === 'pro' && v.planChosen === false, 'verify-pro: no choice yet → moves to Pro, not chosen');
  ok(v.noticeAcknowledged === false && eventReads.length === 1
     && /\/rest\/v1\/plan_notice_events\?select=id&user_id=eq\.user-1&action=in\.\(got_it,choose_plan\)&limit=1$/.test(eventReads[0].url)
     && eventReads[0].opts.headers.apikey === 'svc',
     'verify-pro: …hasn\'t said "Got it" → noticeAcknowledged false (their record, read with the service key)', eventReads[0] && eventReads[0].url);
  vacks = [{ id: 'ev-1' }];
  ok((await vp()).noticeAcknowledged === true, 'verify-pro: said "Got it" or "Choose my plan" on any device → noticeAcknowledged, so it stops everywhere');
  vacks = [];
  eventsDown = true;
  ok((await vp()).noticeAcknowledged === false, 'verify-pro: the record can\'t be read → not acknowledged (the notice shows; they can say "Got it" again)');
  eventsDown = false;
  vrow.cancel_at = '2026-12-14T10:00:00Z';
  const readsBefore = eventReads.length;
  v = await vp();
  ok(v.cancelAt === '2026-12-14T10:00:00Z', 'verify-pro: set to end → cancelAt');
  ok(v.noticeAcknowledged === false && eventReads.length === readsBefore, 'verify-pro: …set to end, so the "Got it" record isn\'t asked for');
  delete vrow.cancel_at;
  vrow = { is_active: true, plan: 'api', grandfathered: false, stripe_subscription_id: null };
  v = await vp();
  ok(v.active && v.plan === 'max' && v.unlimitedUntilRenewal === false, 'verify-pro: a comp account kept on the retired API plan reads as Team');
  vrow = { is_active: true, plan: 'max', grandfathered: false, stripe_subscription_id: 'sub_2', billing_interval: 'year', trial_ends_at: '2026-11-29T10:00:00Z' };
  v = await vp();
  ok(v.interval === 'year' && v.trialEndsAt === '2026-11-29T10:00:00Z', 'verify-pro: billed yearly, on a trial until Nov 29');
  vrow = { is_active: false, plan: 'pro' };
  ok((await vp()).trialEligible === true, 'verify-pro: never subscribed → can start a free trial');
  vrow = { is_active: false, plan: 'pro', had_subscription: true };
  ok((await vp()).trialEligible === false, 'verify-pro: subscribed before → no second trial');
  vrow = { is_active: true, plan: 'max', grandfathered: false, stripe_subscription_id: 'sub_2' };
  v = await vp();
  ok(v.active && v.plan === 'max' && v.unlimitedUntilRenewal === false && v.nextPlan === null && v.planChosen === false,
     'verify-pro: new subscriber → their plan, no notice');
  at('2027-01-11T15:00:00Z');
  vrow = { is_active: true, plan: 'max', grandfathered: true, billing_period_start: '2027-01-10T12:00:00Z', stripe_subscription_id: 'sub_1' };
  ok((await vp()).unlimitedUntilRenewal === false, 'verify-pro: after the first January bill → on the new plan');
  at('2026-11-20T15:00:00Z');
  vseat = { owner: 'owner-1' };
  vrow = { is_active: true, plan: 'max', grandfathered: true, billing_period_start: null, renews_at: '2026-12-01T00:00:00Z', stripe_subscription_id: 'sub_9',
    cancel_at: '2026-12-01T00:00:00Z' };
  v = await vp();
  ok(v.active && v.plan === 'max' && v.team && v.team.role === 'member' && v.team.seated === true && v.team.size === 3,
     'verify-pro: a team member is active on the owner\'s plan');
  ok(v.paid === false && v.renewsAt === null && v.unlimitedUntilRenewal === false && v.nextPlan === null
     && v.cancelAt === null && v.planChosen === false,
     'verify-pro: …with none of the owner\'s billing (no renewal date or plan-change notice)');
  vseat = null;
  vrow = { is_active: true, plan: 'max', grandfathered: false, stripe_subscription_id: 'sub_3' };
  ok((await vp()).team === null, 'verify-pro: no team → team is null');
  Date.now = realNow;

  // ═══ apply-plan-changes.js (scheduled) ════════════════════════════════════
  const job = require(fn('apply-plan-changes.js'));
  let subs = {};
  const jobRows = [];
  const stripePosts = [];
  const userPatches = [];
  fetchRespond = (url, opts) => {
    const method = opts.method || 'GET';
    if (url.includes('/rest/v1/pro_users?is_active=eq.true')) return { body: jobRows };
    if (url.includes('/rest/v1/pro_users?id=eq.') && method === 'PATCH') {
      userPatches.push({ id: decodeURIComponent(url.split('id=eq.')[1]), ...JSON.parse(opts.body) });
      return { status: 204, body: null };
    }
    const m = url.match(/^https:\/\/api\.stripe\.com\/v1\/subscriptions\/([^?]+)/);
    if (m && method === 'GET') return subs[m[1]] ? { body: subs[m[1]] } : { status: 404, body: { error: { message: 'No such subscription' } } };
    if (m && method === 'POST') {
      const params = new URLSearchParams(opts.body);
      stripePosts.push({ id: m[1], params });
      subs[m[1]].items.data[0].price.id = params.get('items[0][price]');
      return { body: subs[m[1]] };
    }
    throw new Error('unexpected fetch ' + method + ' ' + url);
  };
  const jobSub = (price, end, extra = {}) => ({ id: 'x', status: 'active', current_period_start: secs('2026-12-01T00:00:00Z'),
    current_period_end: secs(end), items: { data: [{ id: 'si', price: { id: price } }] }, ...extra });
  const addRow = (id, next, grandfathered, s) => {
    jobRows.push({ id, plan: 'pro', next_plan: next, grandfathered, stripe_subscription_id: 'sub_' + id });
    if (s) subs['sub_' + id] = s;
  };
  addRow('u1-aaaaaaaa', 'max', true, jobSub('price_original', '2027-01-15T10:00:00Z'));
  addRow('u2-aaaaaaaa', null, false, jobSub('price_original', '2026-12-28T10:00:00Z'));
  addRow('u3-aaaaaaaa', null, true, jobSub('price_original', '2027-01-05T10:00:00Z'));
  addRow('u4-aaaaaaaa', 'max', false, jobSub('price_team', '2027-01-20T10:00:00Z'));
  addRow('u5-aaaaaaaa', 'max', true, jobSub('price_original', '2027-01-07T10:00:00Z', { cancel_at_period_end: true }));
  addRow('u6-aaaaaaaa', null, true, jobSub('price_original', '2027-01-07T10:00:00Z', { status: 'canceled' }));
  addRow('u7-aaaaaaaa', null, true, null);
  addRow('u8-aaaaaaaa', 'plus', true, jobSub('price_original', '2027-01-09T10:00:00Z'));   // chose Pro Plus before it was retired
  addRow('u9-aaaaaaaa', null, false, jobSub('price_max', '2027-01-09T10:00:00Z'));          // still on the retired Pro Max price
  at('2026-12-20T12:00:00Z');
  let out = JSON.parse((await job.handler()).body);
  const switched = (id) => stripePosts.find((x) => x.id === 'sub_' + id);
  ok(switched('u1-aaaaaaaa') && switched('u1-aaaaaaaa').params.get('items[0][price]') === 'price_team'
     && switched('u1-aaaaaaaa').params.get('proration_behavior') === 'none'
     && userPatches.some((x) => x.id === 'u1-aaaaaaaa' && x.plan === 'max'),
     'job: next bill Jan 15 → switched to the chosen Team price now, no proration');
  ok(switched('u8-aaaaaaaa') && switched('u8-aaaaaaaa').params.get('items[0][price]') === 'price_pro'
     && userPatches.some((x) => x.id === 'u8-aaaaaaaa' && x.plan === 'pro'),
     'job: chose a plan that was since retired → Pro at $9.99, never Team');
  ok(!switched('u9-aaaaaaaa') && !userPatches.some((x) => x.id === 'u9-aaaaaaaa' && x.grandfathered === true),
     'job: a subscription on a retired plan\'s price isn\'t the original plan → left alone');
  ok(switched('u3-aaaaaaaa') && switched('u3-aaaaaaaa').params.get('items[0][price]') === 'price_pro', 'job: no choice → Pro at $9.99');
  ok(!switched('u2-aaaaaaaa') && userPatches.some((x) => x.id === 'u2-aaaaaaaa' && x.grandfathered === true),
     'job: next bill Dec 28 → not yet (December is still at the old price); marked as original plan');
  ok(!switched('u4-aaaaaaaa') && !userPatches.some((x) => x.id === 'u4-aaaaaaaa'), 'job: already on a new plan → left alone');
  ok(!switched('u5-aaaaaaaa'), 'job: cancelling at period end → left alone');
  ok(!switched('u6-aaaaaaaa') && !switched('u7-aaaaaaaa'), 'job: cancelled or unreadable subscriptions → left alone');
  ok(out.switched === 3 && out.waiting === 1 && out.on_new_plan === 2 && out.cancelling === 1 && out.not_live === 1 && out.stripe_error === 1,
     'job: run summary', JSON.stringify(out));
  stripePosts.length = 0;
  out = JSON.parse((await job.handler()).body);
  ok(stripePosts.length === 0 && out.on_new_plan === 5, 'job: second run changes nothing');
  subs['sub_u2-aaaaaaaa'].current_period_end = secs('2027-01-28T10:00:00Z'); // renewed Dec 28
  delete process.env.STRIPE_PRICE_ID_PRO;
  out = JSON.parse((await job.handler()).body);
  // (With the new Pro price unset, nothing can move to Pro; the three Pro-bound subscriptions wait.)
  ok(stripePosts.length === 0 && out.price_missing === 3, 'job: new Pro price not set → waits instead of guessing', JSON.stringify(out));
  process.env.STRIPE_PRICE_ID_PRO = 'price_pro';
  out = JSON.parse((await job.handler()).body);
  ok(stripePosts.length === 1 && stripePosts[0].params.get('items[0][price]') === 'price_pro', 'job: after the Dec 28 renewal → switched for the Jan 28 bill');
  delete process.env.STRIPE_SECRET_KEY;
  ok((await job.handler()).statusCode === 500, 'job: not configured → does nothing');
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  Date.now = realNow;

  // ═══ trial-reminders.js ═══════════════════════════════════════════════════
  const reminders = require(fn('trial-reminders.js'));
  const mail = reminders._internal.buildReminder({ plan: 'pro', billing_interval: 'month', trial_ends_at: '2026-11-27T15:00:00Z' }, 'https://quickfreightcalc.com');
  ok(mail.subject === 'Your QuickFreightCalc Pro free trial ends on November 27'
     && /ends on Friday, November 27, 2026/.test(mail.text) && /charged \$9\.99\/month for Pro that day/.test(mail.text)
     && /profile\.html#subscription-paid/.test(mail.text) && /\$9\.99\/month/.test(mail.html),
     'trial reminder: the end date and the price, in plain words', mail.text);
  const yearlyMail = reminders._internal.buildReminder({ plan: 'max', billing_interval: 'year', trial_ends_at: '2026-11-27T15:00:00Z' }, 'https://quickfreightcalc.com');
  ok(/charged \$249\/year for Team/.test(yearlyMail.text) && /every year after/.test(yearlyMail.text), 'trial reminder, yearly: $249/year for Team');
  process.env.RESEND_API_KEY = 're_test';
  const trialRows = [
    { id: 't1-aaaaaaaa', email: 'one@example.com', plan: 'pro', billing_interval: 'month', trial_ends_at: '2026-11-27T15:00:00Z', cancel_at: null },
    { id: 't2-aaaaaaaa', email: 'two@example.com', plan: 'max', billing_interval: 'month', trial_ends_at: '2026-11-27T16:00:00Z', cancel_at: '2026-11-27T16:00:00Z' },
    { id: 't3-aaaaaaaa', email: 'three@example.com', plan: 'max', billing_interval: 'year', trial_ends_at: '2026-11-27T17:00:00Z', cancel_at: null },
  ];
  const claimedBy = new Set(['t1-aaaaaaaa', 't2-aaaaaaaa']);   // t3 was claimed by another run
  const sentTo = []; const releases = []; let listQuery = '';
  fetchRespond = (url, opts) => {
    if (url.includes('/rest/v1/pro_users?is_active=eq.true')) { listQuery = url; return { body: trialRows }; }
    if (url.includes('/rest/v1/pro_users?id=eq.') && opts.method === 'PATCH') {
      const id = decodeURIComponent(url.split('id=eq.')[1].split('&')[0]);
      const body = JSON.parse(opts.body);
      if (body.trial_reminder_sent_at === null) { releases.push(id); return { body: [{ id }] }; }
      return { body: claimedBy.has(id) ? [{ id }] : [] };
    }
    if (url === 'https://api.resend.com/emails') { sentTo.push(JSON.parse(opts.body).to[0]); return { body: { id: 'em_1' } }; }
    throw new Error('unexpected fetch ' + url);
  };
  at('2026-11-24T16:00:00Z');
  let tr = JSON.parse((await reminders.handler()).body);
  ok(/trial_reminder_sent_at=is\.null/.test(listQuery) && /trial_ends_at=gt\.2026-11-24T16/.test(listQuery) && /trial_ends_at=lte\.2026-11-27T16/.test(listQuery),
     'trial reminders: trials ending in the next 3 days, not yet reminded', listQuery);
  ok(sentTo.join() === 'one@example.com' && tr.sent === 1 && tr.skipped === 1 && releases.length === 0,
     'trial reminders: emailed once; set to cancel → skipped; claimed elsewhere → left alone', JSON.stringify(tr));
  claimedBy.add('t3-aaaaaaaa');
  fetchRespond = ((prev) => (url, opts) => (url === 'https://api.resend.com/emails' ? { status: 500, body: {} } : prev(url, opts)))(fetchRespond);
  sentTo.length = 0;
  tr = JSON.parse((await reminders.handler()).body);
  ok(tr.failed === 3 - tr.skipped && releases.includes('t1-aaaaaaaa') && releases.includes('t3-aaaaaaaa'), 'trial reminders: email failed → released to try again next run', JSON.stringify(tr));
  Date.now = realNow;

  // ═══ plan-options.js ══════════════════════════════════════════════════════
  const options = require(fn('plan-options.js'));
  let po = JSON.parse((await options.handler({ httpMethod: 'GET' })).body);
  ok(JSON.stringify(po.yearly) === '["pro","max"]' && po.trial.days === 7 && JSON.stringify(po.trial.plans) === '["pro","max"]'
     && JSON.stringify(Object.keys(po.prices)) === '["pro","max"]' && po.prices.max.month === '$24.99' && po.prices.max.year === '$249' && po.prices.pro.year === '$99',
     'plan options: Pro and Team, monthly or yearly; 7-day trial of either');
  delete process.env.STRIPE_PRICE_ID_PRO_YEARLY; delete process.env.STRIPE_PRICE_ID_TEAM_YEARLY;
  po = JSON.parse((await options.handler({ httpMethod: 'GET' })).body);
  ok(po.yearly.length === 0, 'plan options: no yearly prices set → no yearly billing offered');

  console.log(`\nALL ${passed} PLAN TESTS PASSED`);
})().catch((e) => { console.error('TEST FAILED:', e.message); process.exit(1); });
