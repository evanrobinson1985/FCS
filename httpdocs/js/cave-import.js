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
      : `Done: ${r.added.length} cave(s) added. A backup was made first; "Undo this import" below takes them back out.`, 'font-weight:600;margin:6px 0;'));
    const describe = (x) => `${x.id}: ${x.name}${x.entrances ? ` (+${x.entrances} more entrance${x.entrances > 1 ? 's' : ''})` : ''}`;
    if (r.added.length && !r.preview) out.appendChild(list('Added', r.added, describe, false));
    if (!r.preview && r.undoTo && r.added.length && typeof window.undoCaveDatabaseChange === 'function') {
      // Puts the cave database back as it was just before this import
      const u = el('button', 'Undo this import'); u.type = 'button'; u.className = 'btn-danger';
      u.style.margin = '6px 0';
      u.onclick = async () => {
        u.disabled = true;
        const at = r.undoTo.replace(/^cave-database\.|\.json$/g, '').replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
        const done = await window.undoCaveDatabaseChange(r.undoTo, at, () => {
          u.replaceWith(el('p', 'Undone: the caves from this import were taken back out.', 'font-weight:600;color:#1f5d27;'));
          if (typeof window.loadCaveHistory === 'function') window.loadCaveHistory();
        });
        if (!done) u.disabled = false;
      };
      out.appendChild(u);
    }
    if (r.added.length && r.preview) {
      // Each cave can be unticked so it isn't added
      const d = list('Would be added - untick any cave you don\'t want added', r.added, () => '', true);
      const ul = d.querySelector('ul');
      ul.textContent = '';
      const bar = el('div', null, 'display:flex;gap:6px;margin:6px 0;');
      const all = el('button', 'Tick all'); all.type = 'button';
      const none = el('button', 'Untick all'); none.type = 'button';
      const setAll = (v) => { ul.querySelectorAll('.cave-import-keep').forEach((cb) => { cb.checked = v; }); updateButton(); };
      all.addEventListener('click', () => setAll(true));
      none.addEventListener('click', () => setAll(false));
      bar.append(all, none);
      d.insertBefore(bar, ul);
      r.added.forEach((x) => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.className = 'cave-import-keep';
        cb.value = x.ref;
        cb.addEventListener('change', updateButton);
        label.append(cb, document.createTextNode(' ' + describe(x)));
        li.appendChild(label);
        ul.appendChild(li);
      });
      out.appendChild(d);
    }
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
    if (r.notChosen && r.notChosen.length) out.appendChild(list('Not added: unticked', r.notChosen, (x) => `${x.ref} ${x.name}`, false));
    if (r.existing.length) out.appendChild(list('Already in the database, skipped', r.existing,
      (x) => `${x.ref} ${x.name} → already ${x.id}${x.existingName ? ' (' + x.existingName + ')' : ''}`, false));
    if (r.invalid.length) out.appendChild(list('Not added', r.invalid, (x) => `${x.ref} ${x.name}: ${x.reason}`, false));
    lastPreview = r.preview ? r : null;
    updateButton();
  }
  let lastPreview = null;
  function ticked() { return [...document.querySelectorAll('.cave-import-anyway:checked')].map((cb) => cb.value); }
  function excluded() { return new Set([...document.querySelectorAll('.cave-import-keep:not(:checked)')].map((cb) => cb.value)); }
  function chosen() {
    const out = excluded();
    return (lastPreview ? lastPreview.added.map((x) => x.ref).filter((r) => !out.has(r)) : []).concat(ticked());
  }
  function updateButton() {
    const go = document.getElementById('cave-import-go');
    const n = lastPreview ? lastPreview.added.length - excluded().size + ticked().length : 0;
    go.hidden = !n;
    go.textContent = `Add ${n} cave(s)`;
  }
  async function send(preview) {
    const res = await fetch('/api/caves/import-missing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Only the caves left ticked (and any ticked to add anyway) are added
      body: JSON.stringify(preview
        ? { caves: pending.caves, source: pending.source, preview: true }
        : { caves: pending.caves, source: pending.source, addAnyway: ticked(), only: chosen() }),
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
      if (typeof window.loadCaveHistory === 'function') window.loadCaveHistory();
    } catch (e) {
      document.getElementById('cave-import-result').appendChild(el('p', e.message, 'color:#b3261e;'));
    } finally { go.disabled = false; }
  };
})();
