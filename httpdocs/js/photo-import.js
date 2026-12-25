// Website Management > Import Photos.
//
// Adds a collection of photos to the caves' narratives in one go. The
// photos are named by the survey's file numbers ("0341-R01-P03.jpg" is file
// 0341); the cave report ("Caves Rept", the same plain-text file Import
// Narratives reads) says which cave each file number is, by name and
// county, and the server matches that to the database. Photos whose number
// isn't in the report, or that have no number, can be given a cave by hand.
//
// The zip is read here in the browser, one photo at a time, and each photo
// goes to the data server like any narrative photo (virus-scanned); only
// then does the server add it to the narrative
// (/api/narratives/photo-import/attach). Photos already added from the same
// source are skipped, so an interrupted import can simply be run again.
(function () {
  'use strict';
  const IMAGE = /\.(jpe?g|jfif|png|gif|webp)$/i;
  const NUMBER = /^(\d{4}[A-Z]?)(?=[-_. ]|$)/;
  let state = null; // { photos: Map name -> {get()}, groups, records, source }
  let caveNames = null;

  const $ = (id) => document.getElementById(id);
  const el = (tag, text, css) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (css) e.style.cssText = css; return e; };
  const typeOf = (name) => (/\.png$/i.test(name) ? 'image/png' : /\.gif$/i.test(name) ? 'image/gif' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg');

  // ---- A zip, read from the end: its list of files, and each file only
  // when it's needed (stored or deflated, the two kinds zips use)
  async function readZip(file) {
    const tailLen = Math.min(file.size, 65557);
    const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("That isn't a zip file, or it's damaged.");
    const count = tail.getUint16(eocd + 10, true);
    const cdSize = tail.getUint32(eocd + 12, true);
    const cdOffset = tail.getUint32(eocd + 16, true);
    if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('This zip is too big to read here (over 4 GB). Split it into smaller zips.');
    const cd = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    const utf8 = new TextDecoder('utf-8'), latin = new TextDecoder('latin1');
    const entries = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
      if (cd.getUint32(p, true) !== 0x02014b50) break;
      const flags = cd.getUint16(p + 8, true), method = cd.getUint16(p + 10, true);
      const csize = cd.getUint32(p + 20, true), nameLen = cd.getUint16(p + 28, true);
      const extraLen = cd.getUint16(p + 30, true), commentLen = cd.getUint16(p + 32, true);
      const local = cd.getUint32(p + 42, true);
      const bytes = new Uint8Array(cd.buffer, p + 46, nameLen);
      const name = (flags & 0x800 ? utf8 : latin).decode(bytes);
      entries.push({ name, method, csize, local });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries.map((e) => ({
      name: e.name,
      async get() {
        const h = new DataView(await file.slice(e.local, e.local + 30).arrayBuffer());
        if (h.getUint32(0, true) !== 0x04034b50) throw new Error('damaged in the zip');
        const start = e.local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const raw = file.slice(start, start + e.csize);
        if (e.method === 0) return raw;
        if (e.method !== 8) throw new Error('packed in a way this page can\'t unpack');
        if (typeof DecompressionStream === 'undefined') throw new Error('this browser can\'t unpack zips; use Chrome, Edge or Firefox');
        return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
      },
    }));
  }

  // The photos chosen: from zips and/or loose image files. Folders inside
  // the zip don't matter, only file names; Mac zip clutter is ignored.
  async function collectPhotos(files) {
    const photos = new Map();
    const skipped = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed') {
        for (const e of await readZip(f)) {
          const base = e.name.split('/').pop();
          if (!base || e.name.endsWith('/') || /(^|\/)__MACOSX\//.test(e.name) || base.startsWith('.')) continue;
          if (!IMAGE.test(base)) { skipped.push(base); continue; }
          if (!photos.has(base)) photos.set(base, { get: e.get });
        }
      } else if (IMAGE.test(f.name)) {
        if (!photos.has(f.name)) photos.set(f.name, { get: async () => f });
      } else skipped.push(f.name);
    }
    return { photos, skipped };
  }

  // The same picture saved under two names: kept once per cave. A copy
  // with no file number is dropped when a numbered photo is the same
  // picture; copies under different numbers are kept (one view of two caves).
  async function dropCopies(photos) {
    const seen = new Map(); // hash -> [names]
    const dropped = [];
    const numberOf = (n) => { const m = NUMBER.exec(n); return m ? m[1] : ''; };
    const names = [...photos.keys()].sort((a, b) => (numberOf(b) ? 1 : 0) - (numberOf(a) ? 1 : 0) || a.localeCompare(b, undefined, { numeric: true }));
    for (const name of names) {
      let hash;
      try {
        const buf = await (await photos.get(name).get()).arrayBuffer();
        hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
      } catch (_) { continue; } // read again (and reported) when it's uploaded
      const before = seen.get(hash) || [];
      const num = numberOf(name);
      if (before.some((o) => !num || numberOf(o) === num)) { dropped.push(name); photos.delete(name); continue; }
      before.push(name); seen.set(hash, before);
    }
    return dropped;
  }

  // Photos grouped by file number; those without one each stand alone
  function groupPhotos(photos, records) {
    const byNumber = new Map();
    const groups = [];
    for (const name of [...photos.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
      const m = NUMBER.exec(name);
      if (m) {
        if (!byNumber.has(m[1])) { const g = { key: m[1], number: m[1], files: [] }; byNumber.set(m[1], g); groups.push(g); }
        byNumber.get(m[1]).files.push(name);
      } else groups.push({ key: name, number: '', files: [name] });
    }
    for (const g of groups) {
      const r = g.number && records.get(g.number);
      if (r) Object.assign(g, { name: r.name, county: r.county, aka: r.aka, text: r.text });
    }
    return groups;
  }

  async function loadCaveNames() {
    if (caveNames) return caveNames;
    const res = await fetch('/api/caves/names', { cache: 'no-store' });
    caveNames = res.ok ? await res.json() : [];
    const dl = $('photo-import-caves');
    dl.innerHTML = '';
    for (const c of caveNames) { const o = document.createElement('option'); o.value = `${c.id} — ${c.name}${c.county ? ` (${c.county})` : ''}`; dl.appendChild(o); }
    return caveNames;
  }
  const pickedId = (value) => {
    const id = String(value || '').split(' — ')[0].trim();
    return id && caveNames && caveNames.some((c) => c.id === id) ? id : (id ? null : '');
  };

  // asked about 100 groups at a time, so no one request gets too big
  async function preview(groups, source) {
    const out = new Map();
    for (let i = 0; i < groups.length; i += 100) {
      const res = await fetch('/api/narratives/photo-import/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, groups: groups.slice(i, i + 100).map((g) => ({ key: g.key, files: g.files, name: g.name, county: g.county, aka: g.aka, text: g.text, caveId: g.caveId })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
      for (const r of data.groups) out.set(r.key, r);
    }
    return out;
  }

  // ---- Step 1: check what would go where
  window.previewPhotoImport = async function () {
    const out = $('photo-import-result');
    out.innerHTML = '';
    $('photo-import-go').hidden = true;
    const files = [...$('photo-import-files').files];
    const source = $('photo-import-source').value.trim();
    if (!files.length) { out.appendChild(el('p', 'Choose the zip of photos first.', 'color:#b3261e;')); return; }
    if (!source) { out.appendChild(el('p', 'Say where the photos came from (the "source" box).', 'color:#b3261e;')); return; }
    forgetPhotos();
    out.appendChild(el('p', 'Reading the photos…'));
    try {
      const { photos, skipped } = await collectPhotos(files);
      if (!photos.size) throw new Error('No photos (JPG, PNG, GIF or WebP) were found.');
      const records = new Map();
      for (const report of $('photo-import-report').files) {
        const text = await report.text();
        if (!window.FCSNarrativeImport || !window.FCSNarrativeImport.isRecordFile(text)) throw new Error(`${report.name} doesn't look like the cave report (records starting "File:"). Save it from Word as Plain Text.`);
        for (const r of window.FCSNarrativeImport.parseRecords(text)) if (r.file && !records.has(r.file)) records.set(r.file, r);
      }
      out.lastChild.textContent = `Checking ${photos.size} photos for copies…`;
      const copies = await dropCopies(photos);
      const groups = groupPhotos(photos, records);
      await loadCaveNames();
      const rows = await preview(groups, source);
      state = { photos, groups, rows, source, skipped, copies };
      show();
    } catch (e) {
      out.innerHTML = '';
      out.appendChild(el('p', e.message, 'color:#b3261e;'));
    }
  };

  // ---- Seeing the photos: thumbnails (loaded as they scroll into view) and
  // a full-size viewer, so a photo with no cave can be matched by eye
  const urls = new Map(); // photo name -> object URL
  async function photoUrl(name) {
    if (!urls.has(name)) {
      const blob = await state.photos.get(name).get();
      urls.set(name, URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: typeOf(name) })));
    }
    return urls.get(name);
  }
  function forgetPhotos() { for (const u of urls.values()) URL.revokeObjectURL(u); urls.clear(); }
  let seen = null;
  function thumbs(files) {
    const strip = el('div', undefined, 'display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;');
    const shown = files.slice(0, 8);
    shown.forEach((name, i) => {
      const img = el('img', undefined, 'width:56px;height:56px;object-fit:cover;border:1px solid #ccc;border-radius:3px;background:#f1f5f9;cursor:zoom-in;');
      img.alt = name; img.title = name; img.dataset.photo = name;
      img.addEventListener('click', () => viewer(files, i));
      strip.appendChild(img);
      if (seen) seen.observe(img); else photoUrl(name).then((u) => { img.src = u; }).catch(() => {});
    });
    if (files.length > shown.length) {
      const more = el('button', `+${files.length - shown.length}`, 'width:56px;height:56px;border:1px solid #ccc;border-radius:3px;background:#f8fafc;cursor:pointer;');
      more.type = 'button';
      more.addEventListener('click', () => viewer(files, shown.length));
      strip.appendChild(more);
    }
    return strip;
  }
  function viewer(files, start) {
    let i = start;
    const wrap = el('div', undefined, 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.88);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:10px;');
    const img = el('img', undefined, 'max-width:100%;max-height:calc(100vh - 110px);object-fit:contain;background:#fff;');
    const cap = el('div', '', 'color:#fff;margin:8px 0;font-size:14px;text-align:center;word-break:break-all;');
    const bar = el('div', undefined, 'display:flex;gap:10px;');
    const btn = (t, f) => { const b = el('button', t, 'padding:8px 16px;font-size:16px;border-radius:4px;border:none;cursor:pointer;'); b.type = 'button'; b.addEventListener('click', (e) => { e.stopPropagation(); f(); }); return b; };
    const go = async (d) => { i = (i + d + files.length) % files.length; cap.textContent = `${files[i]} (${i + 1} of ${files.length})`; try { img.src = await photoUrl(files[i]); } catch (_) { img.removeAttribute('src'); cap.textContent += ' - could not be read'; } };
    const close = () => { wrap.remove(); document.removeEventListener('keydown', key); };
    const key = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); };
    if (files.length > 1) bar.append(btn('‹ Previous', () => go(-1)), btn('Next ›', () => go(1)));
    bar.append(btn('Close', close));
    wrap.append(img, cap, bar);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    document.addEventListener('keydown', key);
    document.body.appendChild(wrap);
    go(0);
  }

  function show() {
    const out = $('photo-import-result');
    out.innerHTML = '';
    const { groups, rows, photos, skipped, copies } = state;
    if (seen) seen.disconnect();
    seen = 'IntersectionObserver' in window ? new IntersectionObserver((list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        seen.unobserve(e.target);
        photoUrl(e.target.dataset.photo).then((u) => { e.target.src = u; }).catch(() => { e.target.alt = 'unreadable'; });
      }
    }, { rootMargin: '200px' }) : null;
    // groups whose photos all went in on an earlier run aren't listed
    const matched = [], choose = [], loose = [];
    let doneGroups = 0, donePhotos = 0;
    const left = (g, r) => g.files.length - (r.already ? r.already.length : 0);
    for (const g of groups) {
      const r = rows.get(g.key) || {};
      if (r.done || left(g, r) <= 0) { doneGroups++; donePhotos += g.files.length; continue; }
      if (r.cave) matched.push([g, r]); else if (r.choose) choose.push([g, r]); else loose.push([g, r]);
    }
    const scrollBox = () => el('div', undefined, 'max-height:60vh;overflow:auto;-webkit-overflow-scrolling:touch;border:1px solid #ddd;border-radius:4px;margin:6px 0;');
    const preset = choose.filter(([, r]) => r.pick).length;
    const toAdd = matched.reduce((n, [g, r]) => n + left(g, r), 0);
    if (!matched.length && !choose.length && !loose.length) {
      out.appendChild(el('p', `All ${photos.size} photos are already in their caves' narratives. Nothing is left to add.`, 'font-weight:600;color:#1e7a3c;'));
      return;
    }
    out.appendChild(el('p', `${photos.size} photos found.${doneGroups ? ` ${donePhotos} were added on an earlier run (${doneGroups} group${doneGroups === 1 ? '' : 's'}) and aren't listed.` : ''}${toAdd ? ` ${toAdd} will be added to ${matched.length} cave${matched.length === 1 ? '' : 's'}.` : ''} ${choose.length + loose.length} group${choose.length + loose.length === 1 ? '' : 's'} need${choose.length + loose.length === 1 ? 's' : ''} a check${preset ? ` (${preset} already filled in with the closest match)` : ''}; anything left on "Skip" isn't added.${copies.length ? ` ${copies.length} exact cop${copies.length === 1 ? 'y' : 'ies'} of other photos left out.` : ''}${skipped.length ? ` ${skipped.length} other file${skipped.length === 1 ? '' : 's'} (not photos) left out.` : ''}`, 'font-weight:600;'));

    if (matched.length) {
      const d = el('details'); d.appendChild(el('summary', `Matched (${matched.length})`, 'cursor:pointer;font-weight:600;'));
      const t = el('table', undefined, 'border-collapse:collapse;font-size:13px;margin:6px 0;');
      for (const [g, r] of matched) {
        const tr = el('tr');
        const where = r.into === 'report' ? 'into its narrative from the report' : r.into === 'photos' ? 'into its photo narrative' : 'into a new narrative';
        [g.number || g.key, `${r.cave.id} ${r.cave.name}${r.cave.county ? ` (${r.cave.county})` : ''}`, `${left(g, r)} photo${left(g, r) === 1 ? '' : 's'}${r.already && r.already.length ? ` left (${r.already.length} already in)` : ''}`, where]
          .forEach((x) => tr.appendChild(el('td', x, 'padding:2px 8px;border-bottom:1px solid #ddd;')));
        t.appendChild(tr);
      }
      const box = scrollBox(); box.appendChild(t); d.appendChild(box); out.appendChild(d);
    }

    if (choose.length || loose.length) {
      out.appendChild(el('p', 'Check these. The closest match is filled in where one is clear; change it, search for another cave (type a name or ID), or set it to "Skip these". Tap a photo to see it full size.', 'margin:10px 0 4px;'));
      const t = el('table', undefined, 'border-collapse:collapse;font-size:13px;width:100%;');
      const addRow = (g, r, control) => {
        const tr = el('tr');
        const what = g.number ? `${g.number}${g.name ? ` – ${g.name}${g.county ? ` (${g.county})` : ''}` : ' – not in the report'}` : g.key;
        const name = el('td', undefined, 'padding:4px 6px;border-bottom:1px solid #ddd;overflow-wrap:break-word;word-break:break-word;');
        name.appendChild(el('div', what));
        name.appendChild(el('div', `${left(g, r)} photo${left(g, r) === 1 ? '' : 's'}${r.already && r.already.length ? ' left' : ''}`, 'font-size:12px;color:#555;'));
        const done = new Set(r.already || []);
        name.appendChild(thumbs(g.files.filter((f) => !done.has(f))));
        tr.appendChild(name);

        const td = el('td', undefined, 'padding:3px 6px;border-bottom:1px solid #ddd;width:45%;min-width:150px;');
        td.appendChild(control);
        if (r.reason) td.appendChild(el('div', r.reason, 'font-size:11px;color:#8a5a00;'));
        tr.appendChild(td);
        t.appendChild(tr);
      };
      const search = (ph) => { const inp = el('input', undefined, 'width:100%;box-sizing:border-box;padding:4px;'); inp.type = 'search'; inp.placeholder = ph; inp.setAttribute('list', 'photo-import-caves'); inp.className = 'pick-inp'; return inp; };
      for (const [g, r] of choose) {
        const box = el('div'); box.className = 'photo-import-pick'; box.dataset.key = g.key;
        const sel = el('select', undefined, 'width:100%;'); sel.className = 'pick-sel';
        sel.appendChild(new Option('Skip these', ''));
        r.choose.forEach((c) => sel.appendChild(new Option(`${c.id} — ${c.name}${c.county ? ` (${c.county})` : ''}`, c.id)));
        if (r.pick) sel.value = r.pick;
        const inp = search('…or search for another cave');
        inp.style.marginTop = '3px';
        box.append(sel, el('br'), inp);
        addRow(g, r, box);
      }
      for (const [g, r] of loose) {
        const box = el('div'); box.className = 'photo-import-pick'; box.dataset.key = g.key;
        box.appendChild(search('Skip (or type a cave)'));
        addRow(g, r, box);
      }
      const sbox = scrollBox(); sbox.appendChild(t); out.appendChild(sbox);
    }
    $('photo-import-go').hidden = false;
  }

  // ---- Step 2: upload each photo, then add it to its narrative
  window.runPhotoImport = async function () {
    if (!state) return;
    const out = $('photo-import-result');
    const go = $('photo-import-go');
    // the caves picked by hand
    const bad = [];
    for (const c of document.querySelectorAll('.photo-import-pick')) {
      const g = state.groups.find((x) => x.key === c.dataset.key);
      if (!g) continue;
      const inp = c.querySelector('.pick-inp'), sel = c.querySelector('.pick-sel');
      let id = inp && inp.value.trim() ? pickedId(inp.value) : (sel ? sel.value : '');
      if (id === null) { bad.push(inp.value); id = ''; }
      g.caveId = id || undefined;
    }
    if (bad.length) { alert(`Pick the cave from the list for: ${bad.slice(0, 5).join(', ')}`); return; }
    go.disabled = true;
    let wake = null;
    try { wake = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (_) { wake = null; }
    const log = el('div', undefined, 'margin-top:10px;');
    out.appendChild(log);
    try {
      // what goes where, now with the picks (and what's already in)
      const picked = state.groups.filter((g) => g.caveId);
      const rows = picked.length ? new Map([...state.rows, ...(await preview(picked, state.source))]) : state.rows;
      const jobs = [];
      for (const g of state.groups) {
        const r = rows.get(g.key);
        if (!r || !r.cave) continue;
        const done = new Set(r.already || []);
        const files = g.files.filter((f) => !done.has(f));
        if (files.length) jobs.push({ g, cave: r.cave, files });
      }
      const total = jobs.reduce((n, j) => n + j.files.length, 0);
      if (!total) { log.appendChild(el('p', 'Nothing new to add: every matched photo is already in its narrative.', 'color:#1e7a3c;font-weight:600;')); return; }
      const bar = el('progress'); bar.max = total; bar.value = 0; bar.style.width = '100%';
      const line = el('p', `Adding ${total} photos… keep this page open.`);
      log.append(line, bar);
      const failed = [];
      let sent = 0, added = 0;
      for (const job of jobs) {
        let batch = [];
        const flush = async () => {
          if (!batch.length) return;
          const res = await fetch('/api/narratives/photo-import/attach', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caveId: job.cave.id, source: state.source, text: job.g.text || '', photos: batch }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
          added += data.added || 0;
          batch = [];
        };
        for (const name of job.files) {
          line.textContent = `Adding photo ${sent + 1} of ${total}: ${name} → ${job.cave.id} ${job.cave.name}`;
          try {
            const blob = await state.photos.get(name).get();
            const file = new File([blob], name, { type: typeOf(name) });
            let result = window.FCSUpload ? await window.FCSUpload.send(file, { kind: 'photo' }) : null;
            if (!result) {
              const fd = new FormData(); fd.append('image', file);
              const res = await fetch('/upload-narrative-image', { method: 'POST', body: fd });
              result = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(result.error || `The server said ${res.status}`);
            }
            if (!result.imageUrl) throw new Error('no address came back for it');
            batch.push({ url: result.imageUrl, name });
            if (batch.length >= 25) await flush();
          } catch (e) {
            failed.push(`${name}: ${e.message}`);
          }
          sent++; bar.value = sent;
        }
        try { await flush(); } catch (e) { failed.push(`${job.cave.id}: couldn't add its photos to the narrative (${e.message})`); }
      }
      const caves = new Set(jobs.map((j) => j.cave.id)).size;
      line.textContent = `Done: ${added} photo${added === 1 ? '' : 's'} added to the narratives of ${caves} cave${caves === 1 ? '' : 's'}.`;
      line.style.cssText = 'color:#1e7a3c;font-weight:600;';
      if (failed.length) {
        log.appendChild(el('p', `${failed.length} photo${failed.length === 1 ? '' : 's'} didn't go in. Run the import again to retry them (the ones already in are skipped):`, 'color:#b3261e;'));
        const ul = el('ul', undefined, 'font-size:12px;max-height:200px;overflow:auto;');
        failed.slice(0, 200).forEach((f) => ul.appendChild(el('li', f)));
        log.appendChild(ul);
      }
      if (typeof loadCavesWithNarratives === 'function') { try { loadCavesWithNarratives(); } catch (_) { /* refreshes on next visit */ } }
    } catch (e) {
      log.appendChild(el('p', e.message, 'color:#b3261e;'));
    } finally {
      go.disabled = false;
      if (wake) wake.release().catch(() => {});
    }
  };

  window.FCSPhotoImport = { readZip, groupPhotos };
})();
