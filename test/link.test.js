// Linking two channels: the checks, applying it, and undoing it, against the simulator.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkPlan } from '../src/safety/rules.js';
import { planLink, checkLink } from '../src/link.js';
import { Applier } from '../src/safety/apply.js';
import { EventEmitter } from 'node:events';
import { createServer } from '../src/server.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';
import { X32Sim } from '../sim/x32-sim.js';
import { X32Client } from '../src/x32/client.js';

const fast = { ping: 200, xremote: 500, offlineAfter: 5000, pace: 0, passes: 3 };
const until = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); }
};
const PREFS = { hadly: 1, eq: 1, dyn: 1, fdrmute: 1 };
const desk = (over = {}) => {
  const v = {
    '/ch/13/config/name': 'Alexa', '/ch/14/config/name': 'Matt', '/ch/17/config/name': 'Keys L', '/ch/18/config/name': 'Keys R',
    ...Object.fromEntries(Object.entries(PREFS).map(([k, x]) => [`/config/linkcfg/${k}`, x])), ...over
  };
  return { status: 'online', get: p => (p in v ? v[p] : p.startsWith('/config/chlink/') || p.endsWith('/phantom') ? 0 : undefined) };
};
const link = (c, chs, on = 1, cid = 'foh') => planLink(c, cid, chs, on);

test('the plan names what is overwritten, from the desk\'s own preferences', () => {
  const r = link(desk(), [18, 17]);
  assert.equal(r.change.ch, 17);
  assert.match(r.change.what, /link Keys L \+ Keys R \(17-18\)/);
  assert.match(r.change.what, /Keys R will be overwritten to match Keys L: preamp gain.*EQ.*gate and compressor.*fader, mute and sends/);
  assert.ok(r.warnings.some(w => /monitor desk/.test(w)), 'FOH gain reaches the monitor desk');
  assert.ok(!r.warnings.some(w => /different sources/.test(w)));
  assert.ok(link(desk(), [13, 14]).warnings.some(w => /different sources/.test(w)));
  const noEq = link(desk({ '/config/linkcfg/eq': 0, '/config/linkcfg/hadly': 0 }), [17, 18]);
  assert.doesNotMatch(noEq.change.what, /EQ|preamp/);
  assert.equal(noEq.warnings.length, 0);
  assert.match(link(desk(), [17, 18], 1, 'mon').change.what, /trim/);
});

