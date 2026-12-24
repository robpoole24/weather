// WeatherTV — "Sign in to YouTube" prompt — build.1798150000
//
// Since December 2026 YouTube cuts videos off after about a minute in some apps when the
// viewer isn't signed in to YouTube. So when someone picks a YouTube video and isn't signed
// in, say so first, offer the sign-in, and play what they picked once they're back.
//
// Only an app that can tell whether you're signed in turns this on: the Xbox app, 1.0.16 or
// newer (it answers 'wtv-yt' by calling WTV_YT.account). A website isn't allowed to see that,
// so in a normal browser, the other apps and older Xbox versions this file does nothing.
//
// Load it BEFORE wtv-tv.js / wtv-cursor.js: while the prompt is open it gets the keys first.
//
//   WTV_YT.hold(next, go, cancel)  about to play a YouTube video. Returns true if the prompt
//                                  took over (don't play). go() plays it anyway, cancel()
//                                  runs if they back out, next is what to play after signing in.
//   WTV_YT.menu()                  the Menu button: play / pause, and the YouTube account
//   WTV_YT.onResume(fn)            fn(next) once, when they come back signed in
(function () {
  'use strict';
  const KEY = 'wtvYtNext', ANYWAY = 'wtvYtAnyway';
  let signedIn = null;                 // null = can't tell (never prompts)
  let resumeFn = null, pending = null, box = null, backAt = 0;
  let anyway = false; try { anyway = sessionStorage.getItem(ANYWAY) === '1'; } catch (_) {}
  const wv = () => { try { return window === window.top && window.chrome && chrome.webview && chrome.webview.postMessage ? chrome.webview : null; } catch (_) { return null; } };
  const isYouTube = (url) => /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//.test(url || '');

  function account(isIn) {
    signedIn = !!isIn;
    let next = null;
    try { next = JSON.parse(localStorage.getItem(KEY) || 'null'); localStorage.removeItem(KEY); } catch (_) {}
    if (next && signedIn && Date.now() - next.at < 15 * 60e3) { pending = next.what; deliver(); }
  }
  function deliver() { if (pending && resumeFn) { const p = pending, f = resumeFn; pending = null; try { f(p); } catch (_) {} } }

  function hold(next, go, cancel) {
    if (signedIn !== false || anyway || !wv()) return false;
    open(next, go, cancel);
    return true;
  }

  const CSS = '#wtv-yt{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.82);display:flex;align-items:center;justify-content:center;font-family:"Barlow",system-ui,sans-serif}'
    + '#wtv-yt .card{width:min(680px,88vw);box-sizing:border-box;background:#121a26;border:2px solid #00b4d8;border-radius:12px;padding:32px 36px;color:#e8f4fd}'
    + '#wtv-yt h2{margin:0 0 12px;font-size:28px;line-height:1.2;color:#fff}#wtv-yt p{margin:0 0 12px;font-size:19px;line-height:1.45}'
    + '#wtv-yt .row{display:flex;flex-wrap:wrap;gap:12px;margin-top:22px}'
    + '#wtv-yt button{font:600 19px "Barlow",system-ui,sans-serif;padding:12px 22px;border-radius:8px;border:2px solid #3b4d66;background:#1c2838;color:#fff;cursor:pointer}'
    + '#wtv-yt button.main{background:#00b4d8;border-color:#00b4d8;color:#00131a}#wtv-yt button:focus{outline:4px solid #ffd000;outline-offset:2px}';

  const btn = (a, text, main) => '<button type="button"' + (main ? ' class="main"' : '') + ' data-a="' + a + '">' + text + '</button>';
  function card(title, paras, buttons, b) {
    if (box) box.el.remove();
    const el = document.createElement('div');
    el.id = 'wtv-yt'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'wtv-yt-h');
    el.innerHTML = '<style>' + CSS + '</style><div class="card"><h2 id="wtv-yt-h">' + title + '</h2>'
      + paras.map((t) => '<p>' + t + '</p>').join('') + '<div class="row">' + buttons.join('') + '</div></div>';
    document.body.appendChild(el);
    const had = document.activeElement;
    box = Object.assign({ el, had }, b);
    el.addEventListener('click', (e) => { const x = e.target.closest('button[data-a]'); if (x) press(x.dataset.a); });
    // The app sends its keys to whatever has focus: bring that here
    try { if (had && had !== document.body) had.blur(); } catch (_) {}
    el.querySelector('button').focus();
  }
  function open(next, go, cancel) {
    card('YouTube wants you to sign in',
      ['If you aren\u2019t signed in, YouTube may stop this video after about a minute. That comes from YouTube, not Weather TV.',
        'A free Google account is all you need. You\u2019ll sign in on Google\u2019s own page, then your video will start.'],
      [btn('in', 'Sign in to YouTube', true), btn('go', 'Watch anyway'), btn('no', 'Cancel')], { next, go, cancel });
  }
  // The controller's Menu button (the Xbox app calls this). Returns false if there's no menu to
  // show, and the app then does what Menu did before: play / pause.
  function menu() {
    if (signedIn === null || !wv()) return false;
    if (box) { if (box.menu) press('no'); return true; }
    card('Menu', [signedIn ? 'You\u2019re signed in to YouTube on this Xbox.' : 'You aren\u2019t signed in to YouTube, so it may stop videos after about a minute.'],
      [btn('pp', location.pathname.indexOf('/guide') === 0 ? 'Pause / resume scrolling' : 'Play / pause radar or WeatherStar', true),
        signedIn ? btn('out', 'Sign out of YouTube') : btn('in', 'Sign in to YouTube'), btn('no', 'Close')], { menu: true });
    // The free cursor starts on the first button
    const c = window.WTV_CURSOR;
    if (c && c.on) { const r = box.el.querySelector('button').getBoundingClientRect(); c.x = Math.round(r.left + r.width / 2); c.y = Math.round(r.top + r.height / 2); window.dispatchEvent(new Event('resize')); }
    return true;
  }
  function signedOut(ok) {
    if (ok) { signedIn = false; anyway = false; try { sessionStorage.removeItem(ANYWAY); } catch (_) {} }
    card(ok ? 'You\u2019re signed out of YouTube' : 'That didn\u2019t work',
      [ok ? 'Your Google account is no longer signed in to Weather TV on this Xbox.' : 'YouTube is still signed in. Please try again.'],
      [btn(ok ? 'reload' : 'no', 'OK', true)], ok ? { cancel: () => location.reload() } : {});
  }
  function press(a) {
    const b = box; if (!b) return;
    box = null; b.el.remove();
    const tell = (m) => { const w = wv(); if (w) w.postMessage(m); };
    if (a === 'in') {
      try { if (b.next) localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), what: b.next })); } catch (_) {}
      tell('wtv-yt-signin');
    } else if (a === 'out') tell('wtv-yt-signout');
    else if (a === 'reload') location.reload();
    else if (a === 'pp') {             // back to where they were, then the app presses play / pause there
      try { if (b.had && b.had.isConnected) { b.had.focus(); if (b.had.tagName === 'IFRAME') b.had.contentWindow.focus(); } } catch (_) {}
      tell('wtv-playpause');
    } else if (a === 'go') {           // for the rest of this visit
      anyway = true; try { sessionStorage.setItem(ANYWAY, '1'); } catch (_) {}
      b.go();
    } else if (b.cancel) b.cancel();
  }

  window.addEventListener('keydown', (e) => {
    const k = e.key, c = e.keyCode || 0;
    const back = k === 'GamepadB' || k === 'GoBack' || k === 'Escape' || c === 196;
    if (!box) {                        // one press of B can arrive twice on the Xbox
      if (back && Date.now() - backAt < 400) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    const eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (back) { eat(); backAt = Date.now(); press('no'); return; }
    // The free cursor is on: it moves and clicks as usual
    const cur = window.WTV_CURSOR;
    if (k === 'GamepadView' || (cur && cur.on)) return;
    eat();
    const all = [...box.el.querySelectorAll('button')], i = Math.max(0, all.indexOf(document.activeElement));
    if (k === 'ArrowRight' || k === 'ArrowDown' || (k === 'Tab' && !e.shiftKey)) all[(i + 1) % all.length].focus();
    else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'Tab') all[(i + all.length - 1) % all.length].focus();
    else if (k === 'Enter' || k === ' ' || k === 'GamepadA') all[i].click();
  }, true);

  window.WTV_YT = { hold, account, menu, signedOut, isYouTube, onResume: (fn) => { resumeFn = fn; deliver(); } };
  const w = wv(); if (w) w.postMessage('wtv-yt');      // are you signed in? (older apps don't answer)
})();
