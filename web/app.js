// Status page for the audio bridge. Plain JavaScript, no build step.
(() => {
  const $ = s => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const api = async (url, opts = {}) => {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  };
  const db = v => (v == null ? '—' : v === -Infinity || v <= -90 ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(1).replace(/\.0$/, '')} dB`);
  const ago = ms => {
    if (!ms) return 'never';
    const s = Math.round((Date.now() - ms) / 1000);
    return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
  };
  const WORD = { online: 'Connected', syncing: 'Reading settings…', connecting: 'Looking for it…', offline: 'Not answering', stopped: 'Not set up' };

  let tab = 'status';
  let consoleId = 'foh';
  let lastStatus = null;

  /* ---------- tabs ---------- */
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function showTab(t) {
    tab = t;
    document.querySelectorAll('.tab').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-pressed', b.dataset.tab === t); });
    for (const id of ['status', 'troubleshoot', 'history', 'setup']) $(`#tab-${id}`).hidden = id !== t;
    if (t === 'status') loadChannels();
    if (t === 'troubleshoot') loadTroubleshoot();
    if (t === 'history') loadHistory();
    if (t === 'setup') loadSetup();
  }
  document.querySelectorAll('.seg').forEach(b => b.addEventListener('click', () => {
    consoleId = b.dataset.console;
    document.querySelectorAll('.seg').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    loadChannels();
  }));

  /* ---------- console cards ---------- */
  function renderConsoles(status) {
    lastStatus = status;
    const box = $('#consoles');
    box.replaceChildren();
    for (const c of status.consoles) {
      const card = el('div', 'console');
      const row = el('div', 'row');
      row.append(el('span', `dot ${c.status}`), el('span', 'name', c.label), el('span', 'detail', WORD[c.status] || c.status));
      card.append(row);
      const info = c.info ? `${c.info.name || 'X32'} · firmware ${c.info.version || '?'} · ${c.host}` : c.host ? c.host : 'No address yet: open Setup';
      card.append(el('div', 'detail', info));
      card.append(el('div', 'detail', `Last heard ${ago(c.lastHeard)} · ${c.mirrored} of ${c.total} settings mirrored`));
      box.append(card);
    }
    if (status.needsSetup && tab !== 'setup') showTab('setup');
  }

  /* ---------- channels ---------- */
  async function loadChannels() {
    try {
      const data = await api(`/api/consoles/${consoleId}/channels`);
      $('.channels').classList.toggle('hide-foh', consoleId !== 'foh');
      const body = $('#channel-rows');
      body.replaceChildren();
      for (const ch of data.channels) {
        const tr = el('tr');
        tr.append(el('td', 'num', ch.n), el('td', null, ch.name || '—'));
        const on = el('td', ch.on === 0 ? 'muted-tag' : 'on-tag', ch.on == null ? '—' : ch.on ? 'on' : 'muted');
        tr.append(on, el('td', 'db', db(ch.faderDb)));
        if (consoleId === 'foh') {
          tr.append(el('td', 'db foh-only', db(ch.gainDb)), el('td', 'foh-only', ch.phantom == null ? '—' : ch.phantom ? 'on' : 'off'));
        }
        body.append(tr);
      }
    } catch (e) { /* console not set up yet */ }
  }

  /* ---------- troubleshooting ---------- */
  let ts = null; // { problems, channels, people, wedges }
  let query = null;
  let tsTimer = null;
  const BADGE = { ok: 'OK', problem: 'Problem', check: 'By hand', unknown: '…' };
  async function loadTroubleshoot() {
    if (!ts) ts = await api('/api/troubleshoot');
    const box = $('#problems');
    box.replaceChildren();
    for (const p of ts.problems) {
      const b = el('button', 'btn' + (query?.problem === p.id ? ' on' : ''), p.title);
      b.addEventListener('click', () => pickProblem(p));
      box.append(b);
    }
  }
  function pickProblem(p) {
    const ask = $('#ask');
    ask.replaceChildren();
    ask.hidden = !p.asks;
    query = { problem: p.id };
    if (p.asks) {
      const options = p.asks === 'channel' ? ts.channels.map(c => [c.n, `${c.n} · ${c.name}`])
        : p.asks === 'person' ? ts.people.map(x => [x.id, x.label])
        : ts.wedges.map(x => [x.id, x.label]);
      const sel = el('select');
      sel.setAttribute('aria-label', p.asks === 'channel' ? 'Channel' : p.asks === 'person' ? 'Person' : 'Wedge');
      for (const [v, t] of options) { const o = el('option', null, t); o.value = v; sel.append(o); }
      ask.append(el('span', 'note', p.asks === 'channel' ? 'Which channel?' : p.asks === 'person' ? 'Whose in-ear?' : 'Which wedge?'), sel);
      const run = () => { query = { problem: p.id, [p.asks]: sel.value }; runCheck(); };
      sel.addEventListener('change', run);
      run();
    } else runCheck();
    loadTroubleshoot();
  }
  async function runCheck() {
    clearInterval(tsTimer);
    await check();
    tsTimer = setInterval(() => { if (tab === 'troubleshoot' && query) check(); else clearInterval(tsTimer); }, 2000);
  }
  async function check() {
    const r = await api('/api/troubleshoot', { method: 'POST', body: JSON.stringify(query) });
    $('#result').hidden = false;
    $('#result-title').textContent = r.title;
    const v = $('#verdict');
    v.textContent = r.verdict;
    v.className = 'verdict' + (r.verdict.startsWith('Found it') ? ' problem' : r.verdict.startsWith('Everything') ? ' fine' : '');
    $('#steps').replaceChildren(...r.steps.map(st => {
      const li = el('li');
      li.append(el('span', `badge ${st.status}`, BADGE[st.status]));
      const body = el('div');
      body.append(el('div', 't', st.title), el('div', 'd', st.detail));
      if (st.fix) body.append(el('div', 'f', st.fix));
      li.append(body);
      return li;
    }));
  }

  /* ---------- history ---------- */
  function changeItem(c) {
    const li = el('li');
    const t = new Date(c.time);
    li.append(el('time', null, t.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
    const what = el('div');
    const label = lastStatus?.consoles.find(x => x.id === c.console)?.label || c.console;
    what.append(document.createTextNode(`${label}: ${c.what}, ${c.from} → ${c.to}`));
    what.append(el('div', 'src', c.source));
    li.append(what);
    return li;
  }
  async function loadHistory() {
    const [h, s] = await Promise.all([api('/api/history?limit=200'), api('/api/summary')]);
    const list = $('#changes');
    list.replaceChildren(...h.changes.map(changeItem));
    if (!h.changes.length) list.append(el('li', null, 'No changes logged yet.'));
    $('#summary').textContent = s.text;
  }
  $('#take-snapshot').addEventListener('click', async () => {
    const pin = prompt('Team PIN');
    if (pin == null) return;
    try {
      await api('/api/snapshots', { method: 'POST', body: JSON.stringify({ pin, afterService: true }) });
      loadHistory();
    } catch (e) { alert(e.message); }
  });

  /* ---------- setup ---------- */
  async function loadSetup() {
    const s = await api('/api/setup');
    const f = $('#setup-form');
    f.foh.value = s.consoles.foh.host || '';
    f.mon.value = s.consoles.mon.host || '';
    $('#current-pin-row').hidden = !s.hasTeamPin;
  }
  $('#discover').addEventListener('click', async () => {
    const list = $('#found');
    list.replaceChildren(el('li', null, 'Looking…'));
    try {
      const { found } = await api('/api/discover');
      list.replaceChildren();
      if (!found.length) list.append(el('li', null, 'No consoles answered. Check this computer is on both networks, then type the addresses.'));
      for (const c of found) {
        const li = el('li');
        li.append(el('span', null, `${c.name} (${c.model}, firmware ${c.version}) at ${c.ip}`));
        for (const [id, word] of [['foh', 'Use as FOH'], ['mon', 'Use as monitor']]) {
          const b = el('button', 'btn', word);
          b.type = 'button';
          b.addEventListener('click', () => { $('#setup-form')[id].value = c.ip; });
          li.append(b);
        }
        list.append(li);
      }
    } catch (e) { list.replaceChildren(el('li', null, e.message)); }
  });
  $('#setup-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const f = ev.target;
    const msg = $('#setup-msg');
    msg.className = 'msg';
    msg.textContent = 'Saving…';
    try {
      const r = await api('/api/setup', {
        method: 'POST',
        body: JSON.stringify({
          consoles: { foh: { host: f.foh.value }, mon: { host: f.mon.value } },
          pins: { team: f.team.value || undefined, override: f.override.value || undefined },
          currentPin: f.currentPin.value || undefined
        })
      });
      f.team.value = f.override.value = f.currentPin.value = '';
      msg.className = 'msg ok';
      msg.textContent = r.needsSetup ? 'Saved. Still needed: both addresses and a team PIN.' : 'Saved. Connecting to the consoles…';
      loadSetup();
    } catch (e) {
      msg.className = 'msg err';
      msg.textContent = e.message;
    }
  });

  /* ---------- live updates ---------- */
  const events = new EventSource('/api/events');
  events.addEventListener('status', e => {
    renderConsoles(JSON.parse(e.data));
    if (tab === 'status') loadChannels();
  });
  events.addEventListener('logged', e => {
    if (tab !== 'history') return;
    const list = $('#changes');
    if (list.firstChild && list.firstChild.textContent === 'No changes logged yet.') list.replaceChildren();
    list.prepend(changeItem(JSON.parse(e.data)));
  });

  showTab('status');
})();
