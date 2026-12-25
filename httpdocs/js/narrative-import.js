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

  // The survey's cave report ("Caves Rept"): one record per cave, each
  // starting "File:<tab>0001", with Name, County, Alt. Names, Brief,
  // Notes and References. Its file numbers aren't the site's cave ids, so
  // these are matched by name and county instead. Only the written parts
  // (Brief, Notes, References) become the narrative: the location fields
  // (coordinates, range-township-section, point location) are left out.
  const RECORD = /^File:[ \t]*(\S*)/;
  function parseRecords(text) {
    const entries = [];
    let cur = null, section = null;
    const field = (line, label) => {
      const m = new RegExp(`^${label}[ \\t]*:?[ \\t]*(.*)$`).exec(line);
      return m ? m[1].trim() : null;
    };
    const finish = () => {
      if (!cur) return;
      const parts = [];
      if (cur.brief && !/^no description\.?$/i.test(cur.brief)) parts.push(`Brief: ${cur.brief}`);
      if (cur.notes.length) parts.push(...cur.notes);
      if (cur.refs.length) parts.push('References:', ...cur.refs);
      if (cur.name) entries.push({ ref: `File ${cur.file || '?'}: ${cur.name}`, file: cur.file || '', name: cur.name, county: cur.county, aka: cur.aka, survey: cur.survey, text: parts.join('\n') });
      cur = null;
    };
    for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
      const line = raw.replace(/\s+$/, '');
      const rec = RECORD.exec(line);
      if (rec) { finish(); cur = { file: rec[1], name: '', county: '', aka: [], brief: '', notes: [], refs: [], survey: {} }; section = null; continue; }
      if (!cur) continue;
      if (section === null) {
        let v;
        if ((v = field(line, 'Name')) !== null && !cur.name) cur.name = v;
        else if ((v = field(line, 'County')) !== null && !cur.county) cur.county = v;
        else if ((v = field(line, 'Brief')) !== null && !cur.brief) cur.brief = v;
        else if ((v = field(line, 'Alt\\. Names')) !== null) cur.aka = v.split(/[;,]/).map((x) => x.replace(/["\[\]]/g, '').trim()).filter((x) => x.length > 2);
        else if (/^Notes:\s*$/.test(line)) section = 'notes';
        else {
          // survey fields, filled into the cave's record where it has none
          for (const [label, key] of [['Field Indic', 'fieldIndic'], ['Host Rock', 'hostRock'], ['Owner', 'owner'], ['Length', 'length'], ['Relief', 'relief'], ['Elevation', 'elevation']]) {
            if ((v = field(line, label)) !== null && cur.survey[key] === undefined) { if (v) cur.survey[key] = v.slice(0, 200); break; }
          }
        }
        continue;
      }
      if (/^References:\s*$/.test(line)) { section = 'refs'; continue; }
      if (!line.trim()) continue;
      (section === 'notes' ? cur.notes : cur.refs).push(line.trim());
    }
    finish();
    return entries;
  }
  const isRecordFile = (text) => (text.match(/^File:[ \t]*\S+/gm) || []).length >= 3;

  function parse(text) {
    if (isRecordFile(text)) return parseRecords(text);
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
    const filled = r.filled || [];
    const fillNote = filled.length ? ` ${r.preview ? 'Survey fields will be filled in for' : 'Survey fields filled in for'} ${filled.length} cave(s), only where they were empty.` : '';
    out.appendChild(el('p', head + fillNote, 'font-weight:600;margin:6px 0;'));
    const name = (x) => `${x.ref} → ${x.id}${x.name ? ' (' + x.name + ')' : ''}`;
    if (r.matched.length) out.appendChild(list(r.preview ? 'Will be added' : 'Added', r.matched, name, false));
    if (filled.length) out.appendChild(list(r.preview ? 'Survey fields to fill in (only empty ones)' : 'Survey fields filled in', filled,
      (x) => `${x.ref} → ${x.id}: ${Object.entries(x.fields).map(([k, v]) => `${k} ${v}`).join(', ')}`, false));
    if (r.already.length) out.appendChild(list('Already on the site (the cave has this narrative), skipped', r.already, name, false));
    if (r.choose.length) {
      const title = r.preview ? 'Pick which cave' : 'Not imported: no cave picked';
      const d = list(title, r.choose, () => '', true);
      const ul = d.querySelector('ul');
      ul.textContent = '';
      // Every pick starts on "Skip this one"; "Apply all matches" sets each
      // entry that has a single matching cave to it in one go
      if (r.preview) {
        const single = r.choose.filter((x) => x.candidates.length === 1).length;
        const bar = el('div', null, 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0;');
        const applyAll = el('button', `Apply all matches (${single})`);
        applyAll.type = 'button';
        applyAll.className = 'btn-success';
        applyAll.title = 'Set every entry that has one matching cave to that cave. These are caves of the same name in another county: a common name (Alligator Hole, Bat Cave) can be a different cave, so look down the list before importing.';
        const skipAll = el('button', 'Skip all');
        skipAll.type = 'button';
        const note = el('span', '', 'font-size:0.9em;color:#555;');
        applyAll.onclick = () => {
          d.querySelectorAll('.narrative-import-choice').forEach((sel) => { if (sel.dataset.single === '1') sel.value = sel.dataset.match; });
          const many = r.choose.length - single;
          note.textContent = many ? `${many} with more than one matching cave are still on Skip: pick those yourself.` : '';
          updateGo();
        };
        skipAll.onclick = () => { d.querySelectorAll('.narrative-import-choice').forEach((sel) => { sel.value = ''; }); note.textContent = ''; updateGo(); };
        bar.append(applyAll, skipAll, note);
        d.insertBefore(bar, ul);
      }
      r.choose.forEach((x) => {
        const li = el('li', `${x.ref}${x.reason ? ` (${x.reason})` : ''}: ${x.preview}… → `);
        const sel = document.createElement('select');
        sel.className = 'narrative-import-choice';
        sel.dataset.ref = x.ref;
        sel.appendChild(new Option('Skip this one', ''));
        x.candidates.forEach((c) => sel.appendChild(new Option(`${c.id}${c.name ? ' (' + c.name + ')' : ''}${c.county ? ', ' + c.county : ''}`, c.id)));
        sel.value = '';
        if (x.candidates.length === 1) { sel.dataset.single = '1'; sel.dataset.match = x.candidates[0].id; }
        sel.addEventListener('change', updateGo);
        li.appendChild(sel);
        ul.appendChild(li);
      });
      out.appendChild(d);
    }
    if (r.unmatched.length) out.appendChild(list('No matching cave on the site, skipped', r.unmatched, (x) => `${x.ref}${x.county ? ` (${x.county} County)` : ''}: ${x.preview}…`, true));
    if (r.empty.length) out.appendChild(list('Empty entries, skipped', r.empty, (x) => x, false));
    lastResult = r;
    updateGo();
  }

  // The Import button counts the narratives that will really be added: the
  // matched ones plus each pick that isn't on Skip
  let lastResult = null;
  function updateGo() {
    const r = lastResult;
    const go = document.getElementById('narrative-import-go');
    if (!r || !go) return;
    const filled = r.filled || [];
    const picked = [...document.querySelectorAll('.narrative-import-choice')].filter((sel) => sel.value).length;
    const n = r.matched.length + picked;
    go.hidden = !(r.preview && (n || filled.length));
    go.textContent = n ? `Import ${n} narrative(s)${filled.length ? ' and fill survey fields' : ''}` : 'Fill survey fields';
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
    if (!entries.length) { out.textContent = 'No entries found. Each cave\'s entry should start with its number, like "FJK 224 - ...", or be a cave report record starting "File:".'; return; }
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

  window.FCSNarrativeImport = { parse, parseRecords, isRecordFile };
})();
