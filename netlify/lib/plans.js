// netlify/lib/plans.js
// The paid plans and the rules shared by routes.js, create-checkout.js,
// change-plan.js, stripe-webhook.js, verify-pro.js, apply-plan-changes.js and
// the rest. Lives outside netlify/functions so Netlify doesn't publish it as an
// endpoint; the functions bundle it through require().
//
// Two plans:
//   pro   Pro    $9.99/mo   one person. Automatic miles on 100 quotes per day, the
//                           multi-stop builder, bulk load calculator and lane rate
//                           tracker, PDF quotes and a quote log of 100 saved quotes.
//   max   Team   $24.99/mo  three people, and three times the automatic miles (300
//                           quotes per day, shared). Everything in Pro, plus win/loss
//                           tracking (index.html), the customer list (customers.js),
//                           emailing quotes (email-quote.js, send-quote-email.js), your
//                           own rate sheet (rate-sheet.js), white-label PDFs
//                           (pdf-quote.js), carrier check with saved carriers and alerts
//                           (carriers.html, carrier-check.js, carrier-monitor.js) and
//                           the team itself (team.js). Comp accounts get all of it too.
//
// The Team plan's key is 'max': it took the place of Pro Max, and the database's rules
// (quote_log_tier, quote_log_enforce_plan, customers_enforce_plan, private.team_size)
// already give 'max' every feature and a team of three. The plans that were retired,
// Pro Plus ('plus') and API ('api'), read as Team wherever a row still carries one
// (normalizePlan), so nobody loses anything they had.
//
// Both plans can also be billed yearly, two months free ($99 and $249 a year).
// First-time subscribers can try either plan free for TRIAL_DAYS (see "Free trial" below).
//
// Saved quotes in the quote log: Pro 100, Team and comp 5,000. Saved customers: Team
// and comp 5,000. Carrier check: Team checks 250 carriers a day (comp 500) and can
// watch up to 500. The database enforces the quote log and customer limits and who
// can record win/loss results or save customers; the pages show the same limits.
//
// Teams (team.js): the owner of a Team or comp account can add people, up to
// teamSize() including the owner. Members sign in with their own logins and share the
// owner's plan, daily limits, quote log, customers and company settings; the database
// decides who has a seat (private.team_size / team_owner_of, effective_account).
//
// Comp accounts (free, every feature): active with no Stripe subscription.
// pro_users.comp (set by an admin) keeps them that way: the database ignores
// Stripe events for an old subscription that would switch them off or change
// their plan (pro_users_keep_comp).
//
// A "quote" is a distinct origin→destination pair priced with automatic miles
// in a UTC day; re-pricing the same pair that day or typing miles is free.

const PLANS = ['pro', 'max'];
const PLAN_NAME = { pro: 'Pro', max: 'Team' };
const PLAN_DAILY_LIMIT = { pro: 100, max: 300 };
const PLAN_RANK = { pro: 1, max: 2 };
// Plans that are no longer sold. A row or a subscription still on one is on Team.
const RETIRED_PLANS = ['plus', 'api'];

// People on a team, owner included. Comp accounts get the Team plan's.
// Keep in step with private.team_size() in the database.
const TEAM_SIZE = { max: 3 };
function teamSize(row) {
  if (!row || row.is_active !== true) return 1;
  if (row.comp === true || !row.stripe_subscription_id) return TEAM_SIZE.max;
  return TEAM_SIZE[normalizePlan(row.plan)] || 1;
}

function normalizePlan(plan) {
  if (RETIRED_PLANS.includes(plan)) return 'max';
  return PLANS.includes(plan) ? plan : 'pro';
}

// The plan a subscriber on the original Pro plan chose for January (pro_users.next_plan).
// Only a plan that is sold now counts: a choice of one that was retired falls back to
// Pro, so nobody is moved to a price they didn't pick.
function chosenPlan(nextPlan) {
  return PLANS.includes(nextPlan) ? nextPlan : 'pro';
}

