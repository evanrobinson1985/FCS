/*
 * NSS membership verification, in Account Management (webmasters and the
 * Treasurer). The list shows each account's NSS number and when it was last
 * checked; "Open the NSS Member Directory" opens caves.org in a new tab, where
 * the person signs in with their own NSS login (this site never sees it), and
 * they record what they found here. Server side: lib/nss-verify.js and the
 * /api/nss-verify routes in server.js. Text is set with textContent only.
 */
(function () {
  'use strict';

  const token = () => sessionStorage.getItem('sessionToken');
  const el = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
  const fmt = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); };
  const fmtDay = (ymd) => { if (!ymd) return ''; const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }); };
  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: Object.assign({ Authorization: 'Bearer ' + token() }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  let state = { members: [], directoryUrl: 'https://caves.org/', canEditLink: false, filter: 'needs', q: '', open: false };

  function injectStyles() {
    if (document.getElementById('nssv-style')) return;
    const st = document.createElement('style'); st.id = 'nssv-style';
    st.textContent = `
      #nss-verify-section summary { cursor: pointer; font-weight: 700; font-size: 1.05em; }
      #nss-verify-section .nssv-badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 0.82em; font-weight: 600; white-space: nowrap; }
      #nss-verify-section .nssv-ok { background: #dcfce7; color: #166534; }
      #nss-verify-section .nssv-bad { background: #fee2e2; color: #991b1b; }
      #nss-verify-section .nssv-due { background: #fdf0dc; color: #9a5b00; }
      #nss-verify-section .nssv-sub { font-size: 0.82em; color: #64748b; }
      #nss-verify-section .nssv-tools { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 8px 0; }
      #nss-verify-section .nssv-acts { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
      #nss-verify-section .nssv-acts button { padding: 3px 8px; font-size: 0.85em; }
      #nss-verify-section .nssv-acts input[type=date] { padding: 2px 4px; font-size: 0.85em; }`;
    document.head.appendChild(st);
  }

  function copy(text, btn) {
    const done = () => { const t = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = t; }, 1200); };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => window.prompt('Copy this:', text));
    else window.prompt('Copy this:', text);
  }

  function badge(m) {
    const n = m.nss;
    const wrap = el('div');
    let cls = 'nssv-due', label = 'Needs checking';
    if (!n.needsCheck && n.state === 'active') { cls = 'nssv-ok'; label = 'Active NSS member'; }
    else if (n.state === 'lapsed' && n.checkedNumber === m.nssNumber) { cls = 'nssv-bad'; label = 'Not active'; }
    const b = el('span', null, label); b.className = 'nssv-badge ' + cls; wrap.appendChild(b);
    const sub = [];
    if (n.needsCheck && n.reason && label === 'Needs checking') sub.push(n.reason);
    if (n.checkedAt) sub.push(`checked ${fmt(n.checkedAt)}${n.by ? ' by ' + n.by : ''}`);
    if (n.expires) sub.push(`NSS expires ${fmtDay(n.expires)}`);
    if (n.note) sub.push(n.note);
    if (sub.length) { const s = el('div', null, sub.join(' · ')); s.className = 'nssv-sub'; wrap.appendChild(s); }
    return wrap;
  }

  async function record(m, body, row) {
    row.style.opacity = '0.5';
    try {
      const r = await api('POST', '/api/nss-verify/' + encodeURIComponent(m.username), body);
      m.nss = r.nss;
      draw();
    } catch (err) {
      row.style.opacity = '';
      alert('Could not save: ' + err.message);
    }
  }

  function draw() {
    const root = document.getElementById('nss-verify-section');
    if (!root) return;
    injectStyles();
    const all = state.members;
    const nNeeds = all.filter((m) => m.nss.needsCheck).length;
    const nOk = all.filter((m) => !m.nss.needsCheck && m.nss.state === 'active').length;
    root.textContent = '';
    const det = el('details'); det.open = state.open;
    det.addEventListener('toggle', () => { state.open = det.open; });
    const sum = el('summary', null, 'NSS Membership Verification ');
    const cnt = el('span', null, nNeeds ? `${nNeeds} need checking` : 'all checked'); cnt.className = 'nssv-badge ' + (nNeeds ? 'nssv-due' : 'nssv-ok');
    sum.appendChild(cnt); det.appendChild(sum);

    det.appendChild(el('p', 'margin:8px 0;color:#555;',
      `Check that each member is a current NSS member. Open the NSS Member Directory, sign in there with your own NSS login (this site never sees it), look the member up by name or NSS number, then record what you found. A check needs redoing after ${state.staleDays || 365} days, when the NSS membership's expiry date passes, or if the member's NSS number changes. ${nOk} verified active.`));

    const tools = el('div'); tools.className = 'nssv-tools';
    const open = el('a', null, 'Open the NSS Member Directory ↗'); open.href = state.directoryUrl; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.className = 'btn-success'; open.style.cssText = 'padding:6px 12px;border-radius:4px;text-decoration:none;color:#fff;';
    tools.appendChild(open);
    if (state.canEditLink) {
      const ch = el('button', null, 'Change link'); ch.type = 'button';
      ch.addEventListener('click', async () => {
        const v = window.prompt('The NSS Member Directory\'s address (after signing in to caves.org, copy it from the browser\'s address bar):', state.directoryUrl);
        if (v == null) return;
        try { const r = await api('POST', '/api/nss-verify-settings', { directoryUrl: v }); state.directoryUrl = r.directoryUrl; draw(); } catch (err) { alert(err.message); }
      });
      tools.appendChild(ch);
    }
    const sel = el('select', 'padding:5px;');
    [['needs', `Needs checking (${nNeeds})`], ['active', `Verified active (${nOk})`], ['lapsed', 'Not active'], ['all', `Everyone (${all.length})`]].forEach(([k, t]) => { const o = el('option', null, t); o.value = k; if (k === state.filter) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', () => { state.filter = sel.value; draw(); });
    tools.appendChild(sel);
    const q = el('input', 'padding:5px;flex:1;min-width:140px;'); q.type = 'search'; q.placeholder = 'Search name, username or NSS #'; q.value = state.q;
    q.addEventListener('input', () => { state.q = q.value; const pos = q.selectionStart; draw(); const nq = document.querySelector('#nss-verify-section input[type=search]'); if (nq) { nq.focus(); nq.setSelectionRange(pos, pos); } });
    tools.appendChild(q);
    det.appendChild(tools);

    const needle = state.q.trim().toLowerCase();
    const shown = all.filter((m) => {
      const n = m.nss;
      if (state.filter === 'needs' && !n.needsCheck) return false;
      if (state.filter === 'active' && (n.needsCheck || n.state !== 'active')) return false;
      if (state.filter === 'lapsed' && n.state !== 'lapsed') return false;
      if (needle && ![m.fullName, m.username, m.nssNumber].some((x) => String(x || '').toLowerCase().includes(needle))) return false;
      return true;
    });
    if (!shown.length) { det.appendChild(el('p', 'color:#777;font-style:italic;', state.filter === 'needs' && !needle ? 'Nobody needs checking right now.' : 'No one matches.')); root.appendChild(det); return; }

    const wrapT = el('div'); wrapT.className = 'user-list-container';
    const t = el('table'); t.className = 'user-table';
    const head = el('tr'); ['Name', 'NSS #', 'NSS status', 'Record what the directory shows'].forEach((h) => head.appendChild(el('th', null, h)));
    const thead = el('thead'); thead.appendChild(head); t.appendChild(thead);
    const tb = el('tbody');
    for (const m of shown) {
      const tr = el('tr');
      const nameTd = el('td'); nameTd.appendChild(el('div', 'font-weight:600;', m.fullName || '(no name)'));
      const sub = el('div', null, `${m.username}${m.memberNumber ? ' · member #' + m.memberNumber : ''}${m.status !== 'active' ? ' · ' + m.status : ''}`); sub.className = 'nssv-sub'; nameTd.appendChild(sub);
      tr.appendChild(nameTd);
      const nssTd = el('td');
      if (m.nssNumber) {
        nssTd.appendChild(el('div', 'font-family:monospace;', '#' + m.nssNumber));
        const cp = el('button', 'padding:1px 6px;font-size:0.8em;margin-top:2px;', 'Copy #'); cp.type = 'button'; cp.title = 'Copy the NSS number, to paste into the directory search';
        cp.addEventListener('click', () => copy(m.nssNumber, cp)); nssTd.appendChild(cp);
      } else nssTd.appendChild(el('span', 'color:#991b1b;', 'none given'));
      if (m.fullName) { const cn = el('button', 'padding:1px 6px;font-size:0.8em;margin:2px 0 0 4px;', 'Copy name'); cn.type = 'button'; cn.addEventListener('click', () => copy(m.fullName, cn)); nssTd.appendChild(cn); }
      tr.appendChild(nssTd);
      const st = el('td'); st.appendChild(badge(m)); tr.appendChild(st);
      const act = el('td'); const box = el('div'); box.className = 'nssv-acts';
      if (m.nssNumber) {
        const exp = el('input'); exp.type = 'date'; exp.title = 'NSS membership expiry date, if the directory shows one (optional)'; if (m.nss.expires) exp.value = m.nss.expires;
        const lab = el('label', 'font-size:0.8em;color:#64748b;display:flex;gap:3px;align-items:center;', 'Expires'); lab.appendChild(exp);
        const ok = el('button', null, '✓ Active'); ok.type = 'button'; ok.className = 'btn-success'; ok.title = 'The directory shows this person as a current NSS member';
        ok.addEventListener('click', () => record(m, { state: 'active', expires: exp.value || '' }, tr));
        const no = el('button', null, '✗ Not active'); no.type = 'button'; no.className = 'btn-warning'; no.title = 'Not in the directory, or the membership has lapsed';
        no.addEventListener('click', () => { const note = window.prompt('Optional note (e.g. "not found", "expired 2025"):', ''); if (note === null) return; record(m, { state: 'lapsed', note }, tr); });
        box.appendChild(lab); box.appendChild(ok); box.appendChild(no);
        if (m.nss.checkedAt) { const cl = el('button', null, 'Clear'); cl.type = 'button'; cl.title = 'Forget the last check'; cl.addEventListener('click', () => { if (confirm('Clear the NSS check for ' + (m.fullName || m.username) + '?')) record(m, { state: 'clear' }, tr); }); box.appendChild(cl); }
      } else box.appendChild(el('span', 'font-size:0.85em;color:#64748b;', 'Add their NSS number first (Members list, or ask them to add it to their account).'));
      act.appendChild(box); tr.appendChild(act);
      tb.appendChild(tr);
    }
    t.appendChild(tb); wrapT.appendChild(t); det.appendChild(wrapT);
    root.appendChild(det);
  }

  async function show() {
    const root = document.getElementById('nss-verify-section');
    if (!root) return;
    if (!state.members.length) root.textContent = 'Loading NSS membership checks…';
    try {
      const r = await api('GET', '/api/nss-verify');
      Object.assign(state, { members: r.members || [], directoryUrl: r.directoryUrl, canEditLink: !!r.canEditLink, staleDays: r.staleDays });
      draw();
    } catch (err) {
      root.textContent = 'Could not load the NSS membership checks: ' + err.message;
    }
  }

  window.NssVerify = { show };
})();
