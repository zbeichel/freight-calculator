// tool-gate.js — the multi-stop builder, bulk load calculator and lane tracker come with
// a paid plan. A visitor without one used to be sent to the sign-up page before seeing
// anything; now the page stays, with the tool put away and an explanation in its place
// (the page's <section class="tool-intro">: what the tool does, an example, the plans).
// Load it in <head>, after site.js and before the page paints:
//   <script src="/tool-gate.js"></script>
//
// It decides from what this browser already knows, so nothing flashes: a signed-in
// subscriber (qfc_pro_status) starts with the tool, everyone else with the explanation.
// The page's own check with verify-pro then settles it:
//   QFCToolGate.open()   this visitor has a plan: show the tool
//   QFCToolGate.lock()   they don't: show the explanation
//   QFCToolGate.lock('signin')   they were signed in, but the sign-in has run out and can't
//                        be refreshed: the explanation, asking them to sign in again
// Styles are in tools.css (html.tool-locked / html.tool-open). Without JavaScript the
// page shows both, explanation first.
(function () {
  'use strict';
  var root = document.documentElement;
  function cachedPro() {
    try {
      var keys = Object.keys(localStorage).filter(function (k) { return k.indexOf('sb-') === 0; });
      for (var i = 0; i < keys.length; i++) {
        var v = JSON.parse(localStorage.getItem(keys[i]) || '{}');
        if (!v || !v.access_token) continue;
        var uid = v.user && (v.user.id || v.user.sub);
        var st = JSON.parse(localStorage.getItem('qfc_pro_status') || '{}') || {};
        if (uid && st.isActive && st.userId === uid) return true;
      }
    } catch (e) {}
    return false;
  }
  function set(open) {
    root.classList.toggle('tool-open', open);
    root.classList.toggle('tool-locked', !open);
  }
  set(cachedPro());
  // "Sign in again" in place of "comes with every paid plan": they may well have one
  function askToSignIn() {
    var text = document.querySelector('.tool-intro .ti-plan-text');
    var main = document.querySelector('.tool-intro .ti-plan-actions .qf-btn-primary');
    if (!text || !main) return;
    text.innerHTML = '<b>Your sign-in has expired</b><span>Sign in again to open this tool. Your plan and your saved quotes are as you left them.</span>';
    main.textContent = 'Sign in';
    main.setAttribute('href', '/signup.html?login');
  }
  window.QFCToolGate = {
    open: function () { set(true); },
    lock: function (why) {
      set(false);
      if (why !== 'signin') return;
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', askToSignIn);
      else askToSignIn();
    }
  };
})();
