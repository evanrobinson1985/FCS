// Website Management > Add Missing Caves.
//
// Reads a cave file (JSON: { source, caves: [...] }, as prepared from an old
// survey index) and adds only the caves whose numbers aren't in the database
// yet. "Check File" asks the server (/api/caves/import-missing, preview) what
// would be added and what is skipped; nothing is saved until "Add" is
// pressed. Caves already in the database are never changed.
(function () {
  let pending = null;

  function el(tag, text, style) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (style) e.style.cssText = style;
    return e;
  }
  function list(title, items, fmt, open) {
    const d = document.createElement('details');
    if (open) d.open = true;
    d.appendChild(el('summary', `${title} (${items.length})`, 'cursor:pointer;font-weight:600;margin-top:6px;'));
    const ul = el('ul', null, 'max-height:240px;overflow:auto;margin:6px 0;font-size:0.9em;');
    items.forEach((it) => ul.appendChild(el('li', fmt(it))));
    d.appendChild(ul);
    return d;
  }
  function show(r) {
    const out = document.getElementById('cave-import-result');
    out.textContent = '';
    out.appendChild(el('p', r.preview
      ? `Preview: ${r.added.length} cave(s) would be added. Nothing has been saved yet.`
      : `Done: ${r.added.length} cave(s) added. A backup was made first (Backups & Recovery).`, 'font-weight:600;margin:6px 0;'));
    if (r.added.length) out.appendChild(list(r.preview ? 'Would be added' : 'Added', r.added,
      (x) => `${x.id}: ${x.name}${x.entrances ? ` (+${x.entrances} more entrance${x.entrances > 1 ? 's' : ''})` : ''}`, false));
    if (r.sameName && r.sameName.length) {
      const d = list(r.preview ? 'A cave with the same or a similar name is already in that county - not added unless ticked' : 'Not added: a cave with the same or a similar name is already in that county', r.sameName, () => '', true);
      const ul = d.querySelector('ul');
      ul.textContent = '';
      r.sameName.forEach((x) => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        if (r.preview) {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'cave-import-anyway';
          cb.value = x.ref;
          cb.addEventListener('change', updateButton);
          label.appendChild(cb);
          label.appendChild(document.createTextNode(' Add anyway: '));
        }
        const m = x.matches.map((k) => `${k.how}: ${k.id} ${k.name}${k.matched && k.matched !== k.name ? ' (entrance "' + k.matched + '")' : ''}`).join('; ');
        label.appendChild(document.createTextNode(`${x.ref} ${x.name} — ${m}`));
        li.appendChild(label);
        ul.appendChild(li);
      });
      out.appendChild(d);
    }
    if (r.existing.length) out.appendChild(list('Already in the database, skipped', r.existing,
      (x) => `${x.ref} ${x.name} → already ${x.id}${x.existingName ? ' (' + x.existingName + ')' : ''}`, false));
    if (r.invalid.length) out.appendChild(list('Not added', r.invalid, (x) => `${x.ref} ${x.name}: ${x.reason}`, false));
    lastPreview = r.preview ? r : null;
    updateButton();
  }
  let lastPreview = null;
  function ticked() { return [...document.querySelectorAll('.cave-import-anyway:checked')].map((cb) => cb.value); }
  function updateButton() {
    const go = document.getElementById('cave-import-go');
    const n = lastPreview ? lastPreview.added.length + ticked().length : 0;
    go.hidden = !n;
    go.textContent = `Add ${n} cave(s)`;
  }
  async function send(preview) {
    const res = await fetch('/api/caves/import-missing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caves: pending.caves, source: pending.source, preview, addAnyway: preview ? [] : ticked() }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `The server said ${res.status}.`);
    return body;
  }

  window.previewCaveImport = async function () {
    const out = document.getElementById('cave-import-result');
    const file = document.getElementById('cave-import-file').files[0];
    document.getElementById('cave-import-go').hidden = true;
    if (!file) { out.textContent = 'Pick the cave file (.json) first.'; return; }
    let data;
    try { data = JSON.parse(await file.text()); } catch { out.textContent = 'That file isn\'t a cave file (it isn\'t valid JSON).'; return; }
    const caves = Array.isArray(data) ? data : data && Array.isArray(data.caves) ? data.caves : null;
    if (!caves || !caves.length) { out.textContent = 'No caves found in that file.'; return; }
    const source = document.getElementById('cave-import-source').value.trim() || (data && data.source) || '';
    if (!source) { out.textContent = 'Enter where these caves came from; it is noted on each one.'; return; }
    pending = { caves, source };
    out.textContent = `Found ${caves.length} caves. Checking which are already in the database…`;
    try { show(await send(true)); } catch (e) { out.textContent = e.message; }
  };

  window.runCaveImport = async function () {
    if (!pending) return;
    const go = document.getElementById('cave-import-go');
    if (!confirm(`Add ${go.textContent.replace(/\D+/g, '')} new caves to the database? Caves already in it are not changed.`)) return;
    go.disabled = true;
    try {
      show(await send(false));
      if (typeof window.loadCaveDatabaseFromServer === 'function') { try { window.loadCaveDatabaseFromServer(); } catch { /* the map refreshes on next load */ } }
    } catch (e) {
      document.getElementById('cave-import-result').appendChild(el('p', e.message, 'color:#b3261e;'));
    } finally { go.disabled = false; }
  };
})();
