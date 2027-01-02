// "Pair Maps with Caves" on the Cave Maps page, and "Map Pairings Waiting
// for Approval" on the Pending Submissions tab (/api/map-pairing in
// server.js). A paired map shows on its cave's profile and leaves the
// "not yet paired" list; a cave can have any number of maps.
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KIND = { scan: 'Cave Maps page', geotiff: 'GeoTIFF', shapefile: 'Shapefile' };
  let maps = [];
  const $ = (id) => document.getElementById(id);
  const caves = () => (Array.isArray(window.caveDatabase) ? window.caveDatabase : []);
  const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function caveFromInput() {
    const v = ($('pair-cave').value || '').trim();
    if (!v) return null;
    const id = v.split(/\s+[—-]\s+|\s+/)[0].toUpperCase();
    return caves().find((c) => String(c.id).toUpperCase() === id) || null;
  }

  function fillCaveList() {
    const dl = $('pair-cave-list');
    if (!dl || dl.dataset.count === String(caves().length)) return;
    dl.innerHTML = caves().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((c) => `<option value="${esc(c.id)} — ${esc(c.name || '')}"></option>`).join('');
    dl.dataset.count = String(caves().length);
  }

  function label(m) {
    const w = m.waiting.length ? ` · suggested: ${m.waiting.map((x) => x.cave).join(', ')} (waiting for approval)` : '';
    return `${m.name} [${KIND[m.kind] || m.kind}]${w}`;
  }

  function fillMapList(keep) {
    const sel = $('pair-map');
    if (!sel) return;
    const q = squash($('pair-map-search').value);
    const shown = q ? maps.filter((m) => squash(m.filename).includes(q)) : maps;
    sel.innerHTML = `<option value="">${maps.length ? `— pick a map (${shown.length} of ${maps.length}) —` : '(every map is paired with a cave)'}</option>`
      + shown.slice(0, 3000).map((m) => `<option value="${esc(m.key)}">${esc(label(m))}</option>`).join('');
    if (keep && shown.some((m) => m.key === keep)) sel.value = keep;
    suggest();
  }

  // Caves whose name, or ID number, is in the map's file name
  function suggest() {
    const box = $('pair-suggest');
    if (!box) return;
    const m = maps.find((x) => x.key === $('pair-map').value);
    if (!m) { box.innerHTML = ''; return; }
    const file = squash(m.filename);
    const nums = new Set((m.filename.match(/\d+/g) || []).map((n) => String(Number(n))));
    const byName = [], byNum = [];
    for (const c of caves()) {
      const nm = squash(String(c.name || '').replace(/\b(cave|cavern|caverns|sink|sinkhole|spring|springs|the)\b/gi, ''));
      if (nm.length >= 5 && file.includes(nm)) byName.push(c);
      else { const n = String(c.id || '').match(/(\d+)$/); if (n && nums.has(String(Number(n[1])))) byNum.push(c); }
    }
    const picks = [...byName, ...byNum].slice(0, 8);
    box.innerHTML = picks.length
      ? 'Maybe: ' + picks.map((c) => `<button type="button" class="pair-chip" data-id="${esc(c.id)}">${esc(c.id)} ${esc(c.name || '')}</button>`).join(' ')
      : '';
  }

  async function load() {
    const panel = $('map-pairing-panel');
    if (!panel) return;
    fillCaveList();
    const st = $('pair-count');
    try {
      const res = await fetch('/api/map-pairing/maps', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      maps = data.maps || [];
      st.textContent = `${maps.length} of ${data.total} maps not yet paired with a cave.`;
      fillMapList($('pair-map').value);
    } catch (err) {
      st.textContent = `Couldn't load the maps: ${err.message}`;
    }
  }

  async function pair() {
    const msg = $('pair-msg');
    const key = $('pair-map').value;
    const cave = caveFromInput();
    if (!key) { msg.textContent = 'Pick a map first.'; return; }
    if (!cave) { msg.textContent = 'Pick a cave from the list (type its ID or name).'; return; }
    const btn = $('pair-btn');
    btn.disabled = true;
    msg.textContent = 'Saving…';
    try {
      const res = await fetch('/api/map-pairing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, caveId: cave.id }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not pair them');
      msg.textContent = data.message || 'Done.';
      // on to the next map in the list
      const i = [...$('pair-map').options].findIndex((o) => o.value === key);
      const next = $('pair-map').options[i + 1];
      await load();
      if (data.paired && next && [...$('pair-map').options].some((o) => o.value === next.value)) $('pair-map').value = next.value;
      $('pair-cave').value = '';
      suggest();
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  // Picking a map to look at on the Cave Maps page picks it here too
  function selectFile(filename) {
    const m = maps.find((x) => x.filename === filename);
    if (!m) return;
    $('pair-map-search').value = '';
    fillMapList(m.key);
  }

  function wire() {
    const panel = $('map-pairing-panel');
    if (!panel || panel.dataset.wired) return;
    panel.dataset.wired = '1';
    $('pair-map-search').addEventListener('input', () => fillMapList($('pair-map').value));
    $('pair-map').addEventListener('change', () => { $('pair-msg').textContent = ''; suggest(); });
    $('pair-btn').addEventListener('click', pair);
    $('pair-cave').addEventListener('focus', fillCaveList);
    $('pair-suggest').addEventListener('click', (e) => {
      const b = e.target.closest('.pair-chip');
      if (!b) return;
      const c = caves().find((x) => x.id === b.dataset.id);
      if (c) $('pair-cave').value = `${c.id} — ${c.name || ''}`;
    });
  }

  // ---- Pending Submissions: members' pairings ----
  async function decide(p, decision, card) {
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const res = await fetch(`/api/map-pairing/proposals/${encodeURIComponent(p.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      loadReviews();
      load();
    } catch (err) {
      alert(`Couldn't ${decision} it: ${err.message}`);
      card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  }

  async function loadReviews() {
    const list = $('map-pairing-reviews-list');
    if (!list) return;
    try {
      const res = await fetch('/api/map-pairing/proposals', { cache: 'no-store' });
      if (res.status === 403) { list.innerHTML = ''; return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const items = await res.json();
      list.innerHTML = items.length ? '' : '<p>No map pairings waiting for approval.</p>';
      for (const p of items) {
        const card = document.createElement('div');
        card.className = 'photo-review-card';
        const link = p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.filename)}</a>` : esc(p.filename);
        card.innerHTML = `<div class="photo-review-info">
          <div><strong>${link}</strong> (${esc(KIND[p.kind] || p.kind)}) → <strong>${esc(p.cave)}</strong></div>
          <div>Suggested by ${esc(p.by)}${p.at ? ` on ${esc(new Date(p.at).toLocaleString())}` : ''}</div>
          ${p.alreadyPaired ? `<div style="color:#b45309">Already paired with ${esc(p.alreadyPaired)}.</div>` : ''}
          <div class="photo-review-actions"><button type="button" class="btn primary" data-d="approve">✓ Approve</button> <button type="button" class="btn" data-d="reject">✗ Reject</button></div>
        </div>`;
        card.querySelector('[data-d="approve"]').addEventListener('click', () => decide(p, 'approve', card));
        card.querySelector('[data-d="reject"]').addEventListener('click', () => decide(p, 'reject', card));
        list.appendChild(card);
      }
    } catch (err) {
      list.innerHTML = `<p>Couldn't load map pairings: ${esc(err.message)}</p>`;
    }
  }

  window.MapPairing = { load: () => { wire(); return load(); }, loadReviews, selectFile };
})();