// Stripe prices (Netlify env vars). Each holds a price's ID (price_…), not the
// product's ID (prod_…):
//   STRIPE_PRICE_ID_PRO   Pro, $9.99 a month      STRIPE_PRICE_ID_PRO_YEARLY   $99 a year
//   STRIPE_PRICE_ID_TEAM  Team, $24.99 a month    STRIPE_PRICE_ID_TEAM_YEARLY  $249 a year
// A plan can be bought once its monthly price is set, and yearly once its yearly price
// is set too (yearlyPlans; plan-options.js tells the pages which).
// STRIPE_PRICE_ID stays the original $4.99 Pro price that current subscribers
// pay; a subscription on a price that is none of these is on the original plan
// (see "Subscribers on the original Pro plan" below).
// The prices of the plans that were retired (STRIPE_PRICE_ID_PLUS, _PLUS_YEARLY, _MAX,
// _MAX_YEARLY and _API) can stay set: a subscription still on one keeps the Team plan
// (planForPriceIds), at the price it was sold at, until it ends or changes plan.
const INTERVALS = ['month', 'year'];
const YEARLY_PLANS = ['pro', 'max'];
// What each plan costs, for messages and emails (Stripe's prices are what's charged).
const PLAN_PRICE = {
  pro: { month: '$9.99', year: '$99' },
  max: { month: '$24.99', year: '$249' },
};

function normalizeInterval(interval) {
  return interval === 'year' ? 'year' : 'month';
}

function newPriceIdFor(plan, interval) {
  if (normalizeInterval(interval) === 'year') {
    return {
      pro: process.env.STRIPE_PRICE_ID_PRO_YEARLY,
      max: process.env.STRIPE_PRICE_ID_TEAM_YEARLY,
    }[plan];
  }
  return {
    pro: process.env.STRIPE_PRICE_ID_PRO,
    max: process.env.STRIPE_PRICE_ID_TEAM,
  }[plan];
}

function newPlanPriceIds() {
  return PLANS.flatMap((plan) => INTERVALS.map((interval) => newPriceIdFor(plan, interval))).filter(Boolean);
}

// Prices of the retired plans, where their variables are still set.
function retiredPriceIds(interval) {
  const yearly = [process.env.STRIPE_PRICE_ID_PLUS_YEARLY, process.env.STRIPE_PRICE_ID_MAX_YEARLY];
  const monthly = [process.env.STRIPE_PRICE_ID_PLUS, process.env.STRIPE_PRICE_ID_MAX, process.env.STRIPE_PRICE_ID_API];
  return (interval === 'year' ? yearly : interval === 'month' ? monthly : monthly.concat(yearly)).filter(Boolean);
}

// The plans that can be bought yearly right now (their yearly price is set).
function yearlyPlans() {
  return YEARLY_PLANS.filter((plan) => !!newPriceIdFor(plan, 'year'));
}

// The price to sell a plan at. Until STRIPE_PRICE_ID_PRO is set, Pro is still
// sold at the original price, so checkout keeps working; those subscribers
// are treated as being on the original plan and move in January like the rest.
// Yearly: the yearly price, or nothing while it isn't set.
function priceIdFor(plan, interval) {
  if (normalizeInterval(interval) === 'year') return newPriceIdFor(plan, 'year');
  return newPriceIdFor(plan, 'month') || (plan === 'pro' ? process.env.STRIPE_PRICE_ID : undefined);
}

// True for a price that is neither one of the plans' nor a retired plan's: the
// original $4.99 Pro.
function isOriginalPlanPrice(priceId) {
  return !!priceId && !newPlanPriceIds().includes(priceId) && !retiredPriceIds().includes(priceId);
}

// Plan for a subscription's price ids: Team for a Team price or a retired plan's.
// Anything else (including the original $4.99 price) is Pro.
function planForPriceIds(priceIds) {
  const ids = (priceIds || []).filter(Boolean);
  const team = INTERVALS.map((interval) => newPriceIdFor('max', interval)).filter(Boolean).concat(retiredPriceIds());
  return ids.some((id) => team.includes(id)) ? 'max' : 'pro';
}

// 'year' for a subscription on one of the yearly prices, otherwise 'month'.
function intervalForPriceIds(priceIds) {
  const ids = (priceIds || []).filter(Boolean);
  const yearly = YEARLY_PLANS.map((plan) => newPriceIdFor(plan, 'year')).filter(Boolean).concat(retiredPriceIds('year'));
  return ids.some((id) => yearly.includes(id)) ? 'year' : 'month';
}

// ── Free trial ──────────────────────────────────────────────────────────────
// First-time subscribers can try Pro or Team free for TRIAL_DAYS: a Stripe
// trial (create-checkout.js), card up front, charged when it ends unless they
// cancel. Three days before it ends they get an email with the date and the price
// (trial-reminders.js). Once per account: anyone who has had a subscription
// (a Stripe customer or subscription on their pro_users row) pays from day one.
// During a trial, automatic miles are capped at TRIAL_DAILY_LIMIT quotes a day
// (routes.js), which is Pro's own limit; everything else on the plan is there.
const TRIAL_DAYS = 7;
const TRIAL_PLANS = ['pro', 'max'];
const TRIAL_DAILY_LIMIT = 100;

