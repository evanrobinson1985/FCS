// Website Management > Import Narratives.
//
// Reads a narrative file saved as plain text (Word: File > Save As > Plain
// Text), where each cave's entry starts with its number, e.g.
//   FJK 224 - The name of this cave was mentioned in ...
// Lines that don't start with a cave number continue the entry above them.
// The page shows which entries match a cave before anything is saved; the
// server (/api/narratives/import) does the matching and skips any entry
// already imported from the same source.
(function () {
  const START = /^\s*([A-Za-z]{2,4})[ \t]*-?[ \t]*(\d{1,6})[ \t]*[-–—:][ \t]*/;
  let pending = null; // { entries, source } of the last preview

  function parse(text) {
    const entries = [];
    let cur = null;
    for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) continue;
      const m = START.exec(line);
      if (m) {
        cur = { ref: `${m[1].toUpperCase()} ${m[2]}`, text: line.slice(m[0].length).trim() };
        entries.push(cur);
      } else if (cur) {
        cur.text += (cur.text ? '\n' : '') + line.trim();
      }
    }
    return entries;
  }

  async function readText(file) {
    const buf = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { return new TextDecoder('windows-1252').decode(buf); }
  }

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
    const ul = el('ul', null, 'max-height:220px;overflow:auto;margin:6px 0;font-size:0.9em;');
    items.forEach((it) => ul.appendChild(el('li', fmt(it))));
    d.appendChild(ul);
    return d;
  }

  function show(r) {
    const out = document.getElementById('narrative-import-result');
    out.textContent = '';
    const head = r.preview
      ? `Preview: ${r.matched.length + r.choose.length} narrative(s) can be added${r.choose.length ? ` (${r.choose.length} need you to pick the cave below)` : ''}. Nothing has been saved yet.`
      : `Done: ${r.matched.length} narrative(s) added.`;
    out.appendChild(el('p', head, 'font-weight:600;margin:6px 0;'));
    const name = (x) => `${x.ref} → ${x.id}${x.name ? ' (' + x.name + ')' : ''}`;
    if (r.matched.length) out.appendChild(list(r.preview ? 'Will be added' : 'Added', r.matched, name, false));
    if (r.already.length) out.appendChild(list('Already imported, skipped', r.already, name, false));
    if (r.choose.length) {
      const title = r.preview ? 'Pick which cave (this number has more than one record)' : 'Not imported: no cave picked';
      const d = list(title, r.choose, () => '', true);
      const ul = d.querySelector('ul');
      ul.textContent = '';
      r.choose.forEach((x) => {
        const li = el('li', `${x.ref}: ${x.preview}… → `);
        const sel = document.createElement('select');
        sel.className = 'narrative-import-choice';
        sel.dataset.ref = x.ref;
        x.candidates.forEach((c) => sel.appendChild(new Option(`${c.id}${c.name ? ' (' + c.name + ')' : ''}`, c.id)));
        sel.appendChild(new Option('Skip this one', ''));
        li.appendChild(sel);
        ul.appendChild(li);
      });
      out.appendChild(d);
    }
    if (r.unmatched.length) out.appendChild(list('No cave on the site with this number, skipped', r.unmatched, (x) => `${x.ref}: ${x.preview}…`, true));
    if (r.empty.length) out.appendChild(list('Empty entries, skipped', r.empty, (x) => x, false));
    const go = document.getElementById('narrative-import-go');
    const n = r.matched.length + r.choose.length;
    go.hidden = !(r.preview && n);
    go.textContent = `Import ${n} narrative(s)`;
  }

  async function send(preview) {
    const res = await fetch('/api/narratives/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: pending.entries, source: pending.source, preview }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `The server said ${res.status}.`);
    return body;
  }

  window.previewNarrativeImport = async function () {
    const file = document.getElementById('narrative-import-file').files[0];
    const source = document.getElementById('narrative-import-source').value.trim();
    const out = document.getElementById('narrative-import-result');
    document.getElementById('narrative-import-go').hidden = true;
    if (!file) { out.textContent = 'Pick the narrative file first (saved as plain text, .txt).'; return; }
    if (!source) { out.textContent = 'Enter where these narratives came from; it is shown under each one.'; return; }
    if (!/\.txt$/i.test(file.name)) {
      out.textContent = 'Please save the file as plain text first: in Word, File > Save As > "Plain Text (*.txt)", then pick that .txt file.';
      return;
    }
    const entries = parse(await readText(file));
    if (!entries.length) { out.textContent = 'No entries found. Each cave\'s entry should start with its number, like "FJK 224 - ...".'; return; }
    pending = { entries, source };
    out.textContent = `Found ${entries.length} entries. Checking them against the caves on the site…`;
    try { show(await send(true)); } catch (e) { out.textContent = e.message; }
  };

  window.runNarrativeImport = async function () {
    if (!pending) return;
    const go = document.getElementById('narrative-import-go');
    // The webmaster's pick for each number shared by more than one record
    const picks = new Map([...document.querySelectorAll('.narrative-import-choice')].map((sel) => [sel.dataset.ref, sel.value]));
    pending.entries.forEach((e) => {
      if (!picks.has(e.ref)) return;
      if (picks.get(e.ref)) { e.id = picks.get(e.ref); delete e.skip; } else e.skip = true;
    });
    pending.entries = pending.entries.filter((e) => !e.skip);
    go.disabled = true;
    try {
      show(await send(false));
      if (typeof loadCavesWithNarratives === 'function') { try { loadCavesWithNarratives(); } catch { /* list refreshes on next visit */ } }
    } catch (e) {
      document.getElementById('narrative-import-result').appendChild(el('p', e.message, 'color:#b3261e;'));
    } finally { go.disabled = false; }
  };

  window.FCSNarrativeImport = { parse };
})();
