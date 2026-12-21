// "Cave Maps Waiting for Approval" on the Pending Submissions tab: maps
// members uploaded, hidden from other members until a reviewer approves
// them (GET/POST /api/map-reviews in server.js).
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function decide(key, decision, card) {
    if (decision === 'reject' && !confirm('Reject this map? Its files will be deleted.')) return;
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const res = await fetch(`/api/map-reviews/${encodeURIComponent(key)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      card.remove();
      const list = document.getElementById('map-reviews-list');
      if (list && !list.children.length) list.innerHTML = '<p>No cave maps waiting for approval.</p>';
      if (typeof window.loadAvailableCaveMaps === 'function') window.loadAvailableCaveMaps();
    } catch (err) {
      alert(`Couldn't ${decision} the map: ${err.message}`);
      card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  }

  async function load() {
    const list = document.getElementById('map-reviews-list');
    if (!list) return;
    list.innerHTML = '<p>Loading cave maps…</p>';
    try {
      const res = await fetch('/api/map-reviews');
      if (res.status === 403) { list.innerHTML = ''; return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const maps = await res.json();
      list.innerHTML = '';
      if (!maps.length) { list.innerHTML = '<p>No cave maps waiting for approval.</p>'; return; }
      for (const m of maps) {
        const card = document.createElement('div');
        card.className = 'photo-review-card';
        const when = m.uploadedAt ? new Date(m.uploadedAt).toLocaleString() : '';
        const cave = m.caveId ? `${esc(m.caveName || m.caveId)} (${esc(m.caveId)})` : 'No cave given';
        const href = m.url ? (window.withAuthToken ? window.withAuthToken(m.url + '?download=1') : m.url + '?download=1') : '';
        card.innerHTML = `
          <div class="photo-review-info">
            <div><strong>${esc(m.name)}</strong> (${m.kind === 'geotiff' ? 'GeoTIFF' : 'Shapefile'})</div>
            <div>From <strong>${esc(m.uploader)}</strong> · ${esc(when)}</div>
            <div>Cave: ${cave}</div>
            <div style="color:#555;font-size:0.9em;">Files: ${m.files.map(esc).join(', ')}${href ? ` · <a href="${esc(href)}" target="_blank" rel="noopener">Download to check</a>` : ''}</div>
            <div class="photo-review-actions">
              <button type="button" class="btn primary" data-d="approve">✓ Approve</button>
              <button type="button" class="btn" data-d="reject">✗ Reject</button>
            </div>
          </div>`;
        card.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => decide(m.key, b.dataset.d, card)));
        list.appendChild(card);
      }
    } catch (err) {
      list.innerHTML = '<p>Could not load cave maps waiting for approval.</p>';
    }
  }

  window.MapReviews = { load };
})();
