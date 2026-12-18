// "Photos Waiting for Approval" on the Pending Submissions tab: photos
// members added to narratives, hidden from other members until a reviewer
// approves them (GET/POST /api/photo-reviews in server.js).
(function () {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function decide(file, decision, card) {
    if (decision === 'reject' && !confirm('Reject this photo? It will be deleted and taken out of the narrative.')) return;
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const res = await fetch(`/api/photo-reviews/${encodeURIComponent(file)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed');
      card.remove();
      const list = document.getElementById('photo-reviews-list');
      if (list && !list.children.length) list.innerHTML = '<p>No photos waiting for approval.</p>';
    } catch (err) {
      alert(`Couldn't ${decision} the photo: ${err.message}`);
      card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  }

  async function load() {
    const list = document.getElementById('photo-reviews-list');
    if (!list) return;
    list.innerHTML = '<p>Loading photos…</p>';
    try {
      const res = await fetch('/api/photo-reviews');
      if (res.status === 403) { list.innerHTML = ''; return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const photos = await res.json();
      list.innerHTML = '';
      if (!photos.length) { list.innerHTML = '<p>No photos waiting for approval.</p>'; return; }
      for (const p of photos) {
        const card = document.createElement('div');
        card.className = 'photo-review-card';
        const src = window.withAuthToken ? window.withAuthToken(p.url) : p.url;
        const when = p.uploadedAt ? new Date(p.uploadedAt).toLocaleString() : '';
        const cave = p.caveId ? `${esc(p.caveName || p.caveId)} (${esc(p.caveId)})` : 'Not in a saved narrative yet';
        card.innerHTML = `
          <a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="Photo from ${esc(p.uploader)}"></a>
          <div class="photo-review-info">
            <div><strong>${esc(p.uploader)}</strong> · ${esc(when)}</div>
            <div>Cave: ${cave}</div>
            <div class="photo-review-actions">
              <button type="button" class="btn primary" data-d="approve">✓ Approve</button>
              <button type="button" class="btn" data-d="reject">✗ Reject</button>
            </div>
          </div>`;
        card.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => decide(p.file, b.dataset.d, card)));
        list.appendChild(card);
      }
    } catch (err) {
      list.innerHTML = '<p>Could not load photos waiting for approval.</p>';
    }
  }

  window.PhotoReviews = { load };
})();
