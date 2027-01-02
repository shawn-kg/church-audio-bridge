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
    if (!res.ok) { const e = new Error(body.error || `Request failed (${res.status})`); e.needPin = !!body.needPin; e.confirmLink = !!body.confirmLink; e.confirmPress = !!body.confirmPress; e.live = !!body.live; throw e; }
    return body;
  };

  /* ---------- unlocking: the team PIN once, for 5 hours ---------- */
  let session = { unlocked: false, until: null, hasPin: true, hours: 5 };
  const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function renderSession() {
    if (session.unlocked && session.until <= Date.now()) session = { ...session, unlocked: false, until: null };
    const bar = $('#unlock-bar');
    bar.classList.toggle('on', session.unlocked);
    $('#unlock-text').textContent = session.unlocked ? `Unlocked until ${clock(session.until)}` : session.hasPin ? 'Locked: changes need the team PIN' : 'No team PIN yet: set one in Settings';
    $('#unlock-btn').hidden = session.unlocked || !session.hasPin;
    $('#signout-btn').hidden = !session.unlocked;
    const cur = $('#current-pin-row');
    if (cur) cur.hidden = session.unlocked || !session.hasPin;
  }
  async function loadSession() {
    try { session = await api('/api/session'); } catch { /* offline: keep what we had */ }
    renderSession();
  }
  /** Ask for the team PIN in a dialog. Resolves true once this browser is unlocked. */
  function unlock(reason) {
    const dlg = $('#pin-dialog');
    const f = $('#pin-form');
    $('#pin-reason').textContent = reason || `The team PIN unlocks this browser for ${session.hours} hours.`;
    $('#pin-msg').textContent = '';
    f.pin.value = '';
    dlg.showModal();
    f.pin.focus();
    return new Promise(resolve => {
      const done = ok => { f.onsubmit = null; $('#pin-cancel').onclick = null; dlg.close(); resolve(ok); };
      $('#pin-cancel').onclick = () => done(false);
      dlg.oncancel = () => done(false);
      f.onsubmit = async ev => {
        ev.preventDefault();
        try {
          const r = await api('/api/unlock', { method: 'POST', body: JSON.stringify({ pin: f.pin.value }) });
          session = { ...session, unlocked: true, until: r.until };
          renderSession();
          done(true);
        } catch (e) { $('#pin-msg').textContent = e.message; f.pin.value = ''; f.pin.focus(); }
      };
    });
  }
  /** A change: unlock first if needed, and once more if the 5 hours ran out meanwhile. */
  async function act(url, body = {}) {
    if (!session.unlocked && session.hasPin && !(await unlock())) throw new Error('Not unlocked. Nothing was changed.');
    try {
      return await api(url, { method: 'POST', body: JSON.stringify(body) });
    } catch (e) {
      if (!e.needPin) throw e;
      session = { ...session, unlocked: false };
      renderSession();
      if (!(await unlock('The unlock ran out. Enter the team PIN again.'))) throw new Error('Not unlocked. Nothing was changed.');
      return api(url, { method: 'POST', body: JSON.stringify(body) });
    }
  }
  $('#unlock-btn').addEventListener('click', () => unlock());
  $('#signout-btn').addEventListener('click', async () => {
    await api('/api/signout', { method: 'POST' }).catch(() => {});
    session = { ...session, unlocked: false, until: null };
    renderSession();
  });
  setInterval(renderSession, 30000);
  loadSession();
  const db = v => (v == null ? '—' : v === -Infinity || v <= -90 ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(1).replace(/\.0$/, '')} dB`);
  const ago = ms => {
    if (!ms) return 'never';
    const s = Math.round((Date.now() - ms) / 1000);
    return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
  };
  const WORD = { online: 'Connected', syncing: 'Reading settings…', connecting: 'Looking for it…', offline: 'Not answering', stopped: 'Not set up' };

  let tab = 'ask';
  let consoleId = 'foh';
  let lastStatus = null;

  /* ---------- sections (the side menu) and the two panels on Ask ---------- */
  const SECTIONS = ['ask', 'status', 'history', 'setup'];
  /** The phone menu: the page behind it can't be reached while it's open, and focus goes in and comes back. */
  function setMenu(open) {
    if (open === document.body.classList.contains('menu-open')) return;
    document.body.classList.toggle('menu-open', open);
    $('#menu-btn').setAttribute('aria-expanded', open);
    for (const part of ['.top', '.content']) $(part).inert = open;
    (open ? $('#menu .tab.on') : $('#menu-btn')).focus();
  }
  $('#menu-btn').addEventListener('click', () => setMenu(true));
  $('#menu-close').addEventListener('click', () => setMenu(false));
  // Turned to a width where the menu is a column: nothing to close any more.
  matchMedia('(min-width: 820px)').addEventListener('change', () => setMenu(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function showTab(t) {
    tab = t;
    setMenu(false);
    document.querySelectorAll('.tab').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-pressed', b.dataset.tab === t); });
    for (const id of SECTIONS) $(`#tab-${id}`).hidden = id !== t;
    if (t === 'status') { loadChannels(); loadLevels(); }
    if (t === 'ask') {
      loadAskWho();
      if (panelOpen('startup')) loadStartup();
      if (panelOpen('trouble')) loadTroubleshoot();
    }
    if (t === 'history') loadHistory();
    if (t === 'setup') loadSetup();
  }
  /** Whether a panel on Ask is in view: Ask is showing and the panel is unfolded. */
  const panelOpen = id => tab === 'ask' && $(`#panel-${id}`).open;
  {
    const d = $('#panel-channels');
    d.open = localStorage.getItem('panel-channels') === 'open';
    d.addEventListener('toggle', () => { localStorage.setItem('panel-channels', d.open ? 'open' : 'closed'); if (d.open) loadChannels(); });
  }
  for (const id of ['startup', 'trouble']) {
    const d = $(`#panel-${id}`);
    d.open = localStorage.getItem(`panel-${id}`) === 'open';
    d.addEventListener('toggle', () => {
      localStorage.setItem(`panel-${id}`, d.open ? 'open' : 'closed');
      if (d.open && tab === 'ask') (id === 'startup' ? loadStartup : loadTroubleshoot)();
      // Folding the panel stops its check; opening it again picks it up.
      if (id === 'trouble' && d.open && tab === 'ask' && query && !tsTimer) runCheck();
    });
  }
  /** Show Ask with one of its panels unfolded and in view. */
  function openPanel(id) {
    const d = $(`#panel-${id}`);
    if (tab !== 'ask') showTab('ask');
    if (!d.open) d.open = true;
    d.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  document.querySelectorAll('.seg[data-console]').forEach(b => b.addEventListener('click', () => {
    consoleId = b.dataset.console;
    document.querySelectorAll('.seg[data-console]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    loadChannels();
  }));

  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  /* ---------- console cards ---------- */
  function renderConsoles(status) {
    lastStatus = status;
    const box = $('#consoles');
    box.replaceChildren();
    for (const c of status.consoles) {
      const card = el('div', `console ${c.status}`);
      const row = el('div', 'row');
      row.append(el('span', `dot ${c.status}`), el('span', 'name', c.label), el('span', 'detail', WORD[c.status] || c.status));
      card.append(row);
      const info = c.info ? `${c.info.name || 'X32'} · firmware ${c.info.version || '?'} · ${c.host}` : c.host ? c.host : 'No address yet: open Setup';
      card.append(el('div', 'detail', info));
      card.append(el('div', 'detail', `Last heard ${ago(c.lastHeard)} · ${c.mirrored} of ${c.total} settings mirrored`));
      box.append(card);
    }
    const ls = status.lock;
    $('#ask-lock').hidden = !ls?.on;
    if (ls?.on) setText($('#ask-lock'), 'Live-service lock is on: every change needs the tick.');
    // Screen readers read this line out when it's rebuilt, so only rebuild it when something changed.
    const line = $('#status-line');
    const now = status.consoles.map(c => `${c.label} ${c.status}`).join();
    if (line.dataset.now !== now) {
      line.dataset.now = now;
      line.replaceChildren();
      status.consoles.forEach((c, i) => {
        if (i) line.append(document.createTextNode(' · '));
        const item = el('span', 'item');
        item.append(el('span', `dot ${c.status}`), document.createTextNode(` ${c.label.replace(/ X32$/, '')} ${WORD[c.status] || c.status}`));
        line.append(item);
      });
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
        const nameTd = el('td', null, ch.name || '—');
        // Where the channel comes from, read from the console's patch.
        if (ch.source) nameTd.append(el('div', 'src', ch.source));
        tr.append(el('td', 'num', ch.n), nameTd);
        const on = el('td', ch.on === 0 ? 'muted-tag' : 'on-tag', ch.on == null ? '—' : ch.on ? 'unmuted' : 'muted');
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
  let applying = false; // a plan is being sent to the desks
  const picked = new Set();
  const START_BUTTONS = [['loadSunday', 'Load Sunday Scene'], ['englishEars', 'Load English Ears'], ['malayalamEars', 'Load Malayalam Ears']];

  function showLock(lock) {
    const p = $('#lock');
    p.className = 'lock' + (lock.on ? ' on' : '');
    p.textContent = lock.on
      ? `Live-service lock is on (${lock.why}). Every change needs a tick to confirm it was checked with whoever is at the desk.`
      : `Live-service lock is off (${lock.why}).`;
    const b = $('#lock-toggle');
    b.hidden = false;
    b.textContent = lock.on ? 'Turn off for today' : 'Turn on for today';
    b.onclick = async () => {
      if (lock.on && !confirm('Turn the live-service lock off until midnight? Changes will then apply without the tick.')) return;
      try { showLock(await act('/api/lock', { on: !lock.on })); } catch (e) { alert(e.message); }
    };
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
    $('#waves-on').textContent = startup.buttons.waves ? 'Turn on Waves' : 'Turn on Waves (press it on the Stream Deck)';
    $('#waves-on').disabled = !startup.buttons.waves;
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
    loadScenes();
  }

  /* ---------- scenes ---------- */
  let sceneConsole = 'foh';
  let scenes = null;
  document.querySelectorAll('[data-scene-console]').forEach(b => b.addEventListener('click', () => {
    sceneConsole = b.dataset.sceneConsole;
    document.querySelectorAll('[data-scene-console]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    renderScenes();
  }));
  async function loadScenes() {
    try { scenes = await api('/api/scenes'); } catch { scenes = null; }
    renderScenes();
  }
  function renderScenes() {
    const list = $('#scene-list');
    list.replaceChildren();
    const s = scenes?.[sceneConsole];
    const form = $('#scene-save');
    if (!s || !s.read) {
      list.append(el('li', 'note', s && !s.online ? `The ${s.label} isn't connected.` : "The scene list hasn't been read yet."));
      form.hidden = true;
      return;
    }
    form.hidden = false;
    if (!s.scenes.length) list.append(el('li', 'note', 'No scenes saved on this console.'));
    for (const sc of s.scenes) {
      const li = el('li', sc.slot === s.current ? 'current' : null);
      const txt = el('span');
      txt.append(el('b', null, `${String(sc.slot).padStart(2, '0')} ${sc.name}`));
      if (sc.notes) txt.append(el('small', null, sc.notes));
      if (sc.slot === s.current) txt.append(el('small', null, 'Selected on the desk'));
      const b = el('button', 'btn', 'Recall');
      b.type = 'button';
      b.addEventListener('click', () => scenePlan({ action: 'recall', slot: sc.slot }));
      li.append(txt, b);
      list.append(li);
    }
    const sel = form.slot;
    const first = el('option', null, 'First empty slot');
    first.value = '';
    sel.replaceChildren(first);
    for (const sc of s.scenes) {
      const o = el('option', null, `${sc.slot}: over "${sc.name}" (backed up first)`);
      o.value = sc.slot;
      sel.append(o);
    }
  }
  async function scenePlan(body) {
    const msg = $('#scene-msg');
    msg.className = 'msg';
    msg.textContent = '';
    try {
      const p = await api('/api/scenes/plan', { method: 'POST', body: JSON.stringify({ console: sceneConsole, ...body }) });
      afterApply = loadScenes;
      planFrom('startup', p, 'Scenes');
    } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
  }
  $('#scene-save').addEventListener('submit', ev => {
    ev.preventDefault();
    const f = ev.target;
    scenePlan({ action: 'save', name: f.elements.name.value, note: f.elements.note.value, slot: f.elements.slot.value === '' ? undefined : Number(f.elements.slot.value) });
  });

  /** Press a Stream Deck button: the bridge answers with what it will replace, and a person agrees first. */
  async function pressDeck(action) {
    try { await act('/api/companion/press', { action }); } catch (e) {
      if (!e.confirmPress) throw e;
      if (!confirm(e.message)) return false;
      await act('/api/companion/press', { action, confirm: true, confirmLive: e.live });
    }
    return true;
  }
  async function pressButton(action, label) {
    const msg = $('#start-msg');
    msg.className = 'msg';
    msg.textContent = `Pressing ${label}…`;
    try {
      if (!(await pressDeck(action))) { msg.textContent = 'Not pressed. Nothing was changed.'; return; }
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
  $('#waves-on').addEventListener('click', async () => {
    try {
      if (!session.unlocked && session.hasPin && !(await unlock())) return;
      const p = await api('/api/plans', { method: 'POST', body: JSON.stringify({ button: 'waves' }) });
      afterApply = null;
      planFrom('startup', p, 'Start up');
    } catch (e) { $('#start-msg').className = 'msg err'; $('#start-msg').textContent = e.message; }
  });

  const pause = ms => new Promise(r => setTimeout(r, ms));
  let wavesRun = 0;
  /** After the Waves button: say how it's going in the conversation, one message per step. */
  async function followWaves() {
    const run = ++wavesRun;
    const say = (d, text, ...extra) => { if (d.isConnected) fillReply(d, text, 'Waves', ...extra); };
    const mac = bubble('a pending', 'Waiting for SuperRack… (up to a minute)');
    try {
      let checks = [];
      for (let i = 0; i < 20 && run === wavesRun && mac.isConnected; i++) {
        ({ checks } = await api('/api/mac'));
        if (!checks.some(c => c.status === 'problem')) break;
        await pause(3000);
      }
      const bad = checks.filter(c => c.status === 'problem');
      const ol = el('ol', 'steps');
      ol.append(...checks.map(stepItem));
      say(mac, bad.length ? "The button was pressed, but the Mac isn't ready. Check the Waves button in Companion, then SuperRack and its session."
        : checks.some(c => c.status === 'unknown') ? "The button was pressed. The bridge couldn't check everything on the Mac, so look at its screen."
          : 'SuperRack is running and the USB card is ready.', ol);
      if (run !== wavesRun || !mac.isConnected) return;
      const ears = bubble('a pending', 'Listening to channels 8–16… (talk or play into them; 20 seconds)');
      const best = new Map();
      for (let i = 0; i < 10 && run === wavesRun && ears.isConnected; i++) {
        const { rows } = await api('/api/waves-check');
        for (const r of rows) if (!best.get(r.ch)?.signal) best.set(r.ch, r);
        if ([...best.values()].every(r => r.signal)) break;
        await pause(2000);
      }
      const rows = [...best.values()];
      const on = rows.filter(r => r.signal);
      const ul = el('ul', 'meters');
      ul.append(...rows.map(r => el('li', r.signal ? 'sig' : null, `${r.ch} · ${r.name}: ${r.signal ? `${r.db} dBFS` : 'no signal'}`)));
      say(ears, !on.length ? 'Nothing is coming through on channels 8–16. If someone is talking into those mics, Waves or its session isn\'t working.'
        : on.length === rows.length ? 'All of channels 8–16 have signal.'
          : `${on.length} of ${rows.length} channels have signal. A quiet one may just be a mic nobody is using.`, ul);
    } catch (e) { bubble('a', `The Waves checks stopped: ${e.message}`, el('span', 'meta', 'Waves')); }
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
    let p;
    try {
      p = await api('/api/plans', { method: 'POST', body: JSON.stringify({ groups: [...picked], service, waves: $('#waves').checked }) });
    } catch (e) { alert(e.message); return; }
    afterApply = null;
    planFrom('startup', p, 'Start up', `Here's the ${service} start-up plan.`);
  });

  /** A plan built in a panel on Ask: it goes into the conversation, and the panel folds away. */
  function planFrom(panel, p, from, say = `${p.title}: here's the plan. Nothing has changed yet.`) {
    const d = planReply(p, from, say);
    $(`#panel-${panel}`).open = false;
    toNewest(d);
  }

  // Called after a plan is applied (Levels uses it to clear its pending moves).
  let afterApply = null;

  /** Before the shared result card moves on, leave a copy of it in its message (Undo stays in Recently applied). */
  function freezeResult() {
    const rc = $('#result-card');
    if (rc.hidden || !rc.closest('#ask-thread')) return;
    const copy = rc.cloneNode(true);
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    copy.querySelector('.row-btns')?.remove();
    rc.before(copy);
  }
  /** Show a plan where `section` (a section, or a reply in the conversation) has its .plan-anchor. */
  function renderPlan(p, section) {
    freezeResult();
    const card = $('#plan-card');
    const old = card.closest('.bubble');
    if (old && old !== section && !card.hidden) old.append(el('p', 'note', 'Replaced by a newer plan.'));
    plan = p;
    // In the conversation the plan sits inside its reply; "Recently applied" stays where it was.
    // "Recently applied" stays under Start up, where Undo is looked for.
    if (section.classList.contains('bubble')) section.querySelector('.plan-anchor').before(card);
    else section.querySelector('.plan-anchor').before(card, $('#result-card'));
    loadApplied();
    $('#result-card').hidden = true;
    $('#plan-card').hidden = false;
    $('#plan-title').textContent = plan.title;
    const list = $('#plan-list');
    list.replaceChildren();
    if (plan.steps.length) {
      const first = el('div', 'plan-group');
      first.append(el('h3', null, 'Before applying'));
      const ul0 = el('ul');
      for (const st of plan.steps) ul0.append(el('li', null, st.title ? `${st.title}: ${st.detail}` : st.detail));
      first.append(ul0);
      list.append(first);
    }
    for (const [id, label] of [['foh', 'FOH X32'], ['mon', 'Monitor X32']]) {
      const ch = plan.changes.filter(c => c.console === id);
      // A fix or a Levels change touches one console; don't list the other as "already right".
      if (!ch.length && /^(Fix|Levels):|^Restore the |^(Recall scene|Save a scene)|^Ask: (Link|Unlink) channels|^Ask: (Turn on Waves|Load )/.test(plan.title)) continue;
      const g = el('div', 'plan-group');
      const head = `${label}: ${ch.length ? `${ch.length} change${ch.length === 1 ? '' : 's'}` : 'already right'}`;
      const ul = el('ul');
      for (const c of ch) {
        const li = el('li');
        li.append(document.createTextNode(c.what), el('span', null, c.reason));
        ul.append(li);
      }
      const isProc = c => /^\/ch\/\d+\/(preamp|eq|gate|dyn)\/|\/gain$/.test(c.path || '');
      const isOn = c => /\/on$/.test(c.path) && !isProc(c);
      const parts = [];
      const unmuted = ch.filter(c => isOn(c) && c.value).length, muted = ch.filter(c => isOn(c) && !c.value).length, other = ch.length - unmuted - muted;
      if (unmuted) parts.push(`${unmuted} turned on`);
      if (muted) parts.push(`${muted} muted`);
      if (other) parts.push(`${other} ${ch.some(isProc) ? 'setting' : 'level'}${other === 1 ? '' : 's'}`);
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
    $('#confirm-row').hidden = !plan.confirmLive;
    if (plan.confirmText) $('#confirm-text').textContent = plan.confirmText;
    $('#apply-form').confirmLive.checked = false;
    $('#apply-form').confirmLive.required = !!plan.confirmLive;
    $('#apply-msg').textContent = plan.changes.length ? '' : 'Nothing to change: both consoles already match.';
    $('#plan-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('#apply-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (applying || !plan || !plan.changes.length) return;
    const f = ev.target;
    const msg = $('#apply-msg');
    msg.className = 'msg';
    msg.textContent = 'Applying…';
    applying = true; // its own changes mustn't put a waiting fix away
    try {
      const r = await act(`/api/plans/${plan.id}/apply`, { confirmLive: f.confirmLive.checked });
      msg.textContent = '';
      const inThread = !!$('#plan-card').closest('#ask-thread');
      $('#plan-card').hidden = true;
      plan = null;
      if (inThread) {
        freezeResult();
        const d = bubble('a', null, el('div', 'result-anchor'));
        d.querySelector('.result-anchor').before($('#result-card'));
      }
      showResult(r);
      if (inThread) toNewest($('#result-card'));
      if (r.suggest) bubble('a', `That kind of request has now been applied ${r.suggest.times} times. Keep it as a button?`, flowForm(r.suggest, 'startup'), el('span', 'meta', 'Suggestion'));
      loadApplied();
      if (afterApply) afterApply();
      if (r.landed && r.results.some(x => x.action === 'deckPress' && x.button === 'waves')) followWaves();
    } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
    applying = false;
  });

  function showResult(r) {
    $('#result-card').hidden = false;
    const u = $('#result-undo');
    u.hidden = !r.undoId;
    u.onclick = async () => { if (await undo(r.undoId)) u.hidden = true; };
    const failed = r.results.filter(x => !x.landed);
    const sum = $('#result-summary');
    sum.className = 'verdict ' + (failed.length ? 'problem' : 'fine');
    sum.textContent = failed.length
      ? `${r.results.length - failed.length} of ${r.results.length} changes landed. The ones marked Problem didn't: check them on the console.`
      : r.results[0]?.action === 'deckPress' ? 'The button was pressed.' : r.results.length === 1 ? 'The change landed on the console.' : `All ${r.results.length} changes landed on the consoles.`;
    $('#result-list').replaceChildren(...r.results.map(x => stepItem({
      title: x.what,
      status: !x.landed ? 'problem' : x.mismatch ? 'warn' : 'ok',
      detail: !x.landed ? 'The console reported a different value.'
        : x.detail ? x.detail
        : x.action === 'sceneLoad' ? `Recalled. ${x.moved} mute, fader, send, name or colour setting${x.moved === 1 ? '' : 's'} changed; Undo can put those back.`
          : 'Confirmed on the console.'
    })));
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
      const undoneWord = !a.undone ? '' : a.undone.skipped && !a.undone.restored && !a.undone.already ? ' · undo left it alone (changed since)' : ' · undone';
      row.append(el('span', null, `${a.title} · ${a.changes} change${a.changes === 1 ? '' : 's'}${undoneWord}`));
      if (!a.undone) {
        const b = el('button', 'btn', 'Undo');
        b.addEventListener('click', () => undo(a.id));
        row.append(b);
      }
      li.append(row);
      list.append(li);
    }
  }

  /** Undo an applied change. Resolves true once the undo went through. */
  async function undo(id) {
    // The lock is read fresh: Start up (where it's shown) may never have been opened.
    let lock = startup?.lock;
    try { lock = (await api('/api/startup')).lock; } catch { /* offline: use what we had */ }
    const confirmLive = !!lock?.on;
    if (confirmLive && !confirm('The service is on. Have you checked this undo with whoever is at the desk?')) return false;
    try {
      let r;
      try { r = await act(`/api/applied/${id}/undo`, { confirmLive }); } catch (e) {
        if (!e.confirmLink) throw e;
        if (!confirm(`${e.message} Go ahead?`)) return false;
        r = await act(`/api/applied/${id}/undo`, { confirmLive, confirmLink: true });
      }
      const notes = r.results.filter(x => x.action && x.why).map(x => `\n• ${x.why}`).join('');
      const bits = [];
      if (r.restored) bits.push(`${r.restored} put back`);
      if (r.already) bits.push(`${r.already} already back as before`);
      if (r.skipped) bits.push(`${r.skipped} left alone because ${r.skipped === 1 ? 'it was' : 'they were'} changed again since`);
      if (r.failed) bits.push(`${r.failed} didn't land: the desk didn't confirm. Check it at the desk, or try Undo again`);
      const head = r.failed ? 'Undo didn\'t finish.' : r.restored || r.already ? 'Undone.' : 'Nothing was put back.';
      alert(`${head}${bits.length ? ` ${bits.join(', ')}.` : ''}${notes}`);
      loadApplied();
      loadScenes();
      return true;
    } catch (e) { alert(e.message); return false; }
  }

  /* ---------- troubleshooting ---------- */
  let ts = null; // { problems, channels, people, wedges }
  let query = null;
  let tsTimer = null;
  const BADGE = { ok: 'OK', problem: 'Problem', warn: 'Look', check: 'By hand', unknown: '…' };
  // One request, however many places ask for the list at once.
  let tsLoading = null;
  const loadProblems = async () => { ts ??= await (tsLoading ??= api('/api/troubleshoot').finally(() => { tsLoading = null; })); };
  async function loadTroubleshoot() {
    await loadProblems();
    const box = $('#problems');
    box.replaceChildren();
    for (const p of ts.problems) {
      const b = el('button', 'btn' + (query?.problem === p.id ? ' on' : ''), p.title);
      b.addEventListener('click', () => pickProblem(p));
      box.append(b);
    }
  }
  /** Open a problem; `preset` is a query to start from (from the Ask tab). */
  function pickProblem(p, preset) {
    dropTsPlan();
    const ask = $('#ask');
    ask.replaceChildren();
    ask.hidden = !p.asks;
    query = { problem: p.id };
    if (p.asks === 'trace') traceForm(p, preset);
    else if (p.asks) {
      const options = p.asks === 'channel' ? ts.channels.map(c => [c.n, `${c.n} · ${c.name}`])
        : p.asks === 'person' ? ts.people.map(x => [x.id, x.label])
        : p.asks === 'p16' ? ts.p16.map(x => [x.id, x.label, x.group])
        : ts.wedges.map(x => [x.id, x.label]);
      const sel = el('select');
      const words = { channel: ['Channel', 'Which channel?'], person: ['Person', 'Whose in-ear?'], wedge: ['Wedge', 'Which wedge?'], p16: ['P16', 'Which P16, or what is missing?'] }[p.asks];
      sel.setAttribute('aria-label', words[0]);
      const groups = new Map();
      for (const [v, t, g] of options) {
        const o = el('option', null, t);
        o.value = v;
        if (!g) { sel.append(o); continue; }
        if (!groups.has(g)) { const og = document.createElement('optgroup'); og.label = g; groups.set(g, og); sel.append(og); }
        groups.get(g).append(o);
      }
      if (preset?.[p.asks] !== undefined) sel.value = String(preset[p.asks]);
      ask.append(el('span', 'note', words[1]), sel);
      const run = () => { dropTsPlan(); query = { problem: p.id, [p.asks]: sel.value }; runCheck(); };
      sel.addEventListener('change', run);
      run();
    } else runCheck();
    loadTroubleshoot();
  }

  /** "Follow one channel": console, channel and destination. */
  function traceForm(p, preset) {
    const ask = $('#ask');
    const pick = (label, opts) => {
      const sel = el('select');
      sel.setAttribute('aria-label', label);
      for (const [v, t] of opts) { const o = el('option', null, t); o.value = v; sel.append(o); }
      return sel;
    };
    const con = pick('Console', ts.trace.consoles.map(c => [c.id, c.label]));
    const chan = el('select');
    chan.setAttribute('aria-label', 'Channel');
    const dest = el('select');
    dest.setAttribute('aria-label', 'Where it should be heard');
    const fill = () => {
      const keepCh = chan.value;
      const keepDest = dest.value;
      chan.replaceChildren(...ts.channels.map(c => {
        const o = el('option', null, `${c.n} · ${con.value === 'mon' && c.n === 7 ? 'Booth talkback' : c.name}`);
        o.value = c.n;
        return o;
      }));
      dest.replaceChildren(...ts.trace.dests[con.value].map(d => { const o = el('option', null, d.label); o.value = d.id; return o; }));
      if (keepCh) chan.value = keepCh;
      if ([...dest.options].some(o => o.value === keepDest)) dest.value = keepDest;
    };
    if (preset?.console) con.value = preset.console;
    fill();
    if (preset?.channel) chan.value = String(preset.channel);
    if (preset?.dest) dest.value = preset.dest;
    const run = () => { dropTsPlan(); query = { problem: p.id, console: con.value, channel: Number(chan.value), dest: dest.value }; runCheck(); };
    con.addEventListener('change', () => { fill(); run(); });
    chan.addEventListener('change', run);
    dest.addEventListener('change', run);
    ask.append(el('span', 'note', 'Follow'), chan, el('span', 'note', 'on the'), con, el('span', 'note', 'to'), dest);
    run();
  }

  /** Open Something wrong? on a check (from a typed question). */
  async function openCheck(q) {
    openPanel('trouble');
    await loadProblems();
    const p = ts.problems.find(x => x.id === q.problem);
    if (p) pickProblem(p, q);
  }

  async function runCheck() {
    clearInterval(tsTimer);
    await check();
    clearInterval(tsTimer);
    // Keep looking while the panel is open, or while a fix waits in the conversation: it's put away once it isn't needed.
    tsTimer = setInterval(() => {
      if (query && (panelOpen('trouble') || fixWaiting())) { if (!applying) check().catch(() => {}); } else { clearInterval(tsTimer); tsTimer = null; }
    }, 2000);
  }
  async function check() {
    const r = await api('/api/troubleshoot', { method: 'POST', body: JSON.stringify(query) });
    $('#result').hidden = false;
    $('#result-title').textContent = r.title;
    const v = $('#verdict');
    v.textContent = r.verdict;
    v.className = 'verdict' + (r.verdict.startsWith('Found it') ? ' problem' : r.verdict.startsWith('Everything') ? ' fine' : '');
    // Long lists (the hidden-mutes scan) show what needs attention and fold the rest away.
    const fold = r.steps.length > 14;
    const shown = fold ? r.steps.filter(st => st.status !== 'ok') : r.steps;
    const folded = fold ? r.steps.filter(st => st.status === 'ok') : [];
    const wasOpen = $('#steps-ok')?.open;
    $('#steps').replaceChildren(...shown.map(st => {
      const li = el('li');
      li.append(el('span', `badge ${st.status}`, BADGE[st.status]));
      const body = el('div');
      body.append(el('div', 't', st.title), el('div', 'd', st.detail));
      if (st.fix) body.append(el('div', 'f', st.fix));
      li.append(body);
      return li;
    }));
    if (folded.length) {
      const d = el('details');
      d.id = 'steps-ok';
      d.open = !!wasOpen;
      d.append(el('summary', null, `${folded.length} other checks are OK (show them)`));
      const ol = el('ol', 'steps');
      for (const st of folded) {
        const li = el('li');
        li.append(el('span', 'badge ok', BADGE.ok));
        const body = el('div');
        body.append(el('div', 't', st.title), el('div', 'd', st.detail));
        li.append(body);
        ol.append(li);
      }
      d.append(ol);
      const li = el('li', 'folded');
      li.append(d);
      $('#steps').append(li);
    }
    showFixes(r);
  }

  const fixWaiting = () => !$('#plan-card').hidden && !!plan?.title?.startsWith('Fix:') && !!$('#plan-card').closest('#ask-thread');
  function dropTsPlan() {
    lastFixes = '';
    retireFix('This fix was for an earlier check, so it was put away. Nothing was changed.');
  }
  /** A troubleshoot fix still waiting in the conversation goes away once its check changes. */
  function retireFix(note) {
    if (applying || !fixWaiting()) return;
    const card = $('#plan-card');
    card.closest('.bubble').append(el('p', 'note', note));
    card.hidden = true;
    plan = null;
  }

  // The fixes card: console changes the bridge can make (through a plan and the PIN), and the rest by hand.
  let lastFixes = '';
  function showFixes(r) {
    const key = JSON.stringify([r.fixes, r.byHand]);
    if (key === lastFixes) return;
    lastFixes = key;
    const card = $('#ts-fix');
    card.hidden = !r.fixes.length; // with nothing to change on a console, the steps below say it all
    $('#ts-fix-console').hidden = !r.fixes.length;
    $('#ts-fix-hand').hidden = !r.byHand.length;
    $('#ts-fixes').replaceChildren(...r.fixes.map(f => {
      // Each fix can be unticked: a DCA or mute group may be muted on purpose.
      const li = el('li');
      const lab = el('label', 'fix-pick');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.value = `${f.console}|${f.path}`;
      lab.append(cb, document.createTextNode(` ${f.console === 'foh' ? 'FOH X32' : 'Monitor X32'}: ${f.what}`));
      li.append(lab);
      return li;
    }));
    $('#ts-hand').replaceChildren(...r.byHand.map(t => el('li', null, t)));
    $('#ts-fix-msg').textContent = '';
    // Once it's fixed (or the problem changed), a plan built for the old problem goes away.
    if (!r.fixes.length) retireFix('The check no longer finds this problem, so the fix was put away. Nothing was changed.');
  }
  $('#ts-review').addEventListener('click', async () => {
    const msg = $('#ts-fix-msg');
    msg.className = 'msg';
    msg.textContent = '';
    try {
      const only = [...document.querySelectorAll('#ts-fixes input:checked')].map(cb => cb.value);
      const p = await api('/api/plans', { method: 'POST', body: JSON.stringify({ troubleshoot: query, only }) });
      afterApply = () => check();
      planFrom('trouble', p, 'Something wrong?');
    } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
  });

  /* ---------- ask: the conversation ---------- */
  let conversation = null;
  const thread = $('#ask-thread');
  async function loadAskWho() {
    try {
      const { ai } = await api('/api/ask');
      $('#ask-who').textContent = ai.length
        ? `Answers come from ${ai[0]}${ai[1] ? ` (${ai[1]} as backup)` : ''}, and the simple reader when neither can.`
        : 'No AI is set up (Settings), so the simple reader answers: faders, mutes, sends, names, colours, scenes, what is in a mix, and the checks under Something wrong?.';
    } catch { /* offline */ }
  }
  const showEmpty = () => { $('#ask-empty').hidden = !!thread.childElementCount; $('#ask-new').hidden = !thread.childElementCount; };
  const toNewest = node => node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  /** One message: `cls` is "q" (yours) or "a" (a reply); `extra` are elements added under the text. */
  function bubble(cls, text, ...extra) {
    const d = el('div', `bubble ${cls}`);
    if (text) d.append(el('span', 'text', text));
    for (const x of extra) if (x) d.append(x);
    thread.append(d);
    showEmpty();
    toNewest(d);
    return d;
  }
  /** Fill a reply (the "Looking…" placeholder) with its answer. */
  function fillReply(d, text, meta, ...extra) {
    d.className = 'bubble a';
    d.replaceChildren();
    if (text) d.append(el('span', 'text', text));
    for (const x of extra) if (x) d.append(x);
    if (meta) d.append(el('span', 'meta', meta));
    toNewest(d);
    return d;
  }
  /** A reply that carries a plan, with its Apply right there. `from` says what made it. */
  function planReply(p, from, say) {
    const d = bubble('a', say, el('span', 'meta', from));
    d.append(el('div', 'plan-anchor'));
    renderPlan(p, d);
    return d;
  }
  function listsOf(groups) {
    const box = el('div', 'reply-lists');
    for (const [title, items, cls] of groups) {
      if (!items?.length) continue;
      const ul = el('ul', cls);
      for (const t of items) ul.append(el('li', null, t));
      box.append(el('h3', null, title), ul);
    }
    return box.childElementCount ? box : null;
  }
  /** Put the shared plan and result cards back out of the thread before it's cleared. */
  function parkCards() {
    if (!$('#plan-card').closest('#ask-thread') && !$('#result-card').closest('#ask-thread')) return;
    $('#tab-startup .plan-anchor').before($('#plan-card'), $('#result-card'));
    $('#plan-card').hidden = true;
    $('#result-card').hidden = true;
    plan = null;
  }
  // The conversation is kept in this browser tab, so a reload doesn't lose it. Plans aren't kept:
  // a plan is checked against the desks when it's made, so after a reload it's asked for again.
  const KEEP = 'ask-thread';
  function saveThread() {
    const messages = [...thread.querySelectorAll(':scope > .bubble:not(.pending)')].map(b => ({
      who: b.classList.contains('q') ? 'q' : 'a',
      text: b.querySelector(':scope > .text')?.textContent || b.querySelector('.verdict')?.textContent || '',
      meta: b.querySelector(':scope > .meta')?.textContent || undefined,
      // Only a plan still waiting to be applied is worth asking for again.
      hadPlan: (b.contains($('#plan-card')) && !$('#plan-card').hidden) || undefined
    })).filter(m => m.text).slice(-40);
    try { sessionStorage.setItem(KEEP, JSON.stringify({ conversation, messages })); } catch { /* private mode: just don't keep it */ }
  }
  let saveTimer = null;
  new MutationObserver(() => { clearTimeout(saveTimer); saveTimer = setTimeout(saveThread, 300); }).observe(thread, { childList: true, subtree: true });
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEEP) || 'null');
    if (kept?.messages?.length) {
      conversation = kept.conversation || null;
      for (const m of kept.messages) {
        const d = bubble(m.who, m.text, m.meta ? el('span', 'meta', m.meta) : null);
        if (m.hadPlan) d.append(el('p', 'note', 'This plan was not kept after the page reloaded. Ask again to see it.'));
      }
    }
  } catch { /* nothing kept */ }

  document.querySelectorAll('#ask-main .chip').forEach(b => b.addEventListener('click', () => {
    $('#ask-text').value = b.textContent;
    $('#ask-form').requestSubmit();
  }));
  $('#ask-text').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#ask-form').requestSubmit(); }
  });
  $('#ask-new').addEventListener('click', () => {
    conversation = null;
    addTo = null;
    parkCards();
    thread.replaceChildren();
    try { sessionStorage.removeItem(KEEP); } catch { /* fine */ }
    showEmpty();
    $('#ask-text').focus();
  });
  $('#ask-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const submit = f.querySelector('button[type=submit]');
    // Enter while a reply is on its way waits for it: one question at a time.
    if (submit.disabled) return;
    const text = f.text.value.trim();
    if (!text) return;
    f.text.value = '';
    // On a phone or iPad, put the keyboard away so the reply can be seen.
    if (matchMedia('(pointer: coarse)').matches) f.text.blur();
    bubble('q', text);
    const reply = bubble('a pending', 'Looking at the consoles… (this can take up to a minute)');
    submit.disabled = true;
    try {
      const r = await act('/api/ask', { text, conversation });
      const notice = r.notice ? el('span', 'notice', r.notice) : null;
      if (r.kind === 'answer') {
        if (r.by !== 'parser') conversation = r.conversation;
        const bits = [r.by === 'parser' ? 'Simple reader' : r.by];
        if (r.looked) bits.push(`looked at the consoles ${r.looked} time${r.looked === 1 ? '' : 's'}`);
        if (r.replacedPlans) bits.push('only its last plan is shown');
        fillReply(reply, r.answer, bits.join(' · '), notice);
        if (r.plan) { afterApply = null; reply.append(el('div', 'plan-anchor')); renderPlan(r.plan, reply); }
        offerFlow(reply, r.plan);
        return;
      }
      // The simple reader.
      const lists = listsOf([
        ['Understood', r.understood],
        ['Not understood', [...(r.notUnderstood || []), ...(r.refused || []).map(x => `${x.what}: ${x.reason}`)], 'missed'],
        ['Already so', (r.alreadySo || []).map(x => `${x.what}: ${x.reason}`)]
      ]);
      if (r.kind === 'troubleshoot') {
        const open = el('button', 'btn', 'Open the check');
        open.type = 'button';
        open.addEventListener('click', () => openCheck(r.query));
        fillReply(reply, 'That sounds like a problem to check. The check looks at both consoles in signal order.', 'Simple reader', lists, open, notice);
        return;
      }
      const say = r.kind === 'changes' && r.plan ? "Here's the plan. Nothing has changed yet."
        : r.kind === 'changes' ? 'Nothing to change: the consoles already match, or the change was refused.'
        : 'Not sure what to do. Try one of the examples, Something wrong? above, or Levels on the Status page.';
      fillReply(reply, say, 'Simple reader', lists, notice);
      if (r.plan) { afterApply = null; reply.append(el('div', 'plan-anchor')); renderPlan(r.plan, reply); }
      offerFlow(reply, r.plan);
    } catch (err) {
      const what = err instanceof TypeError ? "Couldn't reach the bridge. Check this device is on the church network, then try again." : `${err.message} Try again, or say it another way.`;
      fillReply(reply, what, 'Not sent');
      reply.classList.add('err');
    } finally { submit.disabled = false; }
  });

  /* ---------- flows: saved requests, as buttons ---------- */
  const PANEL_WORD = { startup: 'Start up', trouble: 'Something wrong?', levels: 'Levels (on Status)' };
  let addTo = null; // the panel an Add button was pressed in: the next plan is offered as a button there
  async function loadFlows() {
    let list = [];
    try { ({ flows: list } = await api('/api/flows')); } catch { return; }
    document.querySelectorAll('[data-flows]').forEach(box => {
      const panel = box.dataset.flows;
      const mine = list.filter(f => f.panel === panel);
      const out = box.querySelector('.flow-list');
      out.replaceChildren();
      if (!mine.length) out.append(el('p', 'note', 'Nothing here yet. A button keeps a request you make often, like "Joji\'s ears: more keys", so it gives the same plan every time.'));
      const row = el('div', 'problems');
      for (const f of mine) {
        const b = el('button', 'btn', f.name);
        b.type = 'button';
        b.addEventListener('click', () => (f.ask.length ? askFirst(f, out) : runFlow(f, {})));
        row.append(b);
      }
      const add = el('button', 'btn add-flow', 'Add a button');
      add.type = 'button';
      add.addEventListener('click', () => startAdd(panel));
      row.append(add);
      out.append(row);
      if (!mine.length) return;
      const d = el('details');
      d.append(el('summary', null, 'What they do, rename or remove'));
      const ul = el('ul', 'flow-edit');
      for (const f of mine) {
        const li = el('li');
        const txt = el('div');
        txt.append(el('b', null, f.name), ...f.steps.map(s => el('small', null, s)), ...f.ask.map(q => el('small', null, `Asks: ${q.label}`)));
        const btns = el('div', 'row-btns');
        const edit = (word, go) => { const b = el('button', 'btn', word); b.type = 'button'; b.setAttribute('aria-label', `${word} ${f.name}`); b.addEventListener('click', async () => { try { await go(); loadFlows(); } catch (e) { alert(e.message); } }); btns.append(b); };
        edit('Rename', async () => { const name = prompt('New name for this button', f.name); if (name) await act(`/api/flows/${f.id}/rename`, { name }); });
        edit('Remove', async () => { if (confirm(`Remove the button "${f.name}"? This doesn't change anything on the desks.`)) await act(`/api/flows/${f.id}/retire`); });
        li.append(txt, btns);
        ul.append(li);
      }
      d.append(ul);
      out.append(d);
    });
  }
  /** A button that asks something first: whose in-ear, or which channel. */
  function askFirst(f, out) {
    out.querySelector('.flow-ask')?.remove();
    const form = el('form', 'form flow-ask');
    form.append(el('b', null, f.name));
    for (const q of f.ask) {
      const l = el('label', null, `${q.label} `);
      const s = el('select');
      s.name = q.kind;
      for (const c of q.choices) { const o = el('option', null, c.label); o.value = c.id; s.append(o); }
      s.value = q.was;
      l.append(s);
      form.append(l);
    }
    const go = el('button', 'btn primary', 'Build the plan');
    form.append(go);
    form.addEventListener('submit', e => { e.preventDefault(); runFlow(f, Object.fromEntries(new FormData(form))); });
    out.querySelector('.problems').after(form);
    form.querySelector('select').focus();
  }
  async function runFlow(f, answers) {
    let r;
    try { r = await act(`/api/flows/${f.id}/run`, { answers }); } catch (e) { alert(e.message); return; }
    if (tab !== 'ask') showTab('ask');
    afterApply = null;
    if (r.plan) {
      toNewest(planReply(r.plan, PANEL_WORD[f.panel], `${r.title}: here's the plan. Nothing has changed yet.`));
    } else {
      bubble('a', `${r.title}: nothing to change. The consoles already match, or the change was refused.`, listsOf([['Refused', r.refused.map(x => `${x.what}: ${x.reason}`), 'missed'], ['Already so', r.alreadySo.map(x => `${x.what}: ${x.reason}`)]]), el('span', 'meta', PANEL_WORD[f.panel]));
    }
    for (const id of ['startup', 'trouble']) $(`#panel-${id}`).open = false;
  }
  function startAdd(panel) {
    addTo = panel;
    if (tab !== 'ask') showTab('ask');
    for (const id of ['startup', 'trouble']) $(`#panel-${id}`).open = false;
    bubble('a', `A new button for ${PANEL_WORD[panel]}. Describe what it should do, as you'd ask for it now. You'll see the steps, and nothing is saved or changed until you say so.`, el('span', 'meta', 'New button'));
    $('#ask-text').focus();
  }
  /** The form that saves a request as a button. */
  function flowForm(d, panel) {
    const form = el('form', 'form flow-form');
    form.append(el('b', null, 'Save it as a button'));
    const ul = el('ul');
    for (const s of d.steps) ul.append(el('li', null, s));
    form.append(ul);
    const name = el('input');
    name.maxLength = 40;
    name.required = true;
    name.value = d.name;
    const l1 = el('label', null, 'Name ');
    l1.append(name);
    const where = el('select');
    for (const [id, word] of Object.entries(PANEL_WORD)) { const o = el('option', null, word); o.value = id; where.append(o); }
    where.value = panel;
    const l2 = el('label', null, 'Show it under ');
    l2.append(where);
    form.append(l1, l2);
    const qs = d.questions.map(q => {
      const l = el('label', 'waves-pick');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = q.kind;
      cb.checked = q.kind === 'person';
      l.append(cb, document.createTextNode(` Ask "${q.label}" each time (otherwise always ${q.wasLabel})`));
      form.append(l);
      return cb;
    });
    const msg = el('p', 'msg');
    msg.setAttribute('role', 'status');
    form.append(el('button', 'btn', 'Save the button'), msg);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      msg.className = 'msg';
      try {
        const r = await act('/api/flows', { plan: d.plan, name: name.value, panel: where.value, ask: qs.filter(c => c.checked).map(c => c.value) });
        form.replaceWith(el('p', 'note', `Saved. "${r.name}" is now a button under ${PANEL_WORD[r.panel]}.`));
        loadFlows();
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
    });
    return form;
  }
  /** After an Ask reply: when a button is being added, offer its plan as one. */
  function offerFlow(reply, p) {
    if (!addTo) return;
    if (p?.flow) { reply.append(flowForm(p.flow, addTo)); addTo = null; }
    else if (!p) reply.append(el('p', 'note', 'No plan came out of that, so there is no button to save yet. Try saying it another way. If the desks already match, change one setting first.'));
  }
  loadFlows();

  /* ---------- history ---------- */
  function changeItem(c) {
    const li = el('li');
    const t = new Date(c.time);
    li.append(el('time', null, t.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
    const what = el('div');
    const label = lastStatus?.consoles.find(x => x.id === c.console)?.label || c.console;
    what.append(document.createTextNode(c.event ? `${label}: ${c.what}` : `${label}: ${c.what}, ${c.from} → ${c.to}`));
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
    loadSnapshots();
  }
  const SNAP_WORD = { startup: 'when the bridge started', 'after-service': 'after the service', manual: 'taken by hand', reconnect: 'after a settings change' };
  async function loadSnapshots() {
    const { snapshots, parts } = await api('/api/snapshots');
    const f = $('#restore-form');
    const keep = f.snapshot.value;
    f.snapshot.replaceChildren(...snapshots.slice(0, 60).map(n => {
      const m = n.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-\d+Z_(.+)\.json$/);
      const o = el('option', null, m ? `${new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}, ${SNAP_WORD[m[5]] ?? m[5]}` : n);
      o.value = n;
      return o;
    }));
    if (snapshots.includes(keep)) f.snapshot.value = keep;
    f.querySelector('button').disabled = !snapshots.length;
    if (!snapshots.length) f.snapshot.append(el('option', null, 'None yet: one is taken soon after the bridge starts'));
    const box = $('#restore-parts');
    if (!box.childElementCount) for (const [id, word] of Object.entries(parts)) {
      const l = el('label');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = id;
      cb.checked = id === 'levels';
      l.append(cb, document.createTextNode(word));
      box.append(l);
    }
  }
  $('#restore-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const msg = $('#restore-msg');
    msg.className = 'msg';
    msg.textContent = '';
    try {
      const p = await act('/api/snapshots/plan', { name: f.snapshot.value, console: f.elements.console.value, parts: [...f.querySelectorAll('#restore-parts input:checked')].map(c => c.value) });
      showTab('ask');
      afterApply = null;
      toNewest(planReply(p, 'History', `${p.title}: here's the plan. Nothing has changed yet.`));
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
  });
  $('#take-snapshot').addEventListener('click', async () => {
    try {
      await act('/api/snapshots', { afterService: true });
      loadHistory();
    } catch (e) { alert(e.message); }
  });

  /* ---------- setup ---------- */
  $('#selftest').addEventListener('click', async e => {
    const b = e.currentTarget;
    const msg = $('#selftest-msg');
    b.disabled = true;
    msg.className = 'verdict';
    msg.textContent = 'Checking… (up to half a minute)';
    $('#selftest-list').replaceChildren();
    try {
      const r = await act('/api/selftest');
      msg.className = `verdict ${r.problems ? 'problem' : 'fine'}`;
      msg.textContent = r.problems ? `${r.problems} problem${r.problems === 1 ? '' : 's'} to fix.` : 'No problems found.';
      for (const g of new Set(r.items.map(x => x.group))) {
        const ol = el('ol', 'steps');
        ol.append(...r.items.filter(x => x.group === g).map(stepItem));
        $('#selftest-list').append(el('h3', null, g), ol);
      }
    } catch (err) { msg.className = 'verdict problem'; msg.textContent = err.message; }
    b.disabled = false;
  });
  async function loadSetup() {
    const s = await api('/api/setup');
    const f = $('#setup-form');
    f.foh.value = s.consoles.foh.host || '';
    f.mon.value = s.consoles.mon.host || '';
    f.companionUrl.value = s.companion?.url || '';
    for (const k of ['loadSunday', 'englishEars', 'malayalamEars', 'waves']) f[`b_${k}`].value = s.companion?.buttons?.[k] || '';
    f.emailUser.value = s.email?.user || '';
    f.emailTo.value = (s.email?.to || []).join(', ');
    f.emailPass.value = '';
    f.emailPass.placeholder = s.email?.hasPassword ? 'Saved. Leave blank to keep it' : '16 letters from Google';
    session.hasPin = s.hasTeamPin;
    aiSettings = s.ai;
    renderAi();
    renderSession();
    for (const cid of ['foh', 'mon']) {
      const l = s.safety[cid];
      f[`lock_${cid}`].value = l.phantomLocked.join(', ');
      f[`fmax_${cid}`].value = l.faderMaxDb === 5 ? '' : l.faderMaxDb;
      f[`mmax_${cid}`].value = l.mainMaxDb === 0 ? '' : l.mainMaxDb;
      f[`step_${cid}`].value = l.stepMaxDb === 10 ? '' : l.stepMaxDb;
      $(`#confirm_${cid}`).replaceChildren(...Object.entries(s.confirmKinds).map(([k, label]) => {
        const lab = el('label', 'check');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.name = `confirm_${cid}`;
        cb.value = k;
        cb.checked = l.confirm.includes(k);
        lab.append(cb, document.createTextNode(` ${label}`));
        return lab;
      }));
    }
  }
  // The safety settings from the form; an empty box means "use the built-in limit".
  let aiSettings = null;
  // Step-by-step account setup for each provider, shown under its key box.
  const AI_HOWTO = {
    gemini: {
      url: 'https://aistudio.google.com/apikey',
      steps: [
        'Open aistudio.google.com/apikey and sign in with the church\'s Google account.',
        'The first time, accept the Google AI Studio terms (you may be asked for your country and age).',
        'Press "Create API key". If it asks for a Google Cloud project, pick the one it suggests or let it make one ("Gemini API" is fine).',
        'Copy the key. It starts with AIza. Paste it in the box above.',
        'Leave "Set up billing" alone: without billing the key stays on the free tier and can never be charged.',
        'On the free tier Google may use what is sent to improve its products. The bridge only sends the question and console facts, never PINs.'
      ]
    },
    groq: {
      url: 'https://console.groq.com/keys',
      steps: [
        'Open console.groq.com and sign up (Google sign-in with the church account is easiest; an email link also works).',
        'Go to "API Keys" in the menu and press "Create API Key". Name it "church bridge".',
        'Copy the key straight away: Groq shows it only once. It starts with gsk_. Paste it in the box above.',
        'Don\'t add a payment method: the free plan has per-minute and per-day limits, and over them requests are just refused.',
        'If the key is lost, delete it on the same page and create a new one.'
      ]
    }
  };

  function renderAi() {
    const a = aiSettings;
    const opts = none => [new Option(none, 'none'), ...a.providers.map(p => new Option(p.label, p.id))];
    $('#ai-provider').replaceChildren(...opts('None (simple reader only)'));
    $('#ai-provider').value = a.provider;
    $('#ai-backup').replaceChildren(...opts('No backup'));
    $('#ai-backup').value = a.backup;
    $('#ai-keys').replaceChildren(...a.providers.map(p => {
      const fs = el('fieldset', 'ai-provider');
      fs.append(el('legend', null, p.label));
      const key = el('label', null, 'API key ');
      const ki = el('input');
      Object.assign(ki, { name: `aiKey_${p.id}`, type: 'password', autocomplete: 'off', placeholder: a.hasKey[p.id] ? 'Saved. Leave blank to keep it' : 'Paste the key' });
      key.append(ki);
      const model = el('label', null, 'Model (blank for the default) ');
      const mi = el('input');
      Object.assign(mi, { name: `aiModel_${p.id}`, autocomplete: 'off', placeholder: p.defaultModel, value: a.models?.[p.id] || '' });
      model.append(mi);
      const note = el('p', 'note', `${a.hasKey[p.id] ? 'A key is saved.' : 'No key saved yet.'} Free key: ${p.keyUrl}`);
      const row = el('div', 'ask-row');
      const test = el('button', 'btn', 'Test');
      test.type = 'button';
      test.hidden = !a.hasKey[p.id];
      test.addEventListener('click', () => testAi(p));
      const clear = el('button', 'btn', 'Remove the key');
      clear.type = 'button';
      clear.hidden = !a.hasKey[p.id];
      clear.addEventListener('click', async () => {
        if (!confirm(`Remove the saved ${p.label} key?`)) return;
        try { await act('/api/setup', { ai: { clearKeys: [p.id] } }); loadSetup(); } catch (e) { aiMsg(e.message, true); }
      });
      row.append(test, clear);
      const how = AI_HOWTO[p.id];
      if (how) {
        const d = el('details', 'howto');
        d.append(el('summary', null, `How to get a free ${p.label} key`));
        const ol = el('ol');
        for (const st of how.steps) ol.append(el('li', null, st));
        const link = el('a', null, `Open ${how.url.replace('https://', '')}`);
        Object.assign(link, { href: how.url, target: '_blank', rel: 'noopener noreferrer' });
        d.append(ol, link);
        fs.append(key, model, note, d, row);
      } else fs.append(key, model, note, row);
      return fs;
    }));
  }
  function aiMsg(text, bad) { const m = $('#ai-msg'); m.className = `msg${bad ? ' err' : ' ok'}`; m.textContent = text; }
  async function testAi(p) {
    $('#ai-msg').className = 'msg';
    $('#ai-msg').textContent = `Asking ${p.label}…`;
    try {
      const r = await act('/api/ai/test', { provider: p.id });
      aiMsg(`${r.provider} (${r.model}) answered in ${(r.ms / 1000).toFixed(1)} s.${r.switched ? ` ${r.switched}` : ''}`);
    } catch (e) { aiMsg(e.message, true); }
  }

  function safetyFromForm(f) {
    const num = v => (String(v).trim() === '' ? undefined : Number(String(v).replace('+', '')));
    return Object.fromEntries(['foh', 'mon'].map(cid => [cid, {
      phantomLocked: String(f[`lock_${cid}`].value).split(/[^0-9]+/).filter(Boolean).map(Number),
      faderMaxDb: num(f[`fmax_${cid}`].value),
      mainMaxDb: num(f[`mmax_${cid}`].value),
      stepMaxDb: num(f[`step_${cid}`].value),
      confirm: [...document.querySelectorAll(`input[name=confirm_${cid}]:checked`)].map(cb => cb.value)
    }]));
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
          pins: { team: f.team.value || undefined },
          companion: {
            url: f.companionUrl.value,
            buttons: Object.fromEntries(['loadSunday', 'englishEars', 'malayalamEars', 'waves'].map(k => [k, f[`b_${k}`].value]))
          },
          safety: safetyFromForm(f),
          email: { user: f.emailUser.value, pass: f.emailPass.value || undefined, to: f.emailTo.value },
          ai: {
            provider: f.aiProvider.value,
            backup: f.aiBackup.value,
            models: Object.fromEntries(aiSettings.providers.map(p => [p.id, f[`aiModel_${p.id}`].value])),
            keys: Object.fromEntries(aiSettings.providers.map(p => [p.id, f[`aiKey_${p.id}`].value]))
          },
          currentPin: f.currentPin.value || undefined
        })
      });
      f.team.value = f.currentPin.value = '';
      loadSession();
      msg.className = 'msg ok';
      msg.textContent = r.needsSetup ? 'Saved. Still needed: both addresses and a team PIN.' : 'Saved. Connecting to the consoles…';
      loadSetup();
    } catch (e) {
      msg.className = 'msg err';
      msg.textContent = e.message;
    }
  });

  // Email: a test from Settings, or this week's summary from History. Both need the PIN.
  async function emailAction(url, btn, msg, okText) {
    btn.disabled = true;
    msg.className = 'note';
    msg.textContent = 'Sending…';
    try {
      const r = await act(url);
      msg.className = 'note ok';
      msg.textContent = okText(r);
    } catch (e) {
      msg.className = 'note err';
      msg.textContent = e.message;
    } finally { btn.disabled = false; }
  }
  $('#companion-test').addEventListener('click', async e => {
    const btn = e.currentTarget;
    const m = $('#companion-msg');
    m.className = 'msg';
    m.textContent = 'Asking Companion…';
    btn.disabled = true;
    try {
      const r = await act('/api/companion/test', { url: $('#setup-form').companionUrl.value });
      const names = { loadSunday: 'Load Sunday Scene', englishEars: 'English Ears', malayalamEars: 'Malayalam Ears', waves: 'Waves' };
      const bad = Object.entries(r.buttons || {}).filter(([, b]) => b.ok === false).map(([k, b]) => `${names[k] || k}: ${b.message}`);
      m.className = `msg ${r.ok && !bad.length ? 'ok' : 'err'}`;
      m.textContent = [r.message, ...bad].join(' ');
    } catch (err) { m.className = 'msg err'; m.textContent = err.message; }
    finally { btn.disabled = false; }
  });
  $('#email-test').addEventListener('click', e => emailAction('/api/email/test', e.currentTarget, $('#email-test-msg'), r => `Sent to ${r.to.join(', ')}. Check the inbox (and spam, the first time).`));
  $('#email-summary').addEventListener('click', e => emailAction('/api/email/summary', e.currentTarget, $('#email-sum-msg'), r => `Emailed to ${r.to.join(', ')}.`));

  /* ---------- levels ---------- */
  // Same limits as src/safety/rules.js; the server checks again, these just stop the fader at the limit.
  const MAX_DB = 5;
  let STEP_DB = 10; // from the console's safety settings, sent with each mix
  const faderToDb = f => (!(f > 0) ? -Infinity : f >= 0.5 ? f * 40 - 30 : f >= 0.25 ? f * 80 - 50 : f >= 0.0625 ? f * 160 - 70 : f * 480 - 90);
  const dbToFader = d => {
    if (d === -Infinity || d <= -90) return 0;
    const f = d >= -10 ? (d + 30) / 40 : d >= -30 ? (d + 50) / 80 : d >= -60 ? (d + 70) / 160 : (d + 90) / 480;
    return Math.min(1, Math.max(0, f));
  };
  // Send levels have 161 steps on the X32, faders 1024.
  const stepsOf = path => (/\/level$/.test(path) ? 160 : 1023);
  const dbText = f => {
    const d = faderToDb(f);
    return d === -Infinity ? '-∞' : `${d > 0 ? '+' : ''}${(Math.round(d * 10) / 10).toFixed(1).replace(/\.0$/, '')}`;
  };
  let mixes = null;
  let mixId = null;
  let levelRows = [];
  const pending = new Map(); // path -> { mix, path, value }

  async function loadLevels() {
    try { ({ mixes } = await api('/api/levels')); } catch (e) { $('#levels-msg').textContent = e.message; return; }
    const sel = $('#mix');
    sel.replaceChildren();
    const groups = new Map();
    for (const m of mixes) {
      if (!groups.has(m.group)) { const g = el('optgroup'); g.label = m.group; groups.set(m.group, g); sel.append(g); }
      const o = el('option', null, m.label);
      o.value = m.id;
      groups.get(m.group).append(o);
    }
    if (!mixes.length) { $('#levels-msg').textContent = 'Neither console is connected and read yet.'; $('#strips').replaceChildren(); return; }
    if (!mixes.some(m => m.id === mixId)) mixId = mixes[0].id;
    sel.value = mixId;
    loadStrips();
  }
  $('#mix').addEventListener('change', e => { mixId = e.target.value; loadStrips(); });

  async function loadStrips() {
    const msg = $('#levels-msg');
    let r;
    try {
      r = await api(`/api/levels/${mixId}`);
      if (typeof r.stepMaxDb === 'number') STEP_DB = r.stepMaxDb;
      msg.textContent = '';
    } catch (e) {
      msg.className = 'msg err';
      msg.textContent = e.message;
      $('#strips').replaceChildren();
      return;
    }
    $('#levels-lock').textContent = r.lock.on
      ? `Live-service lock is on (${r.lock.why}). Every change needs a tick to confirm it was checked with whoever is at the desk.`
      : `Live-service lock is off (${r.lock.why}).`;
    levelRows = r.strips;
    renderStrips();
  }

  function renderStrips() {
    const box = $('#strips');
    box.replaceChildren();
    for (const row of levelRows) {
      if (row.section) box.append(el('h3', 'strip-section', row.section));
      box.append(stripEl(row));
    }
    updateBar();
  }

  const onLabel = (kind, v) => (kind === 'send' ? (v ? 'Send on' : 'Send off') : v ? 'Unmuted' : 'Muted');

  function stripEl(row) {
    const d = el('div', 'strip' + (row.master ? ' master' : ''));
    const name = el('span', 'strip-name', row.label);
    const notes = [row.channelMuted && 'channel muted'].filter(Boolean);
    if (notes.length) name.append(el('small', null, notes.join(' · ')));
    const n = stepsOf(row.path);
    const maxF = dbToFader(row.maxDb);
    const range = el('input');
    range.type = 'range';
    range.min = '0';
    range.max = String(maxF);
    range.step = String(1 / n);
    range.setAttribute('aria-label', `${row.label} level`);
    const box = el('input', 'db');
    box.inputMode = 'decimal';
    box.setAttribute('aria-label', `${row.label} in dB`);
    const toggle = el('button', 'btn toggle');
    toggle.type = 'button';
    const reset = el('button', 'btn reset', '↺');
    reset.type = 'button';
    reset.title = 'Back to the console';
    reset.setAttribute('aria-label', `Reset ${row.label}`);
    const hint = el('p', 'hint');
    hint.hidden = true;
    d.append(name, range, box, toggle, reset, hint);

    const cur = row.value ?? 0;
    const curOn = row.on ?? 1;
    const level = () => (pending.has(row.path) ? pending.get(row.path).value : cur);
    const isOn = () => (pending.has(row.onPath) ? pending.get(row.onPath).value : curOn);
    const show = () => {
      const v = level();
      const on = isOn();
      range.value = String(v);
      box.value = dbText(v);
      toggle.textContent = onLabel(row.onKind, on);
      toggle.classList.toggle('off', !on);
      toggle.setAttribute('aria-pressed', String(!on));
      toggle.setAttribute('aria-label', `${row.label}: ${onLabel(row.onKind, on)}`);
      const changed = pending.has(row.path) || pending.has(row.onPath);
      d.classList.toggle('changed', changed);
      reset.style.visibility = changed ? 'visible' : 'hidden';
    };
    const setLevel = v => {
      let note = '';
      let top = maxF;
      if (cur > 0 && faderToDb(cur) > -60) top = Math.min(top, dbToFader(faderToDb(cur) + STEP_DB));
      if (v > top + 1e-9) {
        v = Math.floor(top * n) / n; // round down, so the step stays inside the limit
        note = top < maxF
          ? `Stopped at ${dbText(v)} dB: a level can't go up more than ${STEP_DB} dB at once. Apply this, then raise it again.`
          : `Stopped at ${dbText(maxF)} dB, the limit here.`;
      } else {
        v = Math.round(v * n) / n;
      }
      hint.textContent = note;
      hint.hidden = !note;
      if (Math.abs(v - cur) > 1e-9) pending.set(row.path, { mix: mixId, path: row.path, value: v });
      else pending.delete(row.path);
      show();
      updateBar();
    };
    range.addEventListener('input', () => setLevel(Number(range.value)));
    box.addEventListener('change', () => {
      const t = box.value.trim().replace('−', '-').replace(/\s*db$/i, '');
      if (/^(-?inf|-?∞|off)$/i.test(t)) return setLevel(0);
      const num = Number(t);
      if (t === '' || !Number.isFinite(num)) { show(); return; }
      setLevel(dbToFader(num));
    });
    box.addEventListener('keydown', e => { if (e.key === 'Enter') box.blur(); });
    toggle.addEventListener('click', () => {
      const next = isOn() ? 0 : 1;
      if (next === curOn) pending.delete(row.onPath);
      else pending.set(row.onPath, { mix: mixId, path: row.onPath, value: next });
      show();
      updateBar();
    });
    reset.addEventListener('click', () => { pending.delete(row.path); pending.delete(row.onPath); hint.hidden = true; show(); updateBar(); });
    if (row.value === undefined) range.disabled = box.disabled = true;
    if (row.on === undefined) toggle.disabled = true;
    show();
    return d;
  }

  function updateBar() {
    const n = pending.size;
    $('#levels-bar').hidden = !n;
    const elsewhere = [...pending.values()].filter(p => p.mix !== mixId).length;
    $('#levels-count').textContent = `${n} waiting${elsewhere ? ` (${elsewhere} in other mixes)` : ''}`;
  }

  $('#levels-reset').addEventListener('click', () => { pending.clear(); renderStrips(); });
  $('#levels-review').addEventListener('click', async () => {
    let p;
    try {
      p = await api('/api/plans', { method: 'POST', body: JSON.stringify({ levels: [...pending.values()] }) });
    } catch (e) { alert(e.message); return; }
    afterApply = () => { pending.clear(); loadStrips(); };
    renderPlan(p, $('#tab-levels'));
  });

  // Keep the faders in step with the consoles, but never redraw under someone's finger.
  let stripTimer = null;
  function refreshStripsSoon() {
    clearTimeout(stripTimer);
    stripTimer = setTimeout(() => {
      if (tab === 'status' && !$('#strips').contains(document.activeElement)) loadStrips();
    }, 1500);
  }

  /* ---------- heads-up banner: hidden mutes ---------- */
  let alertsTimer = null;
  let alertsAt = 0;
  async function loadAlerts() {
    try {
      const { alerts } = await api('/api/alerts');
      $('#alerts').hidden = !alerts.length;
      $('#alerts-text').textContent = alerts.length <= 3
        ? `${alerts.join('. ')}.`
        : `${alerts.slice(0, 3).join('. ')}. And ${alerts.length - 3} more.`;
    } catch { /* the banner is a nicety; leave it as it was */ }
  }
  const loadAlertsSoon = () => { clearTimeout(alertsTimer); alertsTimer = setTimeout(loadAlerts, 1000); };
  $('#alerts-open').addEventListener('click', () => openCheck({ problem: 'scan' }));

  /* ---------- live updates ---------- */
  const events = new EventSource('/api/events');
  events.addEventListener('status', e => {
    renderConsoles(JSON.parse(e.data));
    if (tab === 'status') loadChannels();
    // Status arrives often; look for hidden mutes at most every 5 seconds.
    if (Date.now() - alertsAt > 5000) { alertsAt = Date.now(); loadAlerts(); }
  });
  events.addEventListener('logged', e => {
    if (tab === 'status') refreshStripsSoon();
    loadAlertsSoon();
    if (tab !== 'history') return;
    const list = $('#changes');
    if (list.firstChild && list.firstChild.textContent === 'No changes logged yet.') list.replaceChildren();
    list.prepend(changeItem(JSON.parse(e.data)));
  });

  showTab('ask');
  loadAlerts();
})();
