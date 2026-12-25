// Website Management > Cave Database History.
//
// Lists the recent changes to the cave database (each save keeps a copy of
// the version before it; see /api/cave-database/history in server.js) with
// what each one added, removed or changed, and an "Undo" button that puts
// the cave database back as it was just before that change. Only the cave
// database changes - accounts, narratives and settings are left alone and
// nobody is signed out. An undo is itself a change, so it can be undone too.
(function () {
  function el(tag, text, style) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (style) e.style.cssText = style;
    return e;
  }
  function when(iso) {
    try { return new Date(iso).toLocaleString(); } catch { return iso; }
  }
  function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }
  function summary(c) {
    const parts = [];
    if (c.counts.added) parts.push(`${c.counts.added} added`);
    if (c.counts.removed) parts.push(`${c.counts.removed} removed`);
    if (c.counts.changed) parts.push(`${c.counts.changed} changed`);
    return parts.length ? parts.join(', ') : 'no cave differences';
  }
  function names(title, list, total) {
    if (!list.length) return null;
    const d = el('details');
    d.appendChild(el('summary', `${title} (${total})`, 'cursor:pointer;'));
    const ul = el('ul', null, 'margin:4px 0 6px;font-size:0.92em;max-height:180px;overflow:auto;');
    list.forEach((x) => ul.appendChild(el('li', `${x.id}${x.name ? ': ' + x.name : ''}`)));
    if (total > list.length) ul.appendChild(el('li', `…and ${total - list.length} more`, 'color:#666;'));
    d.appendChild(ul);
    return d;
  }

  async function undo(file, at, after) {
    const msg = `Put the cave database back to how it was just before ${when(at)}?\n\n` +
      'This undoes that change and every change made after it. Only the cave database changes; nobody is signed out. ' +
      'You can undo this too, from the same list.';
    if (!confirm(msg)) return false;
    // The server asks for your password first (the page prompts for it)
    const res = await fetch('/api/cave-database/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || `The server said ${res.status}.`); return false; }
    alert(`Done: the cave database is back to how it was before ${when(at)} (${plural(body.caves, 'cave')}).`);
    if (typeof window.loadCaveDatabaseFromServer === 'function') { try { window.loadCaveDatabaseFromServer(); } catch { /* refreshes on next load */ } }
    if (after) after(body);
    return true;
  }
  window.undoCaveDatabaseChange = undo;

  window.loadCaveHistory = async function () {
    const out = document.getElementById('cave-history-list');
    if (!out) return;
    out.textContent = 'Loading…';
    let data;
    try {
      const res = await fetch('/api/cave-database/history', { cache: 'no-store' });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || `The server said ${res.status}.`);
    } catch (e) { out.textContent = e.message || 'Couldn\'t load the history.'; return; }
    out.textContent = '';
    out.appendChild(el('p', `The cave database has ${plural(data.current, 'cave')} now. The last ${data.keep} changes are kept.`, 'margin:4px 0 8px;'));
    if (!data.changes.length) { out.appendChild(el('p', 'No changes saved yet.', 'color:#666;')); return; }
    data.changes.forEach((c, i) => {
      const row = el('div', null, 'border:1px solid #e3e3e3;border-radius:6px;padding:8px 10px;margin-bottom:6px;');
      const top = el('div', null, 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;');
      top.appendChild(el('strong', when(c.at)));
      if (c.unreadable) {
        top.appendChild(el('span', 'This saved version can\'t be read.', 'color:#b3261e;'));
        row.appendChild(top); out.appendChild(row); return;
      }
      top.appendChild(el('span', c.what ? (c.undoOf ? `${c.what} ${when(c.undoOf)}` : c.what) : summary(c)));
      const who = typeof c.by === 'string' ? c.by : (c.by || []).join(', ');
      if (who) top.appendChild(el('span', `by ${who}`, 'color:#555;'));
      top.appendChild(el('span', `${c.cavesBefore} → ${c.cavesAfter} caves`, 'color:#555;'));
      if (i === 0) top.appendChild(el('span', 'latest', 'background:#e8f0fe;color:#1a4fb5;border-radius:10px;padding:1px 8px;font-size:0.85em;'));
      const btn = el('button', i === 0 ? 'Undo this change' : 'Undo back to before this');
      btn.type = 'button';
      btn.className = 'btn-danger';
      btn.style.marginLeft = 'auto';
      btn.onclick = async () => { btn.disabled = true; try { if (await undo(c.file, c.at)) window.loadCaveHistory(); } finally { btn.disabled = false; } };
      top.appendChild(btn);
      row.appendChild(top);
      if (c.what) row.appendChild(el('div', summary(c), 'color:#555;font-size:0.92em;margin-top:2px;'));
      [names('Added', c.added, c.counts.added), names('Removed', c.removed, c.counts.removed), names('Changed', c.changed, c.counts.changed)]
        .forEach((d) => d && row.appendChild(d));
      out.appendChild(row);
    });
  };
})();
