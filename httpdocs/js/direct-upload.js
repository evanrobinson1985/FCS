// Uploads straight to the survey's data server.
//
// FCSUpload.send(file, { kind: 'photo' | 'map', caveId, bulk, onProgress })
// (bulk: a webmaster's map upload left unpaired, to pair later)
//   asks the website for permission (a ticket for this one file), then sends
//   the file to the data server in pieces of 32 MB, so it never passes
//   through the website's hosting and a dropped connection only costs one
//   piece. When the last piece is in, the data server checks and
//   virus-scans the file; this waits for that, then tells the website.
//   onProgress(fraction, phase) - phase is 'uploading', 'scanning' or 'saving'.
//   Resolves to the website's answer, or null when there's no data server
//   (the caller then uses its usual upload instead).
//
// FCSUpload.progress(container, fileName) puts a progress bar in container
// and returns { update(fraction, phase), done(text), fail(text) }.
(function () {
  'use strict';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function postJson(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let data = {};
    try { data = await res.json(); } catch (_) { data = {}; }
    return { ok: res.ok, status: res.status, data };
  }

  // One piece, with upload progress (fetch can't report that)
  function putPiece(url, ticket, offset, blob, onSent) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', `${url}?offset=${offset}`);
      xhr.setRequestHeader('X-FCS-Upload', ticket);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => onSent(e.loaded);
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText || '{}'); } catch (_) { body = {}; }
        resolve({ status: xhr.status, body });
      };
      xhr.onerror = () => resolve(null);
      xhr.ontimeout = () => resolve(null);
      xhr.send(blob);
    });
  }

  async function ask(url, ticket) {
    try {
      const res = await fetch(url, { headers: { 'X-FCS-Upload': ticket }, cache: 'no-store' });
      let body = {};
      try { body = await res.json(); } catch (_) { body = {}; }
      return { status: res.status, body };
    } catch (_) {
      return null;
    }
  }

  // Videos are never uploaded (the website and the data server refuse
  // them too): members put them on YouTube and link them in the narrative
  const VIDEO_MESSAGE = "Video files can't be uploaded to the website. Upload the video to YouTube instead, then paste its link into the cave's narrative.";
  const VIDEO_EXT = /\.(mp4|m4v|mov|qt|avi|wmv|asf|flv|f4v|mkv|webm|mpg|mpeg|mpe|m2v|m2ts|mts|ts|vob|3gp|3g2|ogv|rm|rmvb|divx|dv|mxf|insv|lrv)$/i;
  function isVideo(file) {
    return !!file && (VIDEO_EXT.test(String(file.name || '').trim()) || /^video\//i.test(String(file.type || '')));
  }

  async function send(file, { kind, caveId, bulk, onProgress } = {}) {
    if (isVideo(file)) throw new Error(VIDEO_MESSAGE);
    const progress = typeof onProgress === 'function' ? onProgress : () => {};
    const start = await postJson('/api/uploads/start', { kind, name: file.name, size: file.size, type: file.type, caveId: caveId || '', bulk: !!bulk });
    if (!start.ok) throw new Error(start.data.error || 'Upload failed');
    window.FCSUpload.lastWasDirect = !!start.data.direct;
    if (!start.data.direct) return null;
    const { uploadUrl, chunkBytes } = start.data;
    let ticket = start.data.ticket;
    // Tickets last 30 minutes; a fresh one comes from the website (which
    // checks the login) every 20 minutes, or straight away if one runs out
    let ticketAt = Date.now();
    const renew = async () => {
      const r = await postJson('/api/uploads/renew', { ticket });
      if (!r.ok) throw new Error(r.status === 401 ? 'You were logged out, so the upload stopped. Log in and upload the file again.' : (r.data.error || 'Upload failed'));
      ticket = r.data.ticket;
      ticketAt = Date.now();
    };
    const freshTicket = async () => { if (Date.now() - ticketAt > 20 * 60 * 1000) await renew(); };
    const total = file.size;
    let offset = 0;
    let failures = 0;
    progress(0, 'uploading');

    const fail = (body) => { throw new Error((body && body.error) || 'Upload failed'); };
    const retryAfterTrouble = async () => {
      failures += 1;
      if (failures > 8) throw new Error('The connection to the data server keeps dropping. Please try again later.');
      await sleep(Math.min(30000, 1500 * 2 ** (failures - 1)));
      const s = await ask(uploadUrl, ticket);
      if (s && s.status >= 400 && s.status !== 429 && s.status < 500 || (s && s.status === 503)) fail(s.body);
      return s && s.status === 200 ? s.body : null;
    };

    // Sending the pieces
    let state = null;
    let renewedFor403 = false;
    while (!state || (!state.done && !state.scanning)) {
      await freshTicket();
      const end = Math.min(total, offset + chunkBytes);
      const r = await putPiece(uploadUrl, ticket, offset, file.slice(offset, end), (sent) => {
        progress(Math.min(1, (offset + sent) / total), offset + sent >= total ? 'scanning' : 'uploading');
      });
      if (r && [200, 201, 202].includes(r.status)) {
        failures = 0;
        renewedFor403 = false;
        state = r.body;
        offset = r.body.received;
        progress(offset / total, r.body.scanning ? 'scanning' : 'uploading');
        continue;
      }
      if (r && r.status === 409 && typeof r.body.received === 'number' && !/already exists/.test(r.body.error || '')) {
        // out of step with the server (a retried piece had arrived after all)
        offset = r.body.received;
        state = r.body.scanning ? r.body : null;
        if (!state) await sleep(500);
        continue;
      }
      if (r && r.status === 403 && !renewedFor403) { renewedFor403 = true; await renew(); continue; }
      if (r && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) fail(r.body);
      if (r && (r.status === 503 || r.status === 507)) fail(r.body);
      renewedFor403 = false;
      // a dropped connection or a passing server error: find out where it got to
      const s = await retryAfterTrouble();
      if (s) { offset = s.received; state = s.done || s.scanning ? s : null; }
    }

    // Waiting for the data server to check and virus-scan it
    progress(1, 'scanning');
    while (!state.done) {
      await sleep(2000);
      await freshTicket();
      const s = await ask(uploadUrl, ticket);
      if (!s || s.status >= 500 && s.status !== 503 && s.status !== 507) { await retryAfterTrouble(); continue; }
      if (s.status !== 200) fail(s.body);
      state = s.body;
      // A zip of maps being unpacked: each file in it is checked in turn
      const u = state.unpacking;
      if (u && u.total) progress(u.done / u.total, `Unpacking the zip: ${u.done} of ${u.total} files checked and virus-scanned…`);
    }

    progress(1, 'saving');
    for (let i = 0; ; i++) {
      const fin = await postJson('/api/uploads/finish', { ticket });
      if (fin.ok) return fin.data;
      if (i >= 4 || (fin.status >= 400 && fin.status < 500 && fin.status !== 409)) throw new Error(fin.data.error || 'Upload failed');
      await sleep(1500 * (i + 1));
    }
  }

  const PHASES = { uploading: 'Uploading', scanning: 'Scanning for viruses…', saving: 'Saving…' };

  function progress(container, fileName) {
    const box = document.createElement('div');
    box.className = 'fcs-upload-progress';
    const name = document.createElement('div');
    name.className = 'fcs-upload-name';
    name.textContent = fileName;
    const bar = document.createElement('div');
    bar.className = 'fcs-upload-bar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    const fill = document.createElement('div');
    fill.className = 'fcs-upload-fill';
    bar.appendChild(fill);
    const text = document.createElement('div');
    text.className = 'fcs-upload-text';
    box.append(name, bar, text);
    if (container) container.appendChild(box);
    return {
      element: box,
      update(fraction, phase) {
        const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
        fill.style.width = pct + '%';
        bar.setAttribute('aria-valuenow', String(pct));
        box.classList.toggle('scanning', phase !== 'uploading');
        text.textContent = phase === 'uploading' ? `Uploading… ${pct}%` : PHASES[phase] || phase || '';
      },
      done(message) {
        fill.style.width = '100%';
        box.classList.remove('scanning');
        box.classList.add('ok');
        text.textContent = message || 'Uploaded and virus-scanned ✓';
      },
      fail(message) {
        box.classList.remove('scanning');
        box.classList.add('failed');
        text.textContent = message || 'Upload failed';
      },
    };
  }

  window.FCSUpload = { send, progress, isVideo, VIDEO_MESSAGE };
})();
