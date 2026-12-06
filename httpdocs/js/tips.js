/*
 * Tip pop-ups: short "how to use this" notes shown the first time someone
 * opens each part of the site.
 *
 * Each tip is shown once per account. Which ones have been read, and whether
 * tips are on at all, are saved on the account (GET/POST /api/tips-preferences),
 * so they follow the member to any device. Anyone can turn tips off from the
 * pop-up itself or the ⚙️ menu, and turning them back on shows them all again.
 *
 * A tab's tips appear when the tab is opened, one at a time ("Next tip"). The
 * part of the page a tip is about gets a brief highlight. Tips wait while the
 * "What's new" card is open, so the two never stack up.
 *
 * Tips are presented by Clippy, the animated paperclip (js/clippy.bundle.js,
 * loaded only when the first tip shows), in a speech bubble. Where 3D isn't
 * available, or the device asks for reduced motion, a still picture of him
 * is shown instead. The 3D model is "Clippy" by Fog, CC BY 4.0, credited in
 * the bubble (see httpdocs/assets/clippy/CREDITS.txt).
 *
 * Text is always inserted with textContent, never as HTML.
 */
(function () {
  'use strict';

  // tab: the data-tab it belongs to ('*' = right after login)
  // target: what to highlight (optional)
  // staff: only for admins and webmasters
  const TIPS = [
    { id: 'welcome', tab: '*', title: 'Welcome',
      text: 'Hi! I\'m Clippy. It looks like you\'re exploring the site! I\'ll pop up with a tip the first time you open each part of it. You can turn tips off here, or any time from the ⚙️ menu at the top.' },

    { id: 'map-filters', tab: 'map-tab', target: '.map-options',
      title: 'Finding caves on the map',
      text: 'Narrow the map with the county, cave type, entry status and map status filters, or search for a cave by name. Tap any cave marker for its details and a link to its full profile.' },
    { id: 'map-basemaps', tab: 'map-tab', target: '.basemap-options',
      title: 'Map backgrounds',
      text: 'Switch between satellite imagery, the USGS topo map, a LiDAR hillshade (great for spotting sinkholes) and a street map. The terrain and marker settings below the map are saved to your account.' },
    { id: 'map-3d', tab: 'map-tab', target: 'a[title="3D terrain view"]',
      title: '3D terrain view',
      text: 'The 3D button on the map shows the ground in 3D from USGS LiDAR, with the caves as pins. Use the whole map view or drag a box; a small box gives the sharpest detail.' },
    { id: 'map-sinkscan', tab: 'map-tab', target: 'a[title="Scan for possible sinkholes"]',
      title: 'Sink Scan',
      text: 'Sink Scan looks for closed depressions (possible sinkholes) in the LiDAR elevation. Each result is a place worth checking, not a confirmed find. The results also show in the 3D view, with a box to turn them off.' },

    { id: 'db-search', tab: 'cave-database', target: '#database-search',
      title: 'Cave Database',
      text: 'Search by cave name or ID, and narrow the list with the filters. Open a cave to see its full profile.' },
    { id: 'db-export', tab: 'cave-database', target: '.view-all-caves-on-map',
      title: 'Exports',
      text: 'Export the caves you are viewing as a spreadsheet (CSV or Excel) or GPX for a GPS. Each export is marked with an Export ID linked to your account, so please keep cave locations private.' },

    { id: 'stats-layout', tab: 'statistics', target: '#stats-customize-toggle-btn',
      title: 'Your own layout',
      text: 'Tap Customize Layout to hide the cards you don\'t need and drag the rest into the order you like, then Save Layout. Your layout is saved to your account.' },

    { id: 'edit-proposals', tab: 'edit-cave-tab', target: '#edit-cave-select',
      title: 'Suggesting changes',
      text: 'Choose a cave to correct its details, or tap New Cave to add one. Use "Select location on Interactive Map" to place it exactly. Changes are sent to the webmasters for review before they appear.' },

    { id: 'maps-browse', tab: 'cave-maps-section', target: '#cave-maps-search',
      title: 'Cave Maps',
      text: 'Search the collection by cave name and open or download a map. To lay a map over the Interactive Map, use "Add Cave Map Overlay" on the map tab.' },

    { id: 'narratives', tab: 'narrative-tab', target: '#narrative-cave-select',
      title: 'Narratives and trip reports',
      text: 'Pick a cave to read its narratives and trip reports, or add your own. Untick "Show only caves with narratives" to see every cave.' },

    { id: 'updates-feedback', tab: 'site-updates',
      title: 'Site Updates',
      text: 'Every change to the site is listed here. Use "Request a feature" or "Report a bug" to tell the webmasters what you need; you can follow your requests here.' },

    { id: 'pending-review', tab: 'pending-submissions', staff: true,
      title: 'Reviewing submissions',
      text: 'New caves and changes from members wait here. Check each one, then approve it (it goes into the database) or reject it with a reason the member will see.' },

    { id: 'accounts', tab: 'account-management', staff: true,
      title: 'Account Management',
      text: 'Approve new sign-ups, change roles, and turn accounts on or off. "Send reset link" emails a member a link to set a new password; their password stays the same unless they use it.' },
    { id: 'website-mgmt', tab: 'website-management', staff: true,
      title: 'Website Management',
      text: 'Security Alerts, staff activity, data downloads, maintenance mode, the notice banner and backups are all here. Tap Security Alerts to open it.' },
  ];

  const MIN_VISIBLE_PX = 4;
  const CLIPPY_SCRIPT = '/js/clippy.bundle.js?v=2';
  const CLIPPY_STILL = '/assets/clippy/clippy.png';
  const CREDIT = {
    model: 'https://sketchfab.com/3d-models/clippy-fe8e85c14ecd4f6fa5e02ea6ac296eef',
    author: 'https://sketchfab.com/fog_',
    licence: 'https://creativecommons.org/licenses/by/4.0/',
  };
  let prefs = null;        // { enabled, seen: [] }
  let queue = [];          // tips waiting to be shown
  let showing = null;      // the tip on screen
  let waitTimer = null;
  let loggedIn = false;
  let clippyScript = null; // Promise for the bundle
  let clippyLive = false;  // the 3D Clippy is on screen (not the still picture)
  let clippyGen = 0;       // which Clippy is current (one may still be leaving)
  let clippyBorn = 0;      // when the current Clippy popped up
  let pointingAt = null;   // the feature Clippy is standing beside

  const token = () => sessionStorage.getItem('sessionToken');
  const isStaff = () => window.FCSRole && FCSRole.isAdminOrWebmaster();
  const reducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  function injectStyles() {
    if (document.getElementById('fcs-tips-style')) return;
    const st = document.createElement('style');
    st.id = 'fcs-tips-style';
    st.textContent = `
      /* A layer over the page: Clippy and his bubble are placed in it by
         place() below, beside whatever the tip is about */
      .fcs-tip-wrap { position: fixed; inset: 0; z-index: 2990; pointer-events: none; overflow: hidden;
        font: 14px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
      .fcs-clippy { position: absolute; left: 12px; top: calc(100vh - 138px); width: 130px; height: 130px; pointer-events: auto;
        transition: left .9s cubic-bezier(.45,.05,.35,1), top .9s cubic-bezier(.45,.05,.35,1); }
      .fcs-tip-wrap.fcs-follow .fcs-clippy, .fcs-tip-wrap.fcs-follow .fcs-tip { transition-duration: .12s; }
      .fcs-clippy canvas { display: block; }
      .fcs-clippy img { width: 100%; height: 100%; object-fit: contain; cursor: pointer; }
      .fcs-clippy img.fcs-bob { animation: fcs-clippy-bob 2.4s ease-in-out infinite; transform-origin: 50% 100%; }
      @keyframes fcs-clippy-bob { 0%,100% { transform: rotate(-2deg); } 50% { transform: rotate(2deg) translateY(-3px); } }
      .fcs-tip { position: absolute; width: 360px; max-width: calc(100vw - 16px); box-sizing: border-box;
        transition: left .25s, top .25s; pointer-events: auto; background: #ffffe1; color: #1f2937;
        border: 1px solid #6b6340; border-radius: 12px; box-shadow: 0 6px 22px rgba(0,0,0,.25);
        animation: fcs-tip-in .25s ease-out; }
      @keyframes fcs-tip-in { from { opacity: 0; transform: translateY(8px) scale(.97); } }
      /* the bubble's tail, pointing at Clippy (down, or up when the bubble is below him) */
      .fcs-tip::before, .fcs-tip::after { content: ''; position: absolute; left: var(--tail, 52px); border-style: solid; }
      .fcs-tip::before { bottom: -15px; border-width: 15px 12px 0 0; border-color: #6b6340 transparent transparent; }
      .fcs-tip::after { bottom: -13px; margin-left: 1px; border-width: 13px 10px 0 0; border-color: #ffffe1 transparent transparent; }
      .fcs-tip.fcs-below::before { bottom: auto; top: -15px; border-width: 0 12px 15px 0; border-color: transparent transparent #6b6340; }
      .fcs-tip.fcs-below::after { bottom: auto; top: -13px; border-width: 0 10px 13px 0; border-color: transparent transparent #ffffe1; }
      .fcs-tip-head { display: flex; align-items: flex-start; gap: 8px; padding: 10px 10px 0 12px; }
      .fcs-tip h4 { margin: 0; font-size: 15px; color: #1f2937; flex: 1; }
      .fcs-tip p { margin: 4px 12px 8px; }
      .fcs-tip-foot { display: flex; gap: 8px; align-items: center; padding: 0 12px 10px; flex-wrap: wrap; }
      .fcs-tip button { font: 600 13px system-ui, sans-serif; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
      .fcs-tip button.fcs-tip-off { background: transparent; color: #475569; border: none; padding: 6px 2px; text-decoration: underline; margin-right: auto; }
      .fcs-tip button.fcs-tip-off:hover { color: #0f172a; }
      .fcs-tip button.fcs-tip-x { background: transparent; color: #475569; border: none; font-size: 20px; line-height: 1; padding: 0 6px; }
      .fcs-tip button.fcs-tip-x:hover { background: rgba(0,0,0,.06); color: #0f172a; }
      .fcs-tip button.fcs-tip-ok { background: #2a4d69; color: #fff; border: 1px solid #2a4d69; }
      .fcs-tip button.fcs-tip-ok:hover { background: #1e3a52; }
      .fcs-tip-credit { margin: 0 12px 8px; font-size: 10.5px; color: #6b7280; }
      .fcs-tip-credit a { color: #6b7280; }
      .fcs-tip-target { outline: 3px solid #f59e0b !important; outline-offset: 3px; border-radius: 4px;
        animation: fcs-tip-pulse 1.2s ease-in-out 3; }
      @keyframes fcs-tip-pulse { 50% { outline-color: rgba(245,158,11,.25); } }
      @media (max-width: 600px) { .fcs-clippy { width: 100px; height: 100px; top: calc(100vh - 108px); } }
      @media (prefers-reduced-motion: reduce) { .fcs-tip-target, .fcs-tip, .fcs-clippy img.fcs-bob { animation: none; }
        .fcs-clippy, .fcs-tip { transition: none; } }
    `;
    document.head.appendChild(st);
  }

  function save(body) {
    const t = token();
    if (!t) return Promise.resolve(null);
    return fetch('/api/tips-preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify(body),
    }).then(r => (r.ok ? r.json() : null)).then(data => {
      if (data && loggedIn) prefs = data;
      updateMenu();
      return data;
    }).catch(err => { console.warn('Could not save the tip setting:', err); return null; });
  }

  // ---- Clippy ----
  function loadClippy() {
    if (window.FCSClippy) return Promise.resolve(true);
    if (!clippyScript) {
      clippyScript = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = CLIPPY_SCRIPT;
        s.onload = () => resolve(!!window.FCSClippy);
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
    }
    return clippyScript;
  }

  function stillClippy(stage) {
    const img = el('img', reducedMotion() ? null : 'fcs-bob');
    img.src = CLIPPY_STILL;
    img.alt = 'Clippy, the paperclip helper';
    stage.appendChild(img);
  }

  // The wrapper (bubble + Clippy) in the corner; Clippy pops up the first time
  async function ensureClippy() {
    let wrap = document.getElementById('fcs-tip-wrap');
    if (wrap) {
      if (clippyLive && window.FCSClippy) FCSClippy.play('attention');
      return wrap;
    }
    injectStyles();
    wrap = el('div', 'fcs-tip-wrap');
    wrap.id = 'fcs-tip-wrap';
    const stage = el('div', 'fcs-clippy');
    stage.title = 'Clippy';
    wrap.appendChild(stage);
    document.body.appendChild(wrap);
    clippyLive = false;
    clippyBorn = Date.now();
    const gen = ++clippyGen;
    if (!reducedMotion() && await loadClippy()) {
      let live = false;
      try { live = await FCSClippy.mount(stage); } catch (err) { live = false; }
      if (gen !== clippyGen) return null;
      clippyLive = live;
    }
    if (!wrap.isConnected) return null;
    if (!clippyLive) stillClippy(stage);
    return wrap;
  }

  // Clippy says goodbye and the corner is cleared
  function dismissClippy() {
    const wrap = document.getElementById('fcs-tip-wrap');
    if (!wrap) return;
    wrap.id = '';
    const gen = clippyGen;
    const live = clippyLive;
    const gone = () => {
      wrap.remove();
      // Only if no newer Clippy has popped up meanwhile
      if (gen === clippyGen) { if (live && window.FCSClippy) FCSClippy.unmount(); clippyLive = false; }
    };
    if (live && window.FCSClippy) FCSClippy.leave().then(gone); else gone();
  }

  function clearHighlight() {
    document.querySelectorAll('.fcs-tip-target').forEach(n => n.classList.remove('fcs-tip-target'));
  }

  // ---- Where Clippy stands ----
  // Beside the feature a tip is about (to its right, else its left, else
  // below or above it), or in the bottom-left corner when there isn't one.
  // His bubble goes above or below him, on whichever side covers the least
  // of that feature.
  const EDGE = 8, GAP = 10, TAIL = 52;
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const viewW = () => document.documentElement.clientWidth || window.innerWidth;
  const viewH = () => window.innerHeight;
  const stageOf = (wrap) => wrap && wrap.querySelector('.fcs-clippy');

  function onScreen(node) {
    if (!visible(node)) return null;
    const r = node.getBoundingClientRect();
    return r.bottom > 0 && r.top < viewH() && r.right > 0 && r.left < viewW() ? r : null;
  }

  function clippySpot(S, r) {
    const vw = viewW(), vh = viewH();
    if (!r) return { x: 12, y: vh - S - EDGE };
    const midY = clamp(r.top + r.height / 2 - S / 2, EDGE, vh - S - EDGE);
    if (r.right + GAP + S <= vw - EDGE) return { x: r.right + GAP, y: midY };
    if (r.left - GAP - S >= EDGE) return { x: r.left - GAP - S, y: midY };
    // A wide feature (or a phone): under it, or over it, near its left end
    const x = clamp(r.left + 16, EDGE, vw - S - EDGE);
    if (r.bottom + GAP + S <= vh - EDGE) return { x, y: r.bottom + GAP };
    if (r.top - GAP - S >= EDGE) return { x, y: r.top - GAP - S };
    return { x: clamp(r.right - S - 16, EDGE, vw - S - EDGE), y: clamp(r.bottom - S - 8, EDGE, vh - S - EDGE) };
  }

  function overlap(a, b) {
    if (!b) return 0;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  }

  function bubbleSpot(card, spot, S, r) {
    const vw = viewW(), vh = viewH();
    const W = card.offsetWidth, H = card.offsetHeight;
    const cx = spot.x + S / 2;
    const options = [];
    // tail end at Clippy: the bubble reaching right of him, or left of him
    [cx - TAIL, cx - W + TAIL].forEach((l) => {
      const left = clamp(l, EDGE, vw - W - EDGE);
      [{ top: spot.y - H - 14, below: false }, { top: spot.y + S + 14, below: true }].forEach((v) => {
        const box = { left, top: v.top, right: left + W, bottom: v.top + H };
        const fits = v.top >= EDGE && v.top + H <= vh - EDGE;
        options.push({ left, top: v.top, below: v.below, cost: (fits ? 0 : 1e9) + overlap(box, r) });
      });
    });
    return options.reduce((a, b) => (b.cost < a.cost ? b : a));
  }
  function placeBubble(card, spot, S, r) {
    const vh = viewH();
    const W = card.offsetWidth, H = card.offsetHeight;
    const cx = spot.x + S / 2;
    const best = bubbleSpot(card, spot, S, r);
    const top = clamp(best.top, EDGE, Math.max(EDGE, vh - H - EDGE));
    card.style.left = best.left + 'px';
    card.style.top = top + 'px';
    card.classList.toggle('fcs-below', best.below);
    card.style.setProperty('--tail', clamp(cx - best.left - 6, 14, W - 30) + 'px');
  }

  function lookAt(spot, S, r) {
    if (!clippyLive || !window.FCSClippy) return;
    if (!r) { FCSClippy.lookToward(0, 0); return; }
    const dx = (r.left + r.width / 2) - (spot.x + S / 2);
    const dy = (r.top + r.height / 2) - (spot.y + S / 2);
    FCSClippy.lookToward(clamp(dx / 150, -1, 1), clamp(dy / 150, -1, 1));
  }

  // Hops over to the feature (or the corner)
  async function moveClippy(wrap, r) {
    const stage = stageOf(wrap);
    const S = stage.offsetWidth || 130;
    const spot = clippySpot(S, r);
    const from = { x: stage.offsetLeft, y: stage.offsetTop };
    // A Clippy who has only just popped up finishes doing so first
    const settle = 1000 - (Date.now() - clippyBorn);
    if (settle > 0) await wait(settle);
    stage.style.left = spot.x + 'px';
    stage.style.top = spot.y + 'px';
    if (Math.hypot(spot.x - from.x, spot.y - from.y) > 24 && !reducedMotion()) {
      if (clippyLive && window.FCSClippy) {
        FCSClippy.lookToward(0, 0);
        FCSClippy.play('travel', Math.sign(spot.x - from.x));
      }
      await wait(950);
    }
    return { spot, S };
  }

  // Scrolling or resizing: Clippy and his bubble stay with the feature
  let followFrame = 0, followEnd = null;
  function follow() {
    if (followFrame) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = 0;
      const wrap = document.getElementById('fcs-tip-wrap');
      const card = document.getElementById('fcs-tip');
      if (!wrap || !card || card.style.visibility === 'hidden') return;
      wrap.classList.add('fcs-follow');
      const stage = stageOf(wrap);
      const S = stage.offsetWidth || 130;
      const r = onScreen(pointingAt);
      const spot = clippySpot(S, r);
      stage.style.left = spot.x + 'px';
      stage.style.top = spot.y + 'px';
      placeBubble(card, spot, S, r);
      lookAt(spot, S, r);
      clearTimeout(followEnd);
      followEnd = setTimeout(() => wrap.classList.remove('fcs-follow'), 250);
    });
  }
  window.addEventListener('scroll', follow, { passive: true, capture: true });
  window.addEventListener('resize', follow);

  // Removes the speech bubble (Clippy stays if more tips are coming)
  function hideBubble() {
    clearHighlight();
    pointingAt = null;
    const card = document.getElementById('fcs-tip');
    if (card) card.remove();
    showing = null;
  }
  function hide() {
    hideBubble();
    dismissClippy();
  }

  function visible(node) {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    return r.width >= MIN_VISIBLE_PX && r.height >= MIN_VISIBLE_PX;
  }

  function markSeen(tip) {
    if (!prefs || prefs.seen.includes(tip.id)) return;
    prefs.seen.push(tip.id);
    save({ seen: [tip.id] });
  }

  function link(text, href) {
    const a = el('a', null, text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }

  // Shows the next tip in the queue, once nothing else is in the way
  async function showNext() {
    clearTimeout(waitTimer);
    if (!prefs || !prefs.enabled || showing) return;
    queue = queue.filter(t => !prefs.seen.includes(t.id));
    if (!queue.length) { dismissClippy(); return; }
    // Wait for the "What's new" card, a 3D view or the sign-in screen to go away
    if (document.getElementById('site-updates-card') || document.querySelector('.terrain3d-overlay') || !token()) {
      waitTimer = setTimeout(showNext, 1000);
      return;
    }
    const tip = queue.shift();
    const left = queue.length;
    showing = tip;
    const wrap = await ensureClippy();
    if (!wrap || showing !== tip) return;

    const card = el('div', 'fcs-tip');
    card.id = 'fcs-tip';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-labelledby', 'fcs-tip-title');
    const head = el('div', 'fcs-tip-head');
    const h = el('h4', null, tip.title);
    h.id = 'fcs-tip-title';
    const x = el('button', 'fcs-tip-x', '×');
    x.type = 'button'; x.title = 'Close'; x.setAttribute('aria-label', 'Close');
    head.appendChild(h); head.appendChild(x);
    const foot = el('div', 'fcs-tip-foot');
    const off = el('button', 'fcs-tip-off', 'Turn off tips');
    off.type = 'button';
    const ok = el('button', 'fcs-tip-ok', left ? `Next tip (${left} more)` : 'Got it');
    ok.type = 'button';
    foot.appendChild(off); foot.appendChild(ok);
    // The model's licence (CC BY 4.0) asks for this credit
    const credit = el('div', 'fcs-tip-credit');
    credit.appendChild(document.createTextNode('Clippy 3D model by '));
    credit.appendChild(link('Fog', CREDIT.author));
    credit.appendChild(document.createTextNode(' ('));
    credit.appendChild(link('source', CREDIT.model));
    credit.appendChild(document.createTextNode('), '));
    credit.appendChild(link('CC BY 4.0', CREDIT.licence));
    credit.appendChild(document.createTextNode(', animated for this site.'));
    card.appendChild(head); card.appendChild(el('p', null, tip.text)); card.appendChild(foot); card.appendChild(credit);

    let target = tip.target && document.querySelector(tip.target);
    if (!visible(target)) target = null;
    if (target) {
      // Bring it on screen if it's above or below what's showing
      const r = target.getBoundingClientRect();
      if (r.bottom < 0 || r.top > viewH() - 40) {
        target.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
        await wait(reducedMotion() ? 50 : 600);
        if (showing !== tip) return;
      }
    }
    // On a small screen there may be no room for Clippy and his bubble
    // without covering it: the page scrolls it up near the top to make some
    card.style.visibility = 'hidden';
    wrap.appendChild(card);
    if (target) {
      const S0 = (stageOf(wrap) || {}).offsetWidth || 130;
      const r0 = onScreen(target);
      if (r0 && r0.top > 80 && bubbleSpot(card, clippySpot(S0, r0), S0, r0).cost > 0) {
        window.scrollBy({ top: r0.top - 70, behavior: reducedMotion() ? 'auto' : 'smooth' });
        await wait(reducedMotion() ? 50 : 600);
        if (showing !== tip) return;
      }
    }
    card.remove();
    // Clippy hops over to it, then the bubble appears and he points it out
    pointingAt = target;
    const { spot, S } = await moveClippy(wrap, onScreen(target));
    if (showing !== tip || !wrap.isConnected) return;
    const r = onScreen(target);
    card.style.visibility = 'hidden';
    wrap.appendChild(card);
    placeBubble(card, spot, S, r);
    card.style.visibility = '';
    if (target) target.classList.add('fcs-tip-target');
    lookAt(spot, S, r);
    if (target && clippyLive && window.FCSClippy) FCSClippy.play('point');

    const done = () => { markSeen(tip); hideBubble(); document.removeEventListener('keydown', onKey); };
    const closeAll = () => { done(); queue = []; dismissClippy(); };
    const onKey = (e) => { if (e.key === 'Escape' && showing === tip && !document.querySelector('.terrain3d-overlay')) closeAll(); };
    x.addEventListener('click', closeAll);
    ok.addEventListener('click', () => { done(); setTimeout(showNext, 250); });
    off.addEventListener('click', () => { done(); setEnabled(false); });
    document.addEventListener('keydown', onKey);
  }

  function tipsFor(tab) {
    return TIPS.filter(t => t.tab === tab && (!t.staff || isStaff()));
  }

  // A tab was opened: its unread tips replace whatever was waiting
  function onTab(tab) {
    if (!prefs || !prefs.enabled) return;
    hideBubble();
    queue = tipsFor(tab).filter(t => !prefs.seen.includes(t.id));
    if (!queue.length) { dismissClippy(); return; }
    // The map's own buttons (3D, Sink Scan) are drawn a moment after the tab opens
    setTimeout(showNext, tab === 'map-tab' ? 1200 : 400);
  }

  function setEnabled(on) {
    if (!prefs) return;
    prefs.enabled = on;
    if (!on) { hide(); queue = []; }
    updateMenu();
    save({ enabled: on }).then(() => {
      if (on) {
        const active = document.querySelector('.tab.active');
        queue = tipsFor('*').concat(active ? tipsFor(active.getAttribute('data-tab')) : []);
        showNext();
      }
    });
  }

  // The ⚙️ menu item
  function updateMenu() {
    const btn = document.getElementById('tips-toggle-btn');
    if (!btn) return;
    btn.textContent = prefs && !prefs.enabled ? 'Turn On Tips' : 'Turn Off Tips';
    btn.title = prefs && !prefs.enabled ? 'Shows the tips again, from the start' : 'Stops the tip pop-ups';
  }
  function toggleFromMenu() {
    if (prefs) setEnabled(!prefs.enabled);
  }

  // After login: load this account's setting, then show the welcome tip and
  // those for the tab that's open
  async function startAfterLogin() {
    loggedIn = true;
    hide();
    queue = [];
    try {
      const res = await fetch('/api/tips-preferences', { headers: { Authorization: 'Bearer ' + token() } });
      prefs = res.ok ? await res.json() : null;
    } catch (err) {
      prefs = null;
    }
    updateMenu();
    if (!prefs || !prefs.enabled || !loggedIn) return;
    const active = document.querySelector('.tab.active');
    queue = tipsFor('*').concat(active ? tipsFor(active.getAttribute('data-tab')) : []);
    setTimeout(showNext, 800);
  }

  function stop() {
    loggedIn = false;
    clearTimeout(waitTimer);
    hide();
    queue = [];
    prefs = null;
  }

  // Tabs are plain <div class="tab" data-tab="..."> elements
  document.addEventListener('click', (e) => {
    const tab = e.target && e.target.closest && e.target.closest('.tab[data-tab]');
    if (tab && loggedIn) onTab(tab.getAttribute('data-tab'));
  });

  window.FCSTips = { startAfterLogin, stop, toggleFromMenu, TIPS };
})();
