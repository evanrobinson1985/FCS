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
 * Text is always inserted with textContent, never as HTML.
 */
(function () {
  'use strict';

  // tab: the data-tab it belongs to ('*' = right after login)
  // target: what to highlight (optional)
  // staff: only for admins and webmasters
  const TIPS = [
    { id: 'welcome', tab: '*', title: 'Welcome',
      text: 'Tips like this one explain each part of the site the first time you open it. You can turn them off here, or any time from the ⚙️ menu at the top.' },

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
  let prefs = null;        // { enabled, seen: [] }
  let queue = [];          // tips waiting to be shown
  let showing = null;      // the tip on screen
  let waitTimer = null;
  let loggedIn = false;

  const token = () => sessionStorage.getItem('sessionToken');
  const isStaff = () => window.FCSRole && FCSRole.isAdminOrWebmaster();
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
      .fcs-tip { position: fixed; left: 16px; bottom: 16px; z-index: 2990; width: 340px; max-width: calc(100vw - 32px);
        background: #fff; color: #1f2937; border-radius: 10px; border-top: 4px solid #2a4d69;
        box-shadow: 0 8px 28px rgba(0,0,0,.28); font: 14px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
      .fcs-tip-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px 2px; }
      .fcs-tip-head .fcs-tip-kicker { font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: #64748b; flex: 1; }
      .fcs-tip h4 { margin: 0 12px 4px; font-size: 16px; color: #2a4d69; }
      .fcs-tip p { margin: 0 12px 10px; }
      .fcs-tip-foot { display: flex; gap: 8px; align-items: center; padding: 8px 12px 10px; border-top: 1px solid #e5e7eb; flex-wrap: wrap; }
      .fcs-tip button { font: 600 13px system-ui, sans-serif; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
      .fcs-tip button.fcs-tip-off { background: transparent; color: #475569; border: none; padding: 6px 4px; text-decoration: underline; margin-right: auto; }
      .fcs-tip button.fcs-tip-off:hover { color: #0f172a; }
      .fcs-tip button.fcs-tip-x { background: transparent; color: #475569; border: none; font-size: 20px; line-height: 1; padding: 0 6px; }
      .fcs-tip button.fcs-tip-x:hover { background: #f1f5f9; color: #0f172a; }
      .fcs-tip button.fcs-tip-ok { background: #2a4d69; color: #fff; border: 1px solid #2a4d69; }
      .fcs-tip button.fcs-tip-ok:hover { background: #1e3a52; }
      .fcs-tip-target { outline: 3px solid #f59e0b !important; outline-offset: 3px; border-radius: 4px;
        animation: fcs-tip-pulse 1.2s ease-in-out 3; }
      @keyframes fcs-tip-pulse { 50% { outline-color: rgba(245,158,11,.25); } }
      @media (max-width: 600px) { .fcs-tip { left: 8px; right: 8px; bottom: 8px; width: auto; max-width: none; } }
      @media (prefers-reduced-motion: reduce) { .fcs-tip-target { animation: none; } }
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

  function clearHighlight() {
    document.querySelectorAll('.fcs-tip-target').forEach(n => n.classList.remove('fcs-tip-target'));
  }

  function hide() {
    clearHighlight();
    const card = document.getElementById('fcs-tip');
    if (card) card.remove();
    showing = null;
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

  // Shows the next tip in the queue, once nothing else is in the way
  function showNext() {
    clearTimeout(waitTimer);
    if (!prefs || !prefs.enabled || showing) return;
    queue = queue.filter(t => !prefs.seen.includes(t.id));
    if (!queue.length) return;
    // Wait for the "What's new" card, a 3D view or the sign-in screen to go away
    if (document.getElementById('site-updates-card') || document.querySelector('.terrain3d-overlay') || !token()) {
      waitTimer = setTimeout(showNext, 1000);
      return;
    }
    const tip = queue.shift();
    const left = queue.length;
    showing = tip;
    injectStyles();

    const card = el('div', 'fcs-tip');
    card.id = 'fcs-tip';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-labelledby', 'fcs-tip-title');
    const head = el('div', 'fcs-tip-head');
    head.appendChild(el('span', 'fcs-tip-kicker', '💡 Tip'));
    const x = el('button', 'fcs-tip-x', '×');
    x.type = 'button'; x.title = 'Close'; x.setAttribute('aria-label', 'Close');
    head.appendChild(x);
    const h = el('h4', null, tip.title);
    h.id = 'fcs-tip-title';
    const foot = el('div', 'fcs-tip-foot');
    const off = el('button', 'fcs-tip-off', 'Turn off tips');
    off.type = 'button';
    const ok = el('button', 'fcs-tip-ok', left ? `Next tip (${left} more)` : 'Got it');
    ok.type = 'button';
    foot.appendChild(off); foot.appendChild(ok);
    card.appendChild(head); card.appendChild(h); card.appendChild(el('p', null, tip.text)); card.appendChild(foot);
    document.body.appendChild(card);

    const target = tip.target && document.querySelector(tip.target);
    if (visible(target)) {
      target.classList.add('fcs-tip-target');
      // Bring it on screen if it's above or below what's showing
      const r = target.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight - 40) {
        const smooth = !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
        target.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
      }
    }

    const done = () => { markSeen(tip); hide(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape' && showing === tip && !document.querySelector('.terrain3d-overlay')) { done(); queue = []; } };
    x.addEventListener('click', () => { done(); queue = []; });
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
    hide();
    queue = tipsFor(tab);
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
