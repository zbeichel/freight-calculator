// ads.js — Google AdSense for visitors without a paid plan, on the pages they can
// use: the calculator, Market Rates, Market News (the main page and each week's),
// Carrier Check, How rates are calculated and the six guide articles. (The multi-stop
// builder, bulk load calculator and lane rate tracker show a visitor without a plan
// what the tool does and what the plans cost; those pages, and the guides index, have no ads.)
// Load it after site.js:
//   <script src="/ads.js" defer></script>
//
// Every page gets a banner above the footer (made here). The calculator also has
// a rail in each side margin on wide screens (its own markup: #ad-left, #ad-right).
// Styles are in site.css (.ad-unit).
//
// ▸ After AdSense approves the site, create three "Display" ad units (Ads → By ad
//   unit) and paste each one's slot ID, the 10-digit number in its snippet
//   (data-ad-slot="1234567890"), into CONFIG.slots below:
//     a vertical unit        → left
//     a second vertical unit → right
//     a horizontal unit      → bottom (the banner on every page)
//   Until a slot has a real ID, its unit stays hidden and nothing is loaded from
//   Google. ADSENSE_SETUP.md has the full walkthrough.
//
// Who sees ads: visitors who aren't signed in, and signed-in accounts without a plan.
// Subscribers, team members and comp accounts never do, and never download Google's
// ad library (about 250 KB), which loads only when there is an ad to show and only
// after the page has finished loading. Someone signed in whose plan this browser
// doesn't know yet sees no ads until it does.
//   QFCAds.refresh()               look again
//   QFCAds.refresh({ pro: true })  the page has found that this visitor has a plan
//                                  ({ pro: false }: it no longer says so, e.g. after signing out)
(function () {
  'use strict';
  var CONFIG = {
    client: 'ca-pub-5621259704181475',   // the AdSense publisher ID
    slots: {
      left: 'XXXXXXXXXX',                // ← left skyscraper ad unit slot ID
      right: 'XXXXXXXXXX',               // ← right skyscraper ad unit slot ID
      bottom: 'XXXXXXXXXX',              // ← bottom banner ad unit slot ID
    },
  };
  var real = function (id) { return !!id && id.indexOf('XXXX') === -1; };

  // ── Who's looking ──
  function session() {
    try {
      var keys = Object.keys(localStorage).filter(function (k) { return k.indexOf('sb-') === 0; });
      for (var i = 0; i < keys.length; i++) {
        var v = JSON.parse(localStorage.getItem(keys[i]) || '{}');
        if (v && v.access_token) return v;
      }
    } catch (e) {}
    return null;
  }
  // 'visitor' (not signed in), 'free' (signed in, no plan), 'pro', or 'unknown' (signed in,
  // and this browser hasn't been told about a plan yet). qfc_pro_status is kept by the
  // pages and by site.js, from verify-pro.
  function cachedPlan() {
    var s = session();
    if (!s) return 'visitor';
    var uid = s.user && (s.user.id || s.user.sub);
    var st = {};
    try { st = JSON.parse(localStorage.getItem('qfc_pro_status') || '{}') || {}; } catch (e) {}
    if (st.userId && st.userId !== uid) return 'unknown';
    if (st.isActive) return 'pro';
    return st.cachedAt ? 'free' : 'unknown';
  }
  var pagePro = false;    // the page itself has found a plan (QFCAds.refresh({ pro: true }))
  function plan() { return pagePro ? 'pro' : cachedPlan(); }
  var showsAds = function () { var p = plan(); return p === 'visitor' || p === 'free'; };

  // ── The units ──
  function unit(cls, id) {
    var el = document.createElement('div');
    el.className = 'ad-unit ' + cls;
    el.id = id;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="ad-label">Advertisement</div>' +
      '<ins class="adsbygoogle" style="display:block" data-ad-client="" data-ad-slot="" data-ad-format="horizontal" data-full-width-responsive="true"></ins>';
    return el;
  }
  function units() {
    var bottom = document.getElementById('ad-bottom');
    if (!bottom) {
      var footer = document.querySelector('[data-qf-footer], .qf-footer');
      if (footer && footer.parentNode) { bottom = unit('ad-bottom', 'ad-bottom'); footer.parentNode.insertBefore(bottom, footer); }
    }
    return [
      { el: document.getElementById('ad-left'), slot: CONFIG.slots.left },
      { el: document.getElementById('ad-right'), slot: CONFIG.slots.right },
      { el: bottom, slot: CONFIG.slots.bottom },
    ].filter(function (u) { return u.el && real(u.slot); });
  }

  // The library, once, after the page has finished loading
  var requested = false;
  function loadLibrary() {
    if (requested) return;
    requested = true;
    var add = function () {
      var s = document.createElement('script');
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(CONFIG.client);
      document.head.appendChild(s);
    };
    if (document.readyState === 'complete') add();
    else window.addEventListener('load', add, { once: true });
  }

  // Show a unit and ask for its ad: once, and only while it's on screen. A side rail that
  // CSS hides on a narrower window has no width, and asking for an ad there makes AdSense
  // throw; a later resize picks it up.
  function activate(u) {
    u.el.classList.add('ads-ready');
    u.el.setAttribute('aria-hidden', 'false');
    if (u.el.dataset.adFilled || u.el.offsetWidth === 0) return;
    var ins = u.el.querySelector('ins.adsbygoogle');
    ins.setAttribute('data-ad-client', CONFIG.client);
    ins.setAttribute('data-ad-slot', u.slot);
    (window.adsbygoogle = window.adsbygoogle || []).push({});   // waits for the library
    u.el.dataset.adFilled = '1';
    loadLibrary();
  }

  // A signed-in account this browser knows nothing about: ask once (site.js shares the answer)
  var asked = false;
  function findOut() {
    if (asked) return;
    var s = session();
    var uid = s && s.user && (s.user.id || s.user.sub);
    if (!uid || !s.access_token || !window.QFCNav || !window.QFCNav.verify) return;
    if (s.expires_at && s.expires_at * 1000 < Date.now() + 60000) return;   // the page refreshes it, then says
    asked = true;
    window.QFCNav.verify(uid, s.access_token).then(function () { refresh(); });
  }

  function refresh(opts) {
    if (opts && typeof opts.pro === 'boolean') pagePro = opts.pro;
    if (!real(CONFIG.client)) return;
    var show = showsAds();
    if (!show && plan() === 'unknown') findOut();
    units().forEach(function (u) {
      if (show) { u.el.style.display = ''; activate(u); }       // back to the style sheet's rules
      else { u.el.style.display = 'none'; u.el.setAttribute('aria-hidden', 'true'); }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { refresh(); });
  else refresh();
  // A wider window can show the side rails
  var resizing = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizing);
    resizing = setTimeout(function () { refresh(); }, 300);
  });
  // Signing in or out, or a plan found, in another tab
  window.addEventListener('storage', function (e) {
    if (!e.key || e.key.indexOf('sb-') === 0 || e.key === 'qfc_pro_status') refresh();
  });

  window.QFCAds = { refresh: refresh };
})();
