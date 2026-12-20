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
      h.freeBytes != null ? `${(h.freeBytes / 1e12).toFixed(2)} TB free` : null,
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
