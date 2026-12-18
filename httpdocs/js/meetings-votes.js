/*
 * Member votes and meeting announcements, in the browser.
 *
 * - The Votes tab shows only while a vote is open or its results are
 *   still being shown (webmasters always see it, to set votes up).
 * - The Meetings tab shows only while a meeting is coming up or under way.
 * - Webmasters get forms to create votes and meetings, and controls to
 *   close, cancel or delete them.
 *
 * Server side: lib/votes.js and the /api/votes, /api/meetings and
 * /api/civic/summary routes in server.js. Text goes in with textContent,
 * never as raw HTML.
 */
(function () {
  'use strict';

  const token = () => sessionStorage.getItem('sessionToken');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  // <input type="datetime-local"> wants local time without a zone
  const localInput = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16); };
  const fromLocal = (v) => (v ? new Date(v).toISOString() : '');

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: Object.assign({ Authorization: 'Bearer ' + token() }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try { data = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function injectStyles() {
    if (document.getElementById('civic-style')) return;
    const st = document.createElement('style');
    st.id = 'civic-style';
    st.textContent = `
      .civic-intro { color: #555; margin-top: 0; }
      .civic-card { border: 1px solid #d6dde6; border-radius: 10px; padding: 14px 16px; margin: 12px 0; background: #fff; }
      .civic-card h4 { margin: 0 0 4px; font-size: 1.1em; }
      .civic-meta { color: #555; font-size: .9em; margin: 2px 0 8px; }
      .civic-desc { white-space: pre-wrap; margin: 6px 0 10px; }
      .civic-badge { display: inline-block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; padding: 2px 8px; border-radius: 999px; margin-left: 8px; vertical-align: middle; }
      .civic-badge.open, .civic-badge.now { background: #dcfce7; color: #166534; }
      .civic-badge.scheduled, .civic-badge.upcoming { background: #e0ecff; color: #1e3a8a; }
      .civic-badge.closed, .civic-badge.ended { background: #eef1f4; color: #475569; }
      .civic-badge.cancelled { background: #fee2e2; color: #991b1b; }
      .civic-choice { display: flex; align-items: center; gap: 8px; padding: 6px 4px; cursor: pointer; }
      .civic-done { background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; border-radius: 8px; padding: 8px 10px; }
      .civic-note { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; border-radius: 8px; padding: 8px 10px; }
      .civic-bar { margin: 6px 0; }
      .civic-bar .lbl { display: flex; justify-content: space-between; gap: 10px; font-size: .95em; }
      .civic-bar .track { height: 10px; border-radius: 5px; background: #eef1f4; overflow: hidden; margin-top: 3px; }
      .civic-bar .fill { height: 100%; background: #2563eb; }
      .civic-bar.lead .fill { background: #16a34a; }
      .civic-bar.lead .lbl span:first-child { font-weight: 700; }
      .civic-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
      .civic-actions button, .civic-actions a.btn { padding: 6px 12px; border-radius: 6px; border: 1px solid #c3ccd6; background: #f8fafc; cursor: pointer; font-size: .9em; text-decoration: none; color: inherit; }
      .civic-actions .primary, .civic-actions a.btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
      .civic-actions .danger { color: #b91c1c; }
      .civic-form { border: 1px dashed #9fb3c8; border-radius: 10px; padding: 14px 16px; margin: 12px 0 20px; background: #f8fafc; }
      .civic-form summary { cursor: pointer; font-weight: 700; }
      .civic-form label { display: block; margin: 10px 0 3px; font-weight: 600; font-size: .92em; }
      .civic-form input[type=text], .civic-form input[type=url], .civic-form input[type=number], .civic-form input[type=datetime-local], .civic-form textarea { width: 100%; max-width: 560px; box-sizing: border-box; padding: 6px 8px; }
      .civic-form .row { display: flex; flex-wrap: wrap; gap: 6px 20px; }
      .civic-form .row label { font-weight: normal; display: flex; align-items: center; gap: 6px; margin: 4px 0; }
      .civic-form .hint { color: #64748b; font-size: .85em; margin: 3px 0 0; }
      .civic-msg { margin-top: 8px; font-size: .92em; }
      .civic-msg.err { color: #b91c1c; }
      .civic-msg.ok { color: #166534; }
      .civic-section-title { margin: 24px 0 6px; }
      .tab .civic-count { display: inline-block; min-width: 18px; padding: 0 5px; margin-left: 6px; border-radius: 9px; background: #dc2626; color: #fff; font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }
    `;
    document.head.appendChild(st);
  }

  const tabEl = (id) => document.querySelector(`.tab[data-tab="${id}"]`);
  let canManage = false;

  function showTab(id, show) {
    const t = tabEl(id);
    if (!t) return;
    t.style.display = show ? '' : 'none';
    if (!show && t.classList.contains('active')) {
      const back = tabEl('cave-database');
      if (back) back.click();
    }
  }

  // Which tabs to show right now, and the "needs your vote" count
  async function refreshSummary() {
    if (!token()) return;
    let s;
    try { s = await api('GET', '/api/civic/summary'); } catch (_) { return; }
    canManage = !!s.canManage;
    showTab('votes-tab', s.showVotes);
    showTab('meetings-tab', s.showMeetings);
    const vt = tabEl('votes-tab');
    if (vt) {
      let c = vt.querySelector('.civic-count');
      if (s.votesNeedingMe > 0) {
        if (!c) { c = el('span', 'civic-count'); vt.appendChild(c); }
        c.textContent = s.votesNeedingMe;
        c.title = `${plural(s.votesNeedingMe, 'vote')} waiting for you`;
      } else if (c) c.remove();
    }
  }

  function msg(box, text, ok) {
    box.textContent = text || '';
    box.className = 'civic-msg ' + (ok ? 'ok' : 'err');
  }

  // ---- Votes ----------------------------------------------------------------
  const VOTE_STATE = { open: 'Voting open', scheduled: 'Not open yet', closed: 'Results', cancelled: 'Cancelled' };

  function resultsBlock(r) {
    const box = el('div');
    box.appendChild(el('div', 'civic-meta', `${plural(r.ballots, 'ballot')} cast`));
    r.options.slice().sort((a, b) => b.votes - a.votes).forEach((o) => {
      const pct = r.ballots ? Math.round((o.votes / r.ballots) * 100) : 0;
      const bar = el('div', 'civic-bar' + (o.leading ? ' lead' : ''));
      const lbl = el('div', 'lbl');
      lbl.appendChild(el('span', null, o.text + (o.leading ? ' ✓' : '')));
      lbl.appendChild(el('span', null, `${o.votes} (${pct}%)`));
      const track = el('div', 'track');
      const fill = el('div', 'fill');
      fill.style.width = pct + '%';
      track.appendChild(fill);
      bar.appendChild(lbl);
      bar.appendChild(track);
      box.appendChild(bar);
    });
    return box;
  }

  function memberVoteCard(v) {
    const card = el('div', 'civic-card');
    const h = el('h4', null, v.title);
    h.appendChild(el('span', 'civic-badge ' + v.state, VOTE_STATE[v.state] || v.state));
    card.appendChild(h);
    card.appendChild(el('div', 'civic-meta', v.state === 'closed'
      ? `Voting closed ${when(v.closesAt)}. Results shown until ${day(v.resultsUntil)}.`
      : `Voting closes ${when(v.closesAt)}. ${v.eligibility === 'dues' ? 'Open to members with dues paid.' : 'Open to all active members.'}`));
    if (v.description) card.appendChild(el('div', 'civic-desc', v.description));

    if (v.state === 'closed') { card.appendChild(resultsBlock(v.results)); return card; }
    if (v.voted) {
      card.appendChild(el('div', 'civic-done', `✓ You've voted. Your choice is secret. Results appear here when voting closes.`));
      return card;
    }
    if (!v.canVote) { card.appendChild(el('div', 'civic-note', v.reason || 'You can\'t vote in this one.')); return card; }

    const form = el('form');
    const name = 'vote-' + v.id;
    v.options.forEach((o) => {
      const lab = el('label', 'civic-choice');
      const r = el('input');
      r.type = 'radio'; r.name = name; r.value = o.id;
      lab.appendChild(r);
      lab.appendChild(el('span', null, o.text));
      form.appendChild(lab);
    });
    const acts = el('div', 'civic-actions');
    const btn = el('button', 'primary', 'Cast my vote');
    btn.type = 'submit';
    acts.appendChild(btn);
    form.appendChild(acts);
    const m = el('div', 'civic-msg');
    form.appendChild(m);
    form.appendChild(el('p', 'civic-meta', 'Secret ballot: the site records that you voted, not what you chose. A vote can\'t be changed once cast.'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const picked = form.querySelector(`input[name="${name}"]:checked`);
      if (!picked) return msg(m, 'Pick one of the choices first.');
      const text = v.options.find((o) => o.id === picked.value).text;
      if (!confirm(`Vote for "${text}"?\n\nYou can't change your vote afterwards.`)) return;
      btn.disabled = true;
      try {
        await api('POST', `/api/votes/${encodeURIComponent(v.id)}/ballot`, { choice: picked.value });
        await renderVotes();
        refreshSummary();
      } catch (err) { msg(m, err.message); btn.disabled = false; }
    });
    card.appendChild(form);
    return card;
  }

  function voteForm(onDone) {
    const box = el('details', 'civic-form');
    box.appendChild(el('summary', null, '➕ Set up a new vote'));
    const f = el('form');
    const add = (label, input, hint) => { f.appendChild(el('label', null, label)); f.appendChild(input); if (hint) f.appendChild(el('p', 'hint', hint)); return input; };
    const inp = (type, attrs) => { const i = el('input'); i.type = type; Object.assign(i, attrs || {}); return i; };
    const title = add('Question or title', inp('text', { maxLength: 150, required: true, placeholder: 'e.g. Approve the 2027 budget' }));
    const desc = add('Details (optional)', el('textarea'), 'Background members should read before voting.');
    desc.rows = 3; desc.maxLength = 5000;
    const opts = add('Choices, one per line', el('textarea'), '2 to 12 choices.');
    opts.rows = 3; opts.value = 'Yes\nNo';
    const now = new Date();
    const opens = add('Voting opens', inp('datetime-local', { value: localInput(now) }));
    const closes = add('Voting closes', inp('datetime-local', { value: localInput(new Date(now.getTime() + 7 * 86400000)) }));
    f.appendChild(el('label', null, 'Who can vote'));
    const row = el('div', 'row');
    const mk = (val, text, checked) => { const l = el('label'); const r = inp('radio', { name: 'civic-elig', value: val, checked }); l.appendChild(r); l.appendChild(document.createTextNode(text)); row.appendChild(l); return r; };
    mk('all', 'All active members', true);
    mk('dues', 'Only members with dues paid');
    f.appendChild(row);
    const days = add('Show results for (days after closing)', inp('number', { value: 30, min: 0, max: 90 }), 'Members can see the results this long; then the Votes tab hides again. Ballots are secret and totals stay hidden until voting closes.');
    const nl = el('label');
    const notify = inp('checkbox');
    nl.style.fontWeight = 'normal';
    nl.appendChild(notify); nl.appendChild(document.createTextNode(' Email all active members about this vote'));
    f.appendChild(nl);
    const acts = el('div', 'civic-actions');
    const go = el('button', 'primary', 'Create vote');
    go.type = 'submit';
    acts.appendChild(go);
    f.appendChild(acts);
    const m = el('div', 'civic-msg');
    f.appendChild(m);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      go.disabled = true;
      try {
        const r = await api('POST', '/api/votes', {
          title: title.value, description: desc.value,
          options: opts.value.split('\n').map((s) => s.trim()).filter(Boolean),
          opensAt: fromLocal(opens.value), closesAt: fromLocal(closes.value),
          eligibility: f.querySelector('input[name="civic-elig"]:checked').value,
          resultsDays: Number(days.value), notify: notify.checked
        });
        msg(m, 'Vote created.' + (r.emailed ? ` Emailing ${plural(r.emailed, 'member')}.` : ''), true);
        title.value = ''; desc.value = ''; notify.checked = false;
        onDone();
      } catch (err) { msg(m, err.message); }
      go.disabled = false;
    });
    box.appendChild(f);
    return box;
  }

  function managerVoteCard(v) {
    const card = el('div', 'civic-card');
    const h = el('h4', null, v.title);
    h.appendChild(el('span', 'civic-badge ' + v.state, VOTE_STATE[v.state] || v.state));
    card.appendChild(h);
    card.appendChild(el('div', 'civic-meta',
      `${when(v.opensAt)} to ${when(v.closesAt)} · ${v.eligibility === 'dues' ? 'dues-paid members' : 'all active members'} · results shown ${v.resultsDays} days · set up by ${v.createdBy}`));
    card.appendChild(el('div', 'civic-meta', 'Choices: ' + v.options.map((o) => o.text).join(' / ')));
    if (v.state === 'closed') card.appendChild(resultsBlock(v.results));
    else card.appendChild(el('div', 'civic-meta', `${plural(v.turnout, 'member')} voted so far. Totals stay hidden until voting closes.`));
    const acts = el('div', 'civic-actions');
    const act = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', fn); acts.appendChild(b); };
    const m = el('div', 'civic-msg');
    const run = async (method, body, q) => {
      if (q && !confirm(q)) return;
      try { await api(method, `/api/votes/${encodeURIComponent(v.id)}`, body); await renderVotes(); refreshSummary(); }
      catch (err) { msg(m, err.message); }
    };
    if (v.state === 'open') act('Close voting now', null, () => run('PATCH', { action: 'close' }, 'Close voting now and show the results?'));
    if (v.state === 'open' || v.state === 'scheduled') {
      act('Change closing time', null, () => {
        const cur = localInput(new Date(v.closesAt)).replace('T', ' ');
        const val = prompt('New closing time (YYYY-MM-DD HH:MM, your local time):', cur);
        if (!val) return;
        const d = new Date(val.trim().replace(' ', 'T'));
        if (isNaN(d)) return msg(m, 'That isn\'t a date and time.');
        run('PATCH', { closesAt: d.toISOString() });
      });
    }
    if (v.state !== 'cancelled' && v.state !== 'closed') act('Cancel vote', 'danger', () => run('PATCH', { action: 'cancel' }, 'Cancel this vote? Members will no longer see it.'));
    if (v.state === 'cancelled') act('Restore', null, () => run('PATCH', { action: 'reopen' }));
    act('Delete', 'danger', () => run('DELETE', null, 'Delete this vote and its results for good?'));
    card.appendChild(acts);
    card.appendChild(m);
    return card;
  }

  async function renderVotes() {
    const root = document.getElementById('votes-root');
    if (!root) return;
    let d;
    try { d = await api('GET', '/api/votes'); } catch (err) { root.textContent = 'Could not load votes: ' + err.message; return; }
    root.innerHTML = '';
    if (d.canManage) root.appendChild(voteForm(renderVotes));
    if (!d.votes.length) root.appendChild(el('p', 'civic-intro', d.canManage ? 'Members don\'t see this tab right now: there\'s no vote open and no results being shown.' : 'There\'s no vote open right now.'));
    d.votes.forEach((v) => root.appendChild(memberVoteCard(v)));
    if (d.canManage && d.all && d.all.length) {
      root.appendChild(el('h4', 'civic-section-title', 'Manage votes (webmasters only)'));
      d.all.forEach((v) => root.appendChild(managerVoteCard(v)));
    }
  }

  // ---- Meetings -------------------------------------------------------------
  const MEET_STATE = { upcoming: 'Upcoming', now: 'Happening now', ended: 'Ended', cancelled: 'Cancelled' };

  async function downloadIcs(m, box) {
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(m.id)}/calendar.ics`, { headers: { Authorization: 'Bearer ' + token() } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const url = URL.createObjectURL(await res.blob());
      const a = el('a');
      a.href = url; a.download = (m.title.replace(/[^\w -]+/g, '').trim() || 'meeting') + '.ics';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) { msg(box, 'Could not make the calendar file: ' + err.message); }
  }

  function meetingCard(mt, manager) {
    const card = el('div', 'civic-card');
    const h = el('h4', null, mt.title);
    h.appendChild(el('span', 'civic-badge ' + mt.state, MEET_STATE[mt.state] || mt.state));
    card.appendChild(h);
    const hrs = mt.durationMinutes >= 60 ? `${Math.floor(mt.durationMinutes / 60)} h${mt.durationMinutes % 60 ? ' ' + (mt.durationMinutes % 60) + ' min' : ''}` : `${mt.durationMinutes} min`;
    card.appendChild(el('div', 'civic-meta', `🗓 ${when(mt.startsAt)} · about ${hrs}`));
    if (mt.location) card.appendChild(el('div', 'civic-meta', '📍 ' + mt.location));
    if (mt.video !== 'none') {
      card.appendChild(el('div', 'civic-meta', '🎥 ' + (mt.video === 'jitsi' ? 'Video meeting (Jitsi, in your browser, no account needed to join)' : 'Video meeting')
        + (mt.videoLink && !manager ? '' : (mt.state === 'upcoming' ? ` · the Join button appears at ${new Date(mt.joinOpensAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} on the day` : ''))));
    }
    if (mt.details) card.appendChild(el('div', 'civic-desc', mt.details));
    const acts = el('div', 'civic-actions');
    const m = el('div', 'civic-msg');
    if (mt.videoLink && !mt.cancelled) {
      const a = el('a', 'btn primary civic-join', manager && mt.state === 'upcoming' ? 'Open video room (test)' : 'Join video meeting');
      a.href = mt.videoLink; a.target = '_blank'; a.rel = 'noopener noreferrer';
      acts.appendChild(a);
    }
    if (!mt.cancelled && mt.state !== 'ended') {
      const b = el('button', 'civic-ics', 'Add to calendar');
      b.type = 'button';
      b.addEventListener('click', () => downloadIcs(mt, m));
      acts.appendChild(b);
    }
    if (manager) {
      const run = async (method, body, q) => {
        if (q && !confirm(q)) return;
        try { await api(method, `/api/meetings/${encodeURIComponent(mt.id)}`, body); await renderMeetings(); refreshSummary(); }
        catch (err) { msg(m, err.message); }
      };
      const act = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', fn); acts.appendChild(b); };
      if (!mt.cancelled && mt.state === 'upcoming') act('Cancel meeting', 'danger', () => {
        if (!confirm('Cancel this meeting?')) return;
        run('PATCH', { action: 'cancel', notify: confirm('Email all active members that it\'s cancelled?') });
      });
      if (mt.cancelled) act('Restore', null, () => run('PATCH', { action: 'reopen' }));
      act('Delete', 'danger', () => run('DELETE', null, 'Delete this meeting for good?'));
      if (mt.video === 'jitsi') card.appendChild(el('div', 'civic-meta', 'Tip: whoever opens the Jitsi room first may be asked to sign in with a Google, GitHub or similar account to start it; everyone else just joins.'));
    }
    card.appendChild(acts);
    card.appendChild(m);
    return card;
  }

  function meetingForm(onDone) {
    const box = el('details', 'civic-form');
    box.appendChild(el('summary', null, '➕ Announce a meeting'));
    const f = el('form');
    const add = (label, input, hint) => { f.appendChild(el('label', null, label)); f.appendChild(input); if (hint) f.appendChild(el('p', 'hint', hint)); return input; };
    const inp = (type, attrs) => { const i = el('input'); i.type = type; Object.assign(i, attrs || {}); return i; };
    const title = add('Title', inp('text', { maxLength: 150, placeholder: 'e.g. Quarterly members\' meeting' }));
    const start = new Date(); start.setDate(start.getDate() + 7); start.setHours(19, 0, 0, 0);
    const starts = add('Starts', inp('datetime-local', { value: localInput(start) }), 'Members see it in their own time zone.');
    const dur = add('Length (minutes)', inp('number', { value: 60, min: 10, max: 720 }));
    const loc = add('Place (optional if it\'s video only)', inp('text', { maxLength: 300, placeholder: 'e.g. Gainesville library, room B' }));
    const det = add('Details (optional)', el('textarea'), 'Agenda, what to bring, and so on.');
    det.rows = 3; det.maxLength = 5000;
    f.appendChild(el('label', null, 'Video'));
    const row = el('div', 'row');
    const link = inp('url', { placeholder: 'https://zoom.us/j/... or https://meet.google.com/...' });
    const mk = (val, text, checked) => { const l = el('label'); const r = inp('radio', { name: 'civic-video', value: val, checked }); l.appendChild(r); l.appendChild(document.createTextNode(text)); row.appendChild(l); r.addEventListener('change', () => { linkWrap.style.display = val === 'link' && r.checked ? '' : 'none'; }); return r; };
    mk('jitsi', 'Make a private Jitsi video room (free)', true);
    mk('link', 'Use my own link');
    mk('none', 'In person only');
    f.appendChild(row);
    const linkWrap = el('div');
    linkWrap.style.display = 'none';
    linkWrap.appendChild(link);
    f.appendChild(linkWrap);
    f.appendChild(el('p', 'hint', 'The video link is shown to signed-in members from 15 minutes before the start. The call runs on Jitsi\'s (or your provider\'s) servers, not this website\'s.'));
    const nl = el('label');
    nl.style.fontWeight = 'normal';
    const notify = inp('checkbox');
    nl.appendChild(notify); nl.appendChild(document.createTextNode(' Email all active members about this meeting'));
    f.appendChild(nl);
    f.appendChild(el('p', 'hint', 'Either way, every member gets a reminder email the day before (from 9 AM Florida time).'));
    const acts = el('div', 'civic-actions');
    const go = el('button', 'primary', 'Announce meeting');
    go.type = 'submit';
    acts.appendChild(go);
    f.appendChild(acts);
    const m = el('div', 'civic-msg');
    f.appendChild(m);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      go.disabled = true;
      try {
        const r = await api('POST', '/api/meetings', {
          title: title.value, startsAt: fromLocal(starts.value), durationMinutes: Number(dur.value),
          location: loc.value, details: det.value,
          video: f.querySelector('input[name="civic-video"]:checked').value, videoLink: link.value,
          notify: notify.checked
        });
        msg(m, 'Meeting announced.' + (r.emailed ? ` Emailing ${plural(r.emailed, 'member')}.` : ''), true);
        title.value = ''; det.value = ''; loc.value = ''; link.value = ''; notify.checked = false;
        onDone();
      } catch (err) { msg(m, err.message); }
      go.disabled = false;
    });
    box.appendChild(f);
    return box;
  }

  async function renderMeetings() {
    const root = document.getElementById('meetings-root');
    if (!root) return;
    let d;
    try { d = await api('GET', '/api/meetings'); } catch (err) { root.textContent = 'Could not load meetings: ' + err.message; return; }
    root.innerHTML = '';
    if (d.canManage) root.appendChild(meetingForm(renderMeetings));
    if (!d.meetings.length) root.appendChild(el('p', 'civic-intro', d.canManage ? 'Members don\'t see this tab right now: no meeting is coming up.' : 'No meetings are coming up.'));
    d.meetings.forEach((mt) => root.appendChild(meetingCard(mt, d.canManage)));
    if (d.canManage) {
      const past = (d.all || []).filter((mt) => !d.meetings.some((x) => x.id === mt.id));
      if (past.length) {
        root.appendChild(el('h4', 'civic-section-title', 'Past meetings (webmasters only)'));
        past.slice(0, 20).forEach((mt) => root.appendChild(meetingCard(mt, true)));
      }
    }
  }

  let timer = null;
  function afterLogin() {
    injectStyles();
    const vt = tabEl('votes-tab'), mt = tabEl('meetings-tab');
    if (vt && !vt.dataset.civicBound) { vt.dataset.civicBound = '1'; vt.addEventListener('click', renderVotes); }
    if (mt && !mt.dataset.civicBound) { mt.dataset.civicBound = '1'; mt.addEventListener('click', renderMeetings); }
    refreshSummary();
    // a vote opening or a meeting coming up shows its tab without a reload
    if (!timer) timer = setInterval(refreshSummary, 5 * 60 * 1000);
  }

  window.MeetingsVotes = { afterLogin, refresh: refreshSummary };
})();
