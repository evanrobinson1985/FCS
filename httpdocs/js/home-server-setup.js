// Website Management > Home File Server Setup: makes the short code the
// home server's one-line setup command uses (see /api/home-server/setup-code
// and file-server/install-home-server.sh), and shows what's left to do.
(function () {
  function el(tag, text, style) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (style) e.style.cssText = style;
    return e;
  }
  function copyButton(text) {
    const b = el('button', 'Copy'); b.type = 'button'; b.style.marginLeft = '8px';
    b.onclick = async () => { try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select it and copy'; } };
    return b;
  }
  // "Check Home Server": asks it now (the website also does every 10 minutes)
  window.checkHomeServer = async function () {
    const out = document.getElementById('hs-health');
    out.textContent = 'Asking the home server…';
    let d;
    try {
      const res = await fetch('/api/home-server/check', { method: 'POST' });
      d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `The server said ${res.status}.`);
    } catch (e) { out.textContent = e.message; return; }
    out.textContent = '';
    if (!d.configured) { out.textContent = 'The website isn\'t using a home file server yet (FILE_SERVER_URL isn\'t set).'; return; }
    if (!d.reachable) {
      out.appendChild(el('p', `Not answering since ${new Date(d.offlineSince).toLocaleString()}: ${d.lastError || ''}`, 'color:#b3261e;font-weight:600;margin:4px 0;'));
      return;
    }
    const h = d.health || {};
    const facts = [
      'Answering',
      h.freeBytes != null ? (h.totalBytes ? `${size(h.freeBytes)} free of ${size(h.totalBytes)}` : `${size(h.freeBytes)} free`) : null,
      h.bootedAt ? `running since ${new Date(h.bootedAt).toLocaleString()}` : null,
      h.checkedAt ? `last self-check ${new Date(h.checkedAt).toLocaleString()}` : 'no self-check yet (run the setup again to add it)',
    ].filter(Boolean).join(' · ');
    out.appendChild(el('p', facts, 'color:#1f5d27;font-weight:600;margin:4px 0;'));
    showUpdate(h);
    const probs = h.problems || [];
    if (!probs.length) { out.appendChild(el('p', 'No problems found.', 'margin:2px 0;')); return; }
    const ul = el('ul', null, 'margin:4px 0 0 18px;');
    const color = { critical: '#b3261e', warning: '#7a4a00', info: '#555' };
    probs.forEach((p) => ul.appendChild(el('li', p.text, `color:${color[p.severity] || '#555'};`)));
    out.appendChild(ul);
  };

  // Website Management -> Home Server Storage
  const size = (b) => {
    if (b == null || !isFinite(b)) return '?';
    const u = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0; let n = b;
    while (n >= 1000 && i < u.length - 1) { n /= 1000; i += 1; }
    return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(n >= 10 ? 1 : 2)} ${u[i]}`;
  };
  // The drive split up: photos, each kind of map, leftover upload files, and
  // everything else on the drive (Ubuntu, programs, logs), with a bar, a
  // table, the kinds of file and the biggest files
  function storageBreakdown(d) {
    const box = el('div', null, 'margin-top:10px;');
    const u = d.usage;
    const MAP_FOLDERS = { cavemaps: 'Cave maps: scans (PDF, GIF, JPG…)', geotiff: 'Cave maps: GeoTIFFs', shapefiles: 'Cave maps: shapefiles' };
    const parts = [{ label: 'Cave photos', bytes: u.pictures.bytes, files: u.pictures.files, color: '#2563eb' }];
    const mapColors = { cavemaps: '#7c3aed', geotiff: '#0d9488', shapefiles: '#ca8a04' };
    for (const [name, f] of Object.entries(u.maps.folders).sort((a, b) => b[1].bytes - a[1].bytes)) {
      parts.push({ label: MAP_FOLDERS[name] || `Cave maps: ${name}`, bytes: f.bytes, files: f.files, color: mapColors[name] || '#a855f7' });
    }
    const hidden = { files: (u.pictures.hidden || {}).files || 0, bytes: ((u.pictures.hidden || {}).bytes || 0) + ((u.maps.hidden || {}).bytes || 0) };
    hidden.files += (u.maps.hidden || {}).files || 0;
    if (hidden.bytes) parts.push({ label: 'Unfinished uploads and working files', bytes: hidden.bytes, files: hidden.files, color: '#ea580c', note: 'Left by uploads that never finished; safe for the server to clear.' });
    const ours = parts.reduce((n, p) => n + p.bytes, 0);
    if (d.totalBytes) {
      const used = d.totalBytes - d.freeBytes;
      parts.push({ label: d.configured ? 'Ubuntu, programs and other files' : 'The website and other files', bytes: Math.max(0, used - ours), color: '#64748b', note: d.configured ? 'The operating system, the virus scanner\'s database, logs and anything else on the drive outside the photo and map folders.' : '' });
      parts.push({ label: 'Free space', bytes: d.freeBytes, color: '#e2e8f0', free: true });
    }
    const total = d.totalBytes || parts.reduce((n, p) => n + p.bytes, 0) || 1;

    // the split bar, every part at least a sliver so it can be seen
    const bar = el('div', null, 'display:flex;height:22px;max-width:560px;border-radius:11px;overflow:hidden;border:1px solid #cbd5e1;background:#e2e8f0;');
    bar.setAttribute('aria-hidden', 'true');
    for (const p of parts) {
      if (!p.bytes) continue;
      const seg = el('div', null, `height:100%;width:${Math.max(0.6, (p.bytes / total) * 100).toFixed(2)}%;background:${p.color};`);
      seg.title = `${p.label}: ${size(p.bytes)}`;
      bar.appendChild(seg);
    }
    box.appendChild(bar);

    const t = el('table', null, 'border-collapse:collapse;margin-top:8px;font-size:0.92em;width:100%;max-width:640px;');
    const head = el('tr');
    ['', 'What', 'Size', '%'].forEach((h) => head.appendChild(el('th', h, 'text-align:left;padding:4px 8px;border-bottom:2px solid #cbd5e1;')));
    t.appendChild(head);
    for (const p of parts) {
      const tr = el('tr');
      const sw = el('td', null, 'padding:4px 8px;border-bottom:1px solid #eee;');
      sw.style.padding = '4px 2px 4px 0';
      sw.appendChild(el('span', null, `display:inline-block;width:12px;height:12px;border-radius:3px;background:${p.color};border:1px solid #94a3b8;`));
      tr.appendChild(sw);
      const what = el('td', null, 'padding:4px 8px;border-bottom:1px solid #eee;');
      what.appendChild(el('div', p.label, p.free ? 'color:#555;' : ''));
      if (p.note) what.appendChild(el('div', p.note, 'font-size:0.85em;color:#666;'));
      tr.appendChild(what);
      const sz = el('td', null, 'padding:4px 8px;border-bottom:1px solid #eee;white-space:nowrap;');
      sz.appendChild(el('div', size(p.bytes)));
      if (p.files != null) sz.appendChild(el('div', `${p.files.toLocaleString()} file${p.files === 1 ? '' : 's'}`, 'font-size:0.85em;color:#666;'));
      tr.appendChild(sz);
      tr.appendChild(el('td', d.totalBytes ? (p.bytes && p.bytes / d.totalBytes < 0.0001 ? '<0.01%' : `${((p.bytes / d.totalBytes) * 100).toFixed(p.bytes / d.totalBytes < 0.01 ? 2 : 1)}%`) : '', 'padding:4px 4px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap;'));
      t.appendChild(tr);
    }
    const scroll = el('div', null, 'overflow-x:auto;');
    scroll.appendChild(t);
    box.appendChild(scroll);

    // kinds of file, photos and maps together
    const types = {};
    for (const area of [u.pictures, u.maps]) {
      for (const [ext, f] of Object.entries(area.types || {})) {
        const k = ext === 'jpeg' || ext === 'jfif' ? 'jpg' : ext === 'tiff' ? 'tif' : ext;
        const b = types[k] || (types[k] = { files: 0, bytes: 0 });
        b.files += f.files; b.bytes += f.bytes;
      }
    }
    const typeRows = Object.entries(types).sort((a, b) => b[1].bytes - a[1].bytes);
    if (typeRows.length) {
      const det = el('details', null, 'margin-top:8px;');
      det.appendChild(el('summary', `By kind of file (${typeRows.length})`, 'cursor:pointer;font-weight:600;'));
      const tt = el('table', null, 'border-collapse:collapse;font-size:0.9em;margin-top:4px;');
      for (const [ext, f] of typeRows) {
        const tr = el('tr');
        [ext === '(none)' ? 'no extension' : ext.toUpperCase(), size(f.bytes), `${f.files.toLocaleString()} file${f.files === 1 ? '' : 's'}`, `avg ${size(f.bytes / f.files)}`]
          .forEach((x) => tr.appendChild(el('td', x, 'padding:2px 10px 2px 0;border-bottom:1px solid #eee;white-space:nowrap;')));
        tt.appendChild(tr);
      }
      det.appendChild(tt);
      box.appendChild(det);
    }

    // the biggest files
    const big = [...(u.pictures.largest || []).map((f) => ({ ...f, area: 'Photos' })), ...(u.maps.largest || []).map((f) => ({ ...f, area: 'Maps' }))]
      .sort((a, b) => b.bytes - a.bytes).slice(0, 10);
    if (big.length) {
      const det = el('details', null, 'margin-top:6px;');
      det.appendChild(el('summary', 'Biggest files', 'cursor:pointer;font-weight:600;'));
      const ol = el('ol', null, 'margin:4px 0 0 18px;font-size:0.9em;');
      big.forEach((f) => ol.appendChild(el('li', `${size(f.bytes)} · ${f.area}: ${f.name}`, 'word-break:break-all;')));
      det.appendChild(ol);
      box.appendChild(det);
    }
    return box;
  }

  window.loadHomeStorage = async function (withUsage) {
    const out = document.getElementById('hs-storage');
    if (!out) return;
    out.textContent = withUsage ? 'Adding up the photos and maps…' : 'Asking the home server…';
    let d;
    try {
      const res = await fetch('/api/home-server/storage' + (withUsage ? '?usage=1' : ''), { cache: 'no-store' });
      d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `The server said ${res.status}.`);
    } catch (e) { out.textContent = `Couldn't check: ${e.message}`; return; }
    out.textContent = '';
    if (d.configured && !d.reachable) {
      out.appendChild(el('p', `The home server isn't answering right now: ${d.error || ''}`, 'color:#b3261e;font-weight:600;margin:4px 0;'));
      return;
    }
    if (!d.configured) out.appendChild(el('p', 'No home file server is set up yet: photos and maps are on the website\'s own server, shown here.', 'color:#555;margin:0 0 6px;'));
    if (d.totalBytes) {
      const used = d.totalBytes - d.freeBytes;
      const pct = Math.max(0, Math.min(100, (used / d.totalBytes) * 100));
      const color = pct >= 90 ? '#b3261e' : pct >= 80 ? '#d97706' : '#16a34a';
      const bar = el('div', null, 'height:18px;max-width:560px;background:#e2e8f0;border-radius:9px;overflow:hidden;border:1px solid #cbd5e1;');
      bar.className = 'hs-simple-bar';
      bar.setAttribute('role', 'meter'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', pct.toFixed(0));
      bar.setAttribute('aria-label', 'Home server drive used');
      bar.appendChild(el('div', null, `height:100%;width:${pct.toFixed(1)}%;background:${color};`));
      out.appendChild(bar);
      out.appendChild(el('p', `${pct.toFixed(1)}% full: ${size(used)} used of ${size(d.totalBytes)} · ${size(d.freeBytes)} free`, `font-weight:600;margin:6px 0 0;color:${pct >= 80 ? color : 'inherit'};`));
    } else if (d.freeBytes != null) {
      out.appendChild(el('p', `${size(d.freeBytes)} free.`, 'font-weight:600;margin:4px 0;'));
      if (d.configured) out.appendChild(el('p', 'Press "Update Home Server" (in Home File Server Setup below) and it will report the drive\'s total size too, for the full picture.', 'color:#555;margin:2px 0;'));
    } else {
      out.appendChild(el('p', 'The drive size isn\'t available.', 'color:#555;margin:4px 0;'));
    }
    if (d.usage && d.usage.maps && d.usage.maps.folders) {
      const simple = out.querySelector('.hs-simple-bar'); if (simple) simple.remove(); // the split bar replaces it
      out.appendChild(storageBreakdown(d));
    } else if (d.usage) {
      // a home server not yet updated reports only the two totals
      const ul = el('ul', null, 'margin:6px 0 0 18px;');
      const row = (label, u) => ul.appendChild(el('li', `${label}: ${size(u.bytes)} in ${u.files.toLocaleString()} file${u.files === 1 ? '' : 's'}`));
      if (d.usage.pictures) row('Cave photos', d.usage.pictures);
      if (d.usage.maps) row('Cave maps (scans, GeoTIFFs and shapefiles)', d.usage.maps);
      out.appendChild(ul);
      out.appendChild(el('p', 'For the full breakdown (each kind of map, file types, the biggest files, leftovers), press "Update Home Server" in Home File Server Setup below, then "Show what\'s using it" again.', 'color:#555;font-size:0.9em;margin:4px 0;'));
    } else if (d.usageError) {
      out.appendChild(el('p', `Couldn't add up the files: ${d.usageError}`, 'color:#7a4a00;margin:4px 0;'));
    }
    if (d.checkedAt) out.appendChild(el('p', `Checked ${new Date(d.checkedAt).toLocaleString()}.`, 'color:#777;font-size:0.85em;margin:4px 0 0;'));
  };

  // How the last "Update Home Server" went, as the home server reports it
  function showUpdate(h) {
    const box = document.getElementById('hs-update');
    if (!box) return null;
    box.textContent = '';
    const u = h.update;
    if (!h.updater && !u) { box.appendChild(el('p', 'This home server doesn\'t have the updater yet: run the setup by hand once more (a new code above).', 'color:#7a4a00;margin:4px 0;')); return null; }
    if (!u) return null;
    const when = u.at ? ` (${new Date(u.at).toLocaleString()})` : '';
    const text = {
      requested: 'Update asked for; waiting for the home server to start it…',
      running: `Updating: ${u.message || 'working'}…`,
      done: `Last update finished${when}.`,
      failed: `Last update failed${when}: ${u.message || ''}`,
    }[u.state];
    const color = { requested: '#555', running: '#1d4f91', done: '#1f5d27', failed: '#b3261e' }[u.state];
    box.appendChild(el('p', text, `color:${color};font-weight:600;margin:4px 0;`));
    if (u.log && (u.state === 'failed' || u.state === 'running')) {
      const d = el('details'); d.open = u.state === 'failed';
      d.appendChild(el('summary', 'What it printed'));
      d.appendChild(el('pre', u.log, 'max-height:260px;overflow:auto;background:#10202f;color:#e8f4ff;padding:8px;border-radius:6px;font-size:0.85em;white-space:pre-wrap;'));
      box.appendChild(d);
    }
    return u.state;
  }

  // ---- Back Up to USB ----
  // The home server does the work (file-server/backup.js); this asks it to,
  // and shows how it's going until it's done.
  let backupPoll = null;
  let backupBusy = false;
  const when = (t) => (t ? new Date(t).toLocaleString() : '');
  function showBackup(d) {
    const box = document.getElementById('hs-backup');
    const usbBox = document.getElementById('hs-backup-usb');
    const stop = document.getElementById('hs-backup-stop');
    if (!box) return null;
    box.textContent = ''; usbBox.textContent = '';
    if (d.outdated || !d.installed) {
      box.appendChild(el('p', 'The home server doesn\'t have the backup yet: press Update Home Server (below) first, then come back.', 'color:#7a4a00;margin:4px 0;'));
      stop.hidden = true;
      return null;
    }
    const running = ['running', 'preparing', 'stopping'].includes(d.state) || !!d.pending;
    stop.hidden = !(d.state === 'running' && d.job === 'backup');
    if (!d.passwordSet && !running) {
      box.appendChild(el('p', 'No backup password on the server yet. On the server (or Termius) type: sudo fcs-backup password', 'color:#7a4a00;font-weight:600;margin:4px 0;'));
    }
    if (d.pending && !d.state) box.appendChild(el('p', 'Asked; waiting for the home server to start…', 'color:#555;margin:4px 0;'));
    if (d.state) {
      const color = { running: '#1d4f91', preparing: '#1d4f91', stopping: '#1d4f91', done: '#1f5d27', stopped: '#555', failed: '#b3261e' }[d.state];
      const msg = d.pending ? 'Asked; waiting for the home server to start…' : (d.message || '');
      box.appendChild(el('p', msg, `color:${color};font-weight:600;margin:4px 0;`));
      if (!d.pending && d.state === 'running' && d.progress) {
        const pct = Math.max(0, Math.min(100, d.progress.percent || 0));
        const bar = el('div', null, 'height:12px;background:#e6ebf0;border-radius:6px;overflow:hidden;max-width:420px;');
        bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuenow', String(Math.round(pct)));
        bar.appendChild(el('div', null, `height:100%;width:${pct}%;background:#1d4f91;`));
        box.appendChild(bar);
        const p = d.progress;
        box.appendChild(el('p', `${pct.toFixed(0)}%` + (p.totalBytes ? ` · ${size(p.bytesDone)} of ${size(p.totalBytes)}` : '') + (p.totalFiles ? ` · ${p.filesDone || 0} of ${p.totalFiles} files` : '') + (p.current ? ` · ${p.current}` : ''), 'color:#555;font-size:0.9em;margin:4px 0;'));
        box.appendChild(el('p', 'Don\'t unplug the stick yet. You can leave this page; the backup carries on.', 'color:#7a4a00;font-size:0.9em;margin:2px 0;'));
      }
      if (!running && d.safeToUnplug === false) box.appendChild(el('p', 'Don\'t unplug the stick yet.', 'color:#b3261e;font-weight:600;margin:4px 0;'));
    }
    const ok = d.lastSuccess;
    if (ok && ok.at) {
      const days = Math.floor((Date.now() - Date.parse(ok.at)) / 86400000);
      const t = `Last good backup: ${when(ok.at)}${days > 0 ? ` (${days} day${days === 1 ? '' : 's'} ago)` : ''}` +
        (ok.files != null ? ` · ${ok.files} files, ${size(ok.bytes)}` : '') +
        (ok.newFiles != null ? ` · ${ok.newFiles} new or changed` : '') +
        (ok.snapshots != null ? ` · ${ok.snapshots} backup${ok.snapshots === 1 ? '' : 's'} on the stick` : '') +
        (ok.driveSize ? ` · stick: ${size(ok.driveFree)} free of ${size(ok.driveSize)}` : '');
      box.appendChild(el('p', t, `color:${days > 31 ? '#7a4a00' : '#333'};margin:6px 0 0;`));
    } else if (!running) {
      box.appendChild(el('p', 'No backup has been made yet.', 'color:#7a4a00;margin:6px 0 0;'));
    }
    if (d.lastFailure && (!ok || d.lastFailure.at > ok.at) && d.state !== 'failed') {
      box.appendChild(el('p', `Last failed backup (${when(d.lastFailure.at)}): ${d.lastFailure.message}`, 'color:#b3261e;font-size:0.9em;margin:4px 0 0;'));
    }

    // The USB sticks the server sees
    if (Array.isArray(d.usb)) {
      usbBox.appendChild(el('strong', `USB sticks plugged into the server${d.scannedAt ? ` (checked ${when(d.scannedAt)})` : ''}:`));
      if (!d.usb.length) usbBox.appendChild(el('p', 'None. Plug one into the server, wait a few seconds, then press Check for USB sticks.', 'color:#555;margin:4px 0;'));
      const list = el('ul', null, 'margin:4px 0 0 20px;padding:0;');
      for (const u of d.usb) {
        const li = el('li', null, 'margin:4px 0;');
        li.appendChild(el('span', `${u.model || 'USB drive'} · ${size(u.size)} · ${u.device}`));
        if (u.prepared) li.appendChild(el('span', ' · ready for backups', 'color:#1f5d27;font-weight:600;'));
        else if (u.installer) li.appendChild(el('span', ' · an installer stick (Ubuntu), so it is left alone', 'color:#7a4a00;'));
        if (!u.prepared && !u.installer) {
          const b = el('button', 'Prepare (erases it)', 'margin-left:8px;'); b.type = 'button';
          b.disabled = running;
          b.onclick = () => prepareStick(u);
          li.appendChild(b);
        }
        list.appendChild(li);
      }
      usbBox.appendChild(list);
    }
    return running ? 'running' : d.state;
  }

  async function backupStatus() {
    const res = await fetch('/api/home-server/backup');
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `The server said ${res.status}.`);
    return d;
  }
  async function pollBackup(fast) {
    clearTimeout(backupPoll); backupPoll = null;
    let state = null;
    try { state = showBackup(await backupStatus()); } catch (e) {
      const box = document.getElementById('hs-backup');
      if (box) box.textContent = e.message;
    }
    // only while this page is showing it
    if ((state === 'running' || fast) && document.getElementById('hs-backup')) {
      backupPoll = setTimeout(() => pollBackup(fast && fast > 1 ? fast - 1 : 0), state === 'running' ? 3000 : 2000);
    }
  }
  window.loadHomeBackup = () => pollBackup(0);

  async function ask(body) {
    const res = await fetch('/api/home-server/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `The server said ${res.status}.`);
  }
  async function prepareStick(u) {
    if (!confirm(`Erase "${u.model}" (${size(u.size)}, ${u.device}) and set it up for backups?\n\nEverything on it now is deleted. Make sure it's the backup stick, not the Ubuntu installer or another drive.`)) return;
    try { await ask({ action: 'prepare', device: u.device, serial: u.serial || '', size: String(u.size) }); } catch (e) { alert(e.message); return; }
    pollBackup(10);
  }
  window.backupHomeServer = async function (action) {
    if (backupBusy) return;
    if (action === 'stop' && !confirm('Stop the backup? Nothing from this run is kept; earlier backups on the stick stay as they are.')) return;
    backupBusy = true;
    const box = document.getElementById('hs-backup');
    try {
      await ask({ action });
      if (action === 'backup') box.textContent = 'Asked; waiting for the home server to start…';
      if (action === 'scan') box.textContent = 'Looking for USB sticks…';
      // the server picks requests up within a second or two
      pollBackup(10);
    } catch (e) { alert(e.message); } finally { backupBusy = false; }
  };

  let updatePoll = null;
  async function pollUpdate() {
    let d;
    try {
      const res = await fetch('/api/home-server/check', { method: 'POST' });
      d = await res.json().catch(() => ({}));
    } catch { d = null; }
    // while it restarts its own file server it may not answer for a moment
    const state = d && d.reachable ? showUpdate(d.health || {}) : 'running';
    if (state === 'requested' || state === 'running') updatePoll = setTimeout(pollUpdate, 15000);
    else updatePoll = null;
  }

  window.updateHomeServer = async function () {
    const box = document.getElementById('hs-update');
    if (!confirm('Update the home server now? It installs Ubuntu\'s updates and the latest file server, and takes 10-20 minutes.')) return;
    box.textContent = 'Asking the home server…';
    try {
      const res = await fetch('/api/home-server/update', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `The server said ${res.status}.`);
    } catch (e) { box.textContent = e.message; return; }
    box.textContent = 'Update asked for; waiting for the home server to start it…';
    clearTimeout(updatePoll);
    updatePoll = setTimeout(pollUpdate, 5000);
  };

  window.makeHomeServerSetupCode = async function () {
    const out = document.getElementById('hs-result');
    out.textContent = 'Making a code…';
    let data;
    try {
      const res = await fetch('/api/home-server/setup-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tunnelToken: document.getElementById('hs-tunnel-token').value,
          tailscaleKey: document.getElementById('hs-tailscale-key').value,
        }),
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The server said ${res.status}.`);
    } catch (e) { out.textContent = e.message; return; }
    out.textContent = '';
    const until = new Date(data.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    out.appendChild(el('p', `On the home server, log in and type this one line exactly, then press Enter (works until ${until}, up to ${data.downloads} times):`, 'margin:4px 0;'));
    const cmd = el('div', data.command, 'font-family:monospace;font-size:1.5em;letter-spacing:0.04em;padding:12px 14px;background:#10202f;color:#e8f4ff;border-radius:6px;display:inline-block;user-select:all;');
    out.appendChild(cmd);
    out.appendChild(el('p', `The code is ${data.code.split('').join(' ')} (capital letters and digits; there's no letter O or I, and no 0 or 1). It asks for your Ubuntu password, then a few yes/no questions and which drive to store the files on.`, 'font-size:0.92em;color:#555;margin:6px 0 10px;'));

    const steps = el('ol', null, 'margin:0 0 0 20px;');
    if (data.newSecret) {
      const li = el('li');
      li.appendChild(el('strong', 'The website has no shared key yet. '));
      li.appendChild(document.createTextNode('This one is built into the setup. Add this line to the website\'s .env file in Plesk (the same file that has JWT_SECRET in it):'));
      const line = `FILE_SERVER_SECRET=${data.newSecret}`;
      const box = el('div', null, 'margin:6px 0;');
      box.appendChild(el('code', line, 'user-select:all;word-break:break-all;background:#f4f6f8;padding:4px 6px;border-radius:4px;'));
      box.appendChild(copyButton(line));
      li.appendChild(box);
      li.appendChild(el('span', 'It\'s only shown now. If you lose it, just make a new code before restarting the app.', 'font-size:0.9em;color:#7a4a00;'));
      steps.appendChild(li);
    }
    const urlLine = `FILE_SERVER_URL=${data.fileServerUrl}`;
    const li2 = el('li');
    li2.appendChild(document.createTextNode('In Cloudflare, on the tunnel: add a public hostname, subdomain files, service HTTP, URL localhost:8787.'));
    steps.appendChild(li2);
    if (!data.websiteReady) {
      const li3 = el('li');
      li3.appendChild(document.createTextNode('In the website\'s .env, add (or check) this line, then Restart App in Plesk\'s Node.js page:'));
      const box = el('div', null, 'margin:6px 0;');
      box.appendChild(el('code', urlLine, 'user-select:all;background:#f4f6f8;padding:4px 6px;border-radius:4px;'));
      box.appendChild(copyButton(urlLine));
      li3.appendChild(box);
      steps.appendChild(li3);
    }
    steps.appendChild(el('li', 'Check it: Storage Path Diagnostics → Check Storage Paths shows mode remote and reachable true.'));
    steps.appendChild(el('li', 'On the home machine\'s BIOS: set After Power Loss to Power On.'));
    out.appendChild(el('strong', 'Then:'));
    out.appendChild(steps);
    document.getElementById('hs-tunnel-token').value = '';
    document.getElementById('hs-tailscale-key').value = '';
  };
})();
