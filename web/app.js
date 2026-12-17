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
    for (const id of ['status', 'startup', 'troubleshoot', 'history', 'setup']) $(`#tab-${id}`).hidden = id !== t;
    if (t === 'status') loadChannels();
    if (t === 'startup') loadStartup();
    if (t === 'troubleshoot') loadTroubleshoot();
    if (t === 'history') loadHistory();
    if (t === 'setup') loadSetup();
  }
  document.querySelectorAll('.seg[data-console]').forEach(b => b.addEventListener('click', () => {
    consoleId = b.dataset.console;
    document.querySelectorAll('.seg[data-console]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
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

  /* ---------- start up (setups by buttons) ---------- */
  let startup = null; // { groups, buttons, lock }
  let service = 'English';
  let plan = null;
  const picked = new Set();
  const START_BUTTONS = [['loadSunday', 'Load Sunday Scene'], ['englishEars', 'Load English Ears'], ['malayalamEars', 'Load Malayalam Ears']];

  function showLock(lock) {
    const p = $('#lock');
    p.className = 'lock' + (lock.on ? ' on' : '');
    p.textContent = lock.on
      ? `Live-service lock is on (${lock.why}). Changes need the audio-team override PIN as well as the team PIN.`
      : `Live-service lock is off (${lock.why}).`;
  }

  async function loadStartup() {
    startup = await api('/api/startup');
    showLock(startup.lock);
    const sb = $('#start-buttons');
    sb.replaceChildren();
    for (const [action, label] of START_BUTTONS) {
      const b = el('button', 'btn', startup.buttons[action] ? label : `${label} (press it on the Stream Deck)`);
      b.disabled = !startup.buttons[action];
      b.addEventListener('click', () => pressButton(action, label));
      sb.append(b);
    }
    const g = $('#groups');
    if (!g.childElementCount) {
      for (const grp of startup.groups) {
        const l = el('label');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.value = grp.id;
        cb.checked = picked.has(grp.id);
        cb.addEventListener('change', () => { cb.checked ? picked.add(grp.id) : picked.delete(grp.id); });
        l.append(cb, document.createTextNode(grp.label));
        g.append(l);
      }
    }
    loadApplied();
  }

  async function pressButton(action, label) {
    const pin = prompt(`Team PIN to press "${label}"`);
    if (pin == null) return;
    const msg = $('#start-msg');
    msg.className = 'msg';
    msg.textContent = `Pressing ${label}…`;
    try {
      await api('/api/companion/press', { method: 'POST', body: JSON.stringify({ pin, action }) });
      msg.className = 'msg ok';
      msg.textContent = `${label} pressed. Give the monitor X32 a moment if it was just turned on.`;
    } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
  }

  document.querySelectorAll('.seg[data-service]').forEach(b => b.addEventListener('click', () => {
    service = b.dataset.service;
    document.querySelectorAll('.seg[data-service]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
  }));
  $('#select-all').addEventListener('click', () => { document.querySelectorAll('#groups input').forEach(cb => { cb.checked = true; picked.add(cb.value); }); });
  $('#select-none').addEventListener('click', () => { document.querySelectorAll('#groups input').forEach(cb => { cb.checked = false; }); picked.clear(); });
  $('#waves').addEventListener('change', e => { $('#waves-card').hidden = !e.target.checked; if (e.target.checked) loadMac(); });

  async function loadMac() {
    const { checks } = await api('/api/mac');
    $('#mac-checks').replaceChildren(...checks.map(stepItem));
  }
  $('#mac-refresh').addEventListener('click', loadMac);
  $('#waves-on').addEventListener('click', async () => {
    const pin = prompt('Team PIN to turn on Waves');
    if (pin == null) return;
    try {
      await api('/api/companion/press', { method: 'POST', body: JSON.stringify({ pin, action: 'waves' }) });
      watchWaves();
    } catch (e) { alert(e.message); }
  });
  let wavesTimer = null;
  function watchWaves() {
    clearInterval(wavesTimer);
    const tick = async () => {
      const { rows } = await api('/api/waves-check');
      $('#waves-meters').replaceChildren(...rows.map(r => {
        const li = el('li', r.signal ? 'sig' : null, `${r.ch} · ${r.name}: ${r.db === null ? 'no signal' : `${r.db} dBFS`}`);
        return li;
      }));
    };
    tick();
    let n = 0;
    wavesTimer = setInterval(() => { if (++n > 15 || tab !== 'startup') clearInterval(wavesTimer); else tick(); }, 2000);
  }

  function stepItem(st) {
    const li = el('li');
    li.append(el('span', `badge ${st.status}`, BADGE[st.status]));
    const body = el('div');
    body.append(el('div', 't', st.title), el('div', 'd', st.detail));
    if (st.fix) body.append(el('div', 'f', st.fix));
    li.append(body);
    return li;
  }

  $('#build').addEventListener('click', async () => {
    try {
      plan = await api('/api/plans', { method: 'POST', body: JSON.stringify({ groups: [...picked], service, waves: $('#waves').checked }) });
    } catch (e) { alert(e.message); return; }
    $('#result-card').hidden = true;
    $('#plan-card').hidden = false;
    $('#plan-title').textContent = plan.title;
    const list = $('#plan-list');
    list.replaceChildren();
    const first = el('div', 'plan-group');
    first.append(el('h3', null, 'Before applying'));
    const ul0 = el('ul');
    for (const st of plan.steps) ul0.append(el('li', null, `${st.title}: ${st.detail}`));
    first.append(ul0);
    list.append(first);
    for (const [id, label] of [['foh', 'FOH X32'], ['mon', 'Monitor X32']]) {
      const ch = plan.changes.filter(c => c.console === id);
      const g = el('div', 'plan-group');
      const head = `${label}: ${ch.length ? `${ch.length} change${ch.length === 1 ? '' : 's'}` : 'already right'}`;
      const ul = el('ul');
      for (const c of ch) {
        const li = el('li');
        li.append(document.createTextNode(c.what), el('span', null, c.reason));
        ul.append(li);
      }
      const isOn = c => /\/on$/.test(c.path);
      const parts = [];
      const unmuted = ch.filter(c => isOn(c) && c.value).length, muted = ch.filter(c => isOn(c) && !c.value).length, other = ch.length - unmuted - muted;
      if (unmuted) parts.push(`${unmuted} turned on`);
      if (muted) parts.push(`${muted} muted`);
      if (other) parts.push(`${other} level${other === 1 ? '' : 's'}`);
      if (ch.length > 8) {
        // Long lists (mostly mutes) fold away so the PIN box stays in reach on a phone.
        const d = el('details');
        d.append(el('summary', null, `${label}: ${parts.join(', ')} (show list)`), ul);
        g.append(d);
      } else {
        g.append(el('h3', null, head), ul);
      }
      list.append(g);
    }
    const rf = $('#plan-refused');
    rf.replaceChildren();
    if (plan.refused.length) {
      const g = el('div', 'plan-group refused');
      g.append(el('h3', null, 'Refused by the rules'));
      const ul = el('ul');
      for (const r of plan.refused) ul.append(el('li', null, `${r.what}: ${r.reason}`));
      g.append(ul);
      rf.append(g);
    }
    $('#override-row').hidden = !plan.needsOverride;
    $('#apply-msg').textContent = plan.changes.length ? '' : 'Nothing to change: both consoles already match.';
    $('#plan-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('#apply-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (!plan || !plan.changes.length) return;
    const f = ev.target;
    const msg = $('#apply-msg');
    msg.className = 'msg';
    msg.textContent = 'Applying…';
    try {
      const r = await api(`/api/plans/${plan.id}/apply`, { method: 'POST', body: JSON.stringify({ pin: f.pin.value, overridePin: f.overridePin.value || undefined }) });
      f.pin.value = f.overridePin.value = '';
      msg.textContent = '';
      $('#plan-card').hidden = true;
      plan = null;
      showResult(r);
      loadApplied();
    } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
  });

  function showResult(r) {
    $('#result-card').hidden = false;
    const failed = r.results.filter(x => !x.landed);
    const sum = $('#result-summary');
    sum.className = 'verdict ' + (failed.length ? 'problem' : 'fine');
    sum.textContent = failed.length
      ? `${r.results.length - failed.length} of ${r.results.length} changes landed. The ones marked Problem didn't: check them on the console.`
      : `All ${r.results.length} changes landed on the consoles.`;
    $('#result-list').replaceChildren(...r.results.map(x => stepItem({ title: x.what, status: x.landed ? 'ok' : 'problem', detail: x.landed ? 'Confirmed on the console.' : 'The console reported a different value.' })));
  }

  async function loadApplied() {
    const { applied } = await api('/api/applied');
    const list = $('#applied');
    list.replaceChildren();
    if (!applied.length) list.append(el('li', null, 'Nothing applied yet.'));
    for (const a of applied) {
      const li = el('li');
      li.append(el('time', null, new Date(a.time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
      const row = el('div', 'applied-row');
      row.append(el('span', null, `${a.title} · ${a.changes} changes${a.undone ? ' · undone' : ''}`));
      if (!a.undone) {
        const b = el('button', 'btn', 'Undo');
        b.addEventListener('click', () => undo(a.id));
        row.append(b);
      }
      li.append(row);
      list.append(li);
    }
  }

  async function undo(id) {
    const pin = prompt('Team PIN to undo');
    if (pin == null) return;
    let overridePin;
    if (startup?.lock?.on) { overridePin = prompt('Override PIN (the live-service lock is on)'); if (overridePin == null) return; }
    try {
      const r = await api(`/api/applied/${id}/undo`, { method: 'POST', body: JSON.stringify({ pin, overridePin }) });
      const skipped = r.results.filter(x => x.status === 'skipped').length;
      const failed = r.results.filter(x => x.status === 'failed').length;
      alert(`Undone. ${r.results.length - skipped - failed} restored${skipped ? `, ${skipped} left alone because they were changed again since` : ''}${failed ? `, ${failed} didn't land` : ''}.`);
      loadApplied();
    } catch (e) { alert(e.message); }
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
    f.companionUrl.value = s.companion?.url || '';
    for (const k of ['loadSunday', 'englishEars', 'malayalamEars', 'waves']) f[`b_${k}`].value = s.companion?.buttons?.[k] || '';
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
          companion: {
            url: f.companionUrl.value,
            buttons: Object.fromEntries(['loadSunday', 'englishEars', 'malayalamEars', 'waves'].map(k => [k, f[`b_${k}`].value]))
          },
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