test('what can\'t be linked is refused with the reason', () => {
  assert.match(link(desk(), [14, 15]).refused, /neighbours/);
  assert.match(link(desk(), [13, 15]).refused, /neighbours/);
  assert.match(link(desk(), [7, 8], 1, 'mon').refused, /booth talkback/);
  assert.ok(link(desk(), [7, 8]).change, 'FOH 7-8 is fine');
  assert.match(link(desk({ '/config/linkcfg/dyn': undefined }), [17, 18]).refused, /preferences/);
  assert.match(link(desk({ '/headamp/017/phantom': 1 }), [17, 18]).refused, /48V/);
  assert.match(link(desk({ '/config/chlink/17-18': 1 }), [17, 18]).same, /already linked/);
  assert.match(link(desk(), [17, 18], 0).same, /aren't linked/);
});

test('rules: linking needs the tick, stands alone, and is checked again at Apply', () => {
  const cur = c => (cid, p) => c.get(p);
  const { change } = link(desk(), [17, 18]);
  let r = checkPlan([change], cur(desk()));
  assert.equal(r.needsConfirm, true);
  assert.match(r.allowed[0].confirmText, /replaces Keys R's own settings/);
  assert.match(checkPlan([change], cur(desk({ '/config/linkcfg/eq': 0 }))).refused[0].reason, /preferences changed/);
  r = checkPlan([change, { console: 'foh', path: '/ch/01/mix/on', value: 0 }], cur(desk()));
  assert.match(r.refused[0].reason, /on its own/);
  const un = link(desk({ '/config/chlink/17-18': 1 }), [17, 18], 0).change;
  assert.equal(checkPlan([un], cur(desk({ '/config/chlink/17-18': 1 }))).needsConfirm, false);
  assert.equal(checkLink({ console: 'foh', ch: 16, on: 1, prefs: PREFS }, desk().get).ok, false);
  // Linked at the desk itself, 8 would move 7, the booth talkback.
  r = checkPlan([{ console: 'mon', path: '/ch/08/mix/on', value: 0 }], cur(desk({ '/config/chlink/7-8': 1 })));
  assert.match(r.refused[0].reason, /booth talkback/);
  // The plain address stays off the list.
  assert.equal(checkPlan([{ console: 'foh', path: '/config/chlink/17-18', value: 1 }], cur(desk())).refused.length, 1);
});

/** A simulated FOH desk with different settings on 17 and 18, and an applier. */
async function rig(t) {
  const sim = await new X32Sim({ port: 0 }).start();
  sim.set('/ch/17/config/name', 'Keys L');
  sim.set('/ch/18/config/name', 'Keys R');
  sim.set('/ch/18/eq/2/g', 0.25);
  sim.set('/ch/18/dyn/ratio', 7);
  sim.set('/headamp/017/gain', 0.25);
  sim.set('/ch/18/mix/fader', 0.5);
  sim.set('/ch/17/eq/2/g', 0.75);
  const client = new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${sim.port}`, headamps: true, timing: fast });
  client.start();
  const applier = new Applier({ clients: new Map([['foh', client]]), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-link-')) });
  t.after(async () => { client.stop(); await sim.stop(); });
  await until(() => client.synced);
  const go = on => applier.apply([planLink(client, 'foh', [17, 18], on).change], { title: 'Link', by: 'test' });
  return { sim, client, applier, go };
}
const R = { eq: '/ch/18/eq/2/g', ratio: '/ch/18/dyn/ratio', gain: '/headamp/017/gain', fader: '/ch/18/mix/fader' };

// Each has its own simulated desk, so they run side by side.
describe('against a simulated desk', { concurrency: true }, () => {
  test('linking copies, reports it, and Undo puts everything back', async t => {
    const { sim, client, applier, go } = await rig(t);
    const r = await go(1);
    assert.equal(r.landed, true);
    assert.equal(sim.values.get(R.eq), 0.75);
    assert.equal(r.results[0].what, 'FOH X32: link Keys L + Keys R (17-18)');
    assert.match(r.results[0].detail, /Keys R now matches Keys L.*4 settings changed/);
    assert.equal(client.get('/config/chlink/17-18'), 1);
    assert.equal(applier.undoNeeds(r.undoId), null);
    const u = await applier.undo(r.undoId, 'test');
    assert.equal(u.undone, true);
    assert.equal(sim.values.get('/config/chlink/17-18'), 0);
    assert.deepEqual(Object.values(R).map(p => sim.values.get(p)), [0.25, 7, 0.25, 0.5]);
    assert.equal(sim.values.get('/ch/17/eq/2/g'), 0.75, 'the left side was never changed');
  });

  test('Undo leaves later changes alone and names them; 48V and inserts are never written', async t => {
    const { sim, applier, go } = await rig(t);
    const r = await go(1);
    sim.set(R.eq, 0.6); // linked, so both sides move
    sim.set('/headamp/017/phantom', 1);
    sim.received.length = 0;
    const u = await applier.undo(r.undoId, 'test');
    assert.equal(sim.values.get(R.eq), 0.6);
    assert.equal(sim.values.get(R.fader), 0.5);
    assert.equal(u.skipped, 3, 'EQ on both sides, and the 48V');
    const notes = u.results.map(x => x.why).join(' ');
    assert.match(notes, /EQ/);
    assert.match(notes, /48V/);
    assert.equal(sim.received.some(m => m.args && /phantom|insert|source/.test(m.address)), false);
  });

  test('nothing is sent when the preferences changed at the desk or a setting can\'t be read', async t => {
    const { sim, client, applier, go } = await rig(t);
    const { change } = planLink(client, 'foh', [17, 18], 1);
    sim.values.set('/config/linkcfg/eq', 0); // the report was lost: the bridge's copy is old
    await assert.rejects(applier.apply([change], { title: 'x', by: 't' }), /preferences.*Nothing was changed/);
    sim.values.set('/config/linkcfg/eq', 1);
    client.values.set('/config/linkcfg/eq', 1);
    sim.types.delete('/ch/18/eq/3/q');
    client.linkTiming = { readMs: 60, settleMs: 20 };
    await assert.rejects(go(1), /couldn't read.*Nothing was changed/i);
    assert.equal(sim.values.get('/config/chlink/17-18'), 0);
    assert.equal(applier.recent().length, 0, 'a refused link leaves no entry to undo');
  });

  test('a link that copies nothing says the channels don\'t match', async t => {
    const { sim, client, go } = await rig(t);
    sim.copyOnLink = false;
    client.linkTiming = { settleMs: 20 };
    const r = await go(1);
    assert.equal(r.landed, true);
    assert.equal(r.results[0].mismatch, true);
    assert.match(r.results[0].detail, /don't match/);
  });

  test('an interrupted Undo finishes on the second try', async t => {
    const { sim, client, applier, go } = await rig(t);
    const r = await go(1);
    client.linkTiming = { readMs: 60, settleMs: 20 };
    const set = sim.set.bind(sim);
    sim.set = (p, v, from) => { if (!(from && p === R.eq)) set(p, v, from); }; // the desk misses one write
    const first = await applier.undo(r.undoId, 'test');
    assert.equal(first.undone, false);
    assert.equal(first.failed, 1);
    sim.set = set;
    assert.equal((await applier.undo(r.undoId, 'test')).undone, true);
    assert.equal(sim.values.get(R.eq), 0.25);
  });

  test('unlinking keeps both as they are; undoing it links again and asks first', async t => {
    const { sim, applier, go } = await rig(t);
    await go(1);
    const r = await go(0);
    assert.equal(sim.values.get('/config/chlink/17-18'), 0);
    assert.equal(sim.values.get(R.eq), 0.75);
    assert.match(applier.undoNeeds(r.undoId), /link.*again/);
    const u = await applier.undo(r.undoId, 'test');
    assert.equal(u.undone, true);
    assert.equal(sim.values.get('/config/chlink/17-18'), 1);
  });

  test('over HTTP: Ask makes the plan, the tick is needed, and undoing an unlink asks first', async t => {
    const { sim, client, applier } = await rig(t);
    const dir = applier.dir;
    const server = createServer({
      config: { port: 0, consoles: {}, pins: { team: hashPin('1234') }, companion: { url: '', buttons: {} }, ai: { models: {}, keys: {} } },
      dataDir: dir, clients: new Map([['foh', client], ['mon', { status: 'offline', get: () => undefined }]]), history: new History({ dir }), applier,
      takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), now: () => new Date(2026, 11, 16, 19, 0)
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const post = (p, body) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234', ...body }) }).then(async r => ({ status: r.status, body: await r.json() }));
    let a = (await post('/api/ask', { text: 'link the keys' })).body;
    assert.equal(a.plan.confirmLive, true);
    assert.match(a.plan.confirmText, /I know this plan replaces Keys R's own settings/);
    assert.equal((await post(`/api/plans/${a.plan.id}/apply`, {})).status, 403);
    assert.equal((await post(`/api/plans/${a.plan.id}/apply`, { confirmLive: true })).body.landed, true);
    a = (await post('/api/ask', { text: 'link the keys' })).body;
    assert.equal(a.plan, null);
    assert.match(a.alreadySo[0].what, /already linked/);
    a = (await post('/api/ask', { text: 'link channels 13 and 15' })).body;
    assert.match(a.refused[0].reason, /neighbours/);
    a = (await post('/api/ask', { text: 'unlink the keys' })).body;
    const un = (await post(`/api/plans/${a.plan.id}/apply`, {})).body;
    const asked = await post(`/api/applied/${un.undoId}/undo`, {});
    assert.equal(asked.status, 409);
    assert.equal(asked.body.confirmLink, true);
    assert.equal(sim.values.get('/config/chlink/17-18'), 0);
    assert.equal((await post(`/api/applied/${un.undoId}/undo`, { confirmLink: true })).body.undone, true);
    assert.equal(sim.values.get('/config/chlink/17-18'), 1);
  });
});

test('the simple reader: which two channels, and on which desk', async () => {
  const { parse } = await import('../src/ai/parse.js');
  const got = (s, names) => { const r = parse(s, { names }); return r.kind === 'link' ? [r.console, r.channels, r.on] : r.notUnderstood[0]; };
  assert.deepEqual(got('Link 17 and 18'), ['foh', [17, 18], 1]);
  assert.deepEqual(got('please link the keys'), ['foh', [17, 18], 1]);
  assert.deepEqual(got('unlink the keys on the monitor desk'), ['mon', [17, 18], 0]);
  assert.deepEqual(got('link channels 13 and 15'), ['foh', [13, 15], 1], 'refused later, with the reason');
  assert.deepEqual(got('link channel 18'), ['foh', [17, 18], 1]);
  assert.deepEqual(got('link vox a and vox b', [['vox a', [3], 'Vox A'], ['vox b', [4], 'Vox B']]), ['foh', [3, 4], 1]);
  assert.match(got('link bus 5 and 6'), /Only input channels/);
  assert.match(got('link the drums'), /Which two channels/);
  assert.match(got('link the keys on both'), /One desk at a time/);
  assert.match(got('link 33 and 34'), /1 to 32/);
});

test('the tool proposes, refuses and says when it is already so; a linked channel says its partner moves', async () => {
  const { runTool } = await import('../src/ai/tools.js');
  const run = (c, name, input) => {
    let made = null;
    const r = runTool(name, input, { consoles: { foh: c, mon: c }, propose: s => (made = { id: 'x', ...s }) });
    return { ...r, made };
  };
  const ask = (c, channels, action = 'link') => run(c, 'propose_link', { console: 'foh', channels, action });
  const ok = ask(desk(), [13, 14]);
  assert.equal(ok.made.changes[0].action, 'chLink');
  assert.match(ok.made.steps[0].detail, /different sources/);
  assert.match(ask(desk(), [13, 15]).result.refused[0].reason, /neighbours/);
  assert.match(ask(desk({ '/config/chlink/17-18': 1 }), [17, 18]).result.already_so[0].what, /already linked/);
  const linked = desk({ '/config/chlink/17-18': 1, '/ch/18/mix/on': 1 });
  const mute = run(linked, 'propose_changes', { title: 't', changes: [{ console: 'foh', target: 'ch/18', setting: 'mute', reason: 'r' }] });
  assert.match(mute.made.changes[0].what, /linked: channel 17 moves with it/);
});

test('Levels shows a linked pair of channels once', async () => {
  const { listMixes, strips } = await import('../src/levels.js');
  const rows = over => { const c = { ...desk(over), synced: true }; return strips(listMixes({ foh: c }).find(m => m.id === 'foh-ch'), c).map(r => r.label); };
  const l = rows({ '/config/chlink/17-18': 1 });
  assert.ok(l.includes('17-18 · Keys L / Keys R'));
  assert.ok(!l.includes('18 · Keys R'));
  assert.ok(rows({ '/config/chlink/17-18': 1, '/config/linkcfg/fdrmute': 0 }).includes('18 · Keys R'), 'faders that move separately stay separate');
});