// `row`: a pro_users row (stripe_customer_id / stripe_subscription_id), or the
// effective_account row (had_subscription); null for someone without one.
function trialEligible(row) {
  if (!row) return true;
  return !row.stripe_customer_id && !row.stripe_subscription_id && row.had_subscription !== true;
}

// Whether a pro_users row is on a free trial right now.
function onTrial(row, now = Date.now()) {
  const end = Date.parse((row && row.trial_ends_at) || '');
  return Number.isFinite(end) && end > now;
}

// ── Subscribers on the original Pro plan ($4.99) ────────────────────────────
// New signups get the new plans straight away. Subscribers on the original
// plan keep unlimited quotes at their current price until their first bill on
// or after NEW_PLANS_START (January 1, 2027), then move to the plan they chose
// (pro_users.next_plan; Pro if they didn't choose).
//   - pro_users.grandfathered marks them. It was set for every active
//     subscriber when the new plans launched, and the webhook and
//     apply-plan-changes set it for any subscription still on the original price.
//   - apply-plan-changes (scheduled, hourly) switches each one's Stripe price,
//     with no proration, once the subscription's current period ends on or
//     after NEW_PLANS_START, so their first bill on or after that day is at the
//     new price and nothing is charged at the switch.
//   - The webhook records billing_period_start at each renewal. Once a period
//     starting on or after NEW_PLANS_START is recorded, the plan's daily limit
//     applies. LEGACY_BACKSTOP ends it for anyone whose renewal wasn't recorded.
// Comp accounts (Pro granted without a Stripe subscription, e.g. coworkers)
// are outside all of this: no daily limit (routes.js) and every plan feature.
const DAY_MS = 24 * 60 * 60 * 1000;
const NEW_PLANS_START = Date.parse('2027-01-01T05:00:00Z'); // midnight Eastern, Jan 1 2027
const LEGACY_BACKSTOP = NEW_PLANS_START + 33 * DAY_MS;

// `row`: a pro_users row with grandfathered and billing_period_start.
function legacyUnlimited(row, now = Date.now()) {
  if (!row || row.grandfathered !== true) return false;
  if (now >= LEGACY_BACKSTOP) return false;
  const periodStart = Date.parse(row.billing_period_start || '');
  return !(Number.isFinite(periodStart) && periodStart >= NEW_PLANS_START);
}

// True once a subscription's current period ends on or after NEW_PLANS_START,
// i.e. its next bill is in the new plans: time to switch its price.
function dueForNewPlan(periodEndIso) {
  const end = Date.parse(periodEndIso || '');
  return Number.isFinite(end) && end >= NEW_PLANS_START;
}

// Current billing period of a Stripe subscription as ISO strings. Older API
// versions put the period on the subscription, newer ones on each item.
function subscriptionPeriod(subscription) {
  const item = (subscription && subscription.items && subscription.items.data && subscription.items.data[0]) || {};
  const start = subscription && subscription.current_period_start != null ? subscription.current_period_start : item.current_period_start;
  const end = subscription && subscription.current_period_end != null ? subscription.current_period_end : item.current_period_end;
  const iso = s => (Number.isFinite(s) ? new Date(s * 1000).toISOString() : null);
  return { start: iso(start), end: iso(end) };
}

module.exports = {
  PLANS,
  PLAN_NAME,
  PLAN_DAILY_LIMIT,
  PLAN_RANK,
  RETIRED_PLANS,
  TEAM_SIZE,
  teamSize,
  normalizePlan,
  chosenPlan,
  INTERVALS,
  YEARLY_PLANS,
  PLAN_PRICE,
  normalizeInterval,
  newPriceIdFor,
  newPlanPriceIds,
  retiredPriceIds,
  yearlyPlans,
  priceIdFor,
  isOriginalPlanPrice,
  planForPriceIds,
  intervalForPriceIds,
  TRIAL_DAYS,
  TRIAL_PLANS,
  TRIAL_DAILY_LIMIT,
  trialEligible,
  onTrial,
  legacyUnlimited,
  dueForNewPlan,
  subscriptionPeriod,
  NEW_PLANS_START,
  LEGACY_BACKSTOP,
};
