// Going back to a snapshot, and the install-day self-test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRestore, partOf, PARTS } from '../src/restore.js';
import { selfTest } from '../src/selftest.js';
import { checkPlan } from '../src/safety/rules.js';
import { dbToFader } from '../src/x32/law.js';
import { mirroredParams } from '../src/x32/params.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { defaultValue, X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

const values = (cid, more = {}) => ({ ...Object.fromEntries(mirroredParams({ headamps: cid === 'foh' }).map(p => [p.path, defaultValue(p)])), ...CHURCH_PATCH[cid], ...more });
const snapOf = (cid, v) => ({ time: '2026-12-27T19:10:00Z', consoles: { [cid]: { values: v } } });
const at = v => ({ get: p => v[p] });
const ALL = Object.keys(PARTS);

test('only the parts asked for, and never gain, 48V, mute groups, inserts or the talkback', () => {
  for (const p of ['/headamp/003/gain', '/headamp/003/phantom', '/ch/03/preamp/trim', '/config/mute/2', '/ch/03/insert/on', '/-show/prepos/current', '/config/chlink/1-2']) assert.equal(partOf('foh', p), null, p);
  assert.deepEqual(['/ch/03/mix/on', '/ch/03/config/name', '/ch/03/eq/1/g', '/ch/03/config/source'].map(p => partOf('foh', p)), ALL);
  const then = values('mon', { '/ch/07/mix/fader': 0.9, '/ch/08/mix/fader': dbToFader(-20), '/ch/08/config/name': 'Cello', '/ch/08/eq/1/g': 0.6 });
  const r = buildRestore(snapOf('mon', then), 'mon', ['levels'], at(values('mon', { '/ch/08/mix/fader': dbToFader(-10) })));
  assert.deepEqual(r.changes.map(c => c.path), ['/ch/08/mix/fader']);
  assert.equal(buildRestore(snapOf('mon', then), 'mon', ALL, at(values('mon'))).changes.some(c => c.path.startsWith('/ch/07/')), false);
  assert.match(buildRestore(snapOf('mon', then), 'foh', ALL, at({})).error, /wasn't connected/);
});

test('mutes go first and unmutes last; the limits still hold; too many changes is an error', () => {
  const then = values('foh', { '/ch/01/mix/on': 1, '/ch/02/mix/on': 0, '/ch/03/mix/fader': dbToFader(0), '/ch/04/mix/fader': dbToFader(-30), '/ch/05/eq/1/g': 1 });
  const now = values('foh', { '/ch/01/mix/on': 0, '/ch/02/mix/on': 1, '/ch/03/mix/fader': dbToFader(-25), '/ch/04/mix/fader': dbToFader(-5) });
  const r = buildRestore(snapOf('foh', then), 'foh', ALL, at(now));
  assert.equal(r.changes[0].path, '/ch/02/mix/on');
  assert.equal(r.changes.at(-1).path, '/ch/01/mix/on');
  const c = checkPlan(r.changes, (_, p) => now[p]);
  assert.deepEqual(c.refused.map(x => x.path).sort(), ['/ch/03/mix/fader', '/ch/05/eq/1/g']);
  const many = Object.fromEntries(Object.keys(now).filter(p => /\/mix\/\d\d\/on$/.test(p)).map(p => [p, now[p] ? 0 : 1]));
  assert.match(buildRestore(snapOf('foh', { ...then, ...many }), 'foh', ALL, at(now)).error, /too many/);
  const old = Object.fromEntries(Object.entries(then).filter(([p]) => partOf('foh', p) !== 'processing'));
  assert.match(buildRestore(snapOf('foh', old), 'foh', ALL, at(now)).steps[0].detail, /before the bridge kept: EQ/);
});

test('on the simulator: restored, read back and undone; and the self-test reads the desks without changing them', async () => {
  const sims = {};
  const clients = new Map();
  for (const id of ['foh', 'mon']) {
    sims[id] = await new X32Sim({ port: 0, name: id.toUpperCase() }).start();
    for (const [p, v] of Object.entries(CHURCH_PATCH[id])) sims[id].set(p, v);
    clients.set(id, new X32Client({ id, label: id, host: `127.0.0.1:${sims[id].port}`, headamps: id === 'foh', timing: { pace: 0, ping: 200 } }));
  }
  const ready = Promise.all([...clients.values()].map(c => new Promise(r => c.once('filled', r))));
  for (const c of clients.values()) c.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-restore-'));
  const config = { pins: { team: 'x' }, companion: { url: '', buttons: {} }, email: {} };
  const run = more => selfTest({ clients, config, dataDir: dir, lock: { on: false }, now: new Date(), providers: () => [{ id: 'a', label: 'Main AI', test: async () => ({ model: 'm', ms: 900 }) }, { id: 'b', label: 'Backup AI', test: async () => { throw new Error('The key was refused'); } }], mac: async () => [], companion: async () => ({ ok: true, message: 'fine', buttons: { waves: { ok: null } } }), ...more });
  try {
    await ready;
    const foh = clients.get('foh');
    const snap = { time: new Date().toISOString(), consoles: { foh: { values: foh.snapshot() } } };
    for (const [p, v] of [['/ch/05/mix/on', 0], ['/ch/05/config/name', 'Wrong'], ['/ch/05/eq/2/g', 0.6], ['/ch/05/config/source', 9]]) sims.foh.set(p, v);
    await new Promise(r => setTimeout(r, 150));
    const plan = checkPlan(buildRestore(snap, 'foh', ALL, foh).changes, (_, p) => foh.get(p));
    assert.equal(plan.allowed.length, 4, JSON.stringify(plan.refused));
    const applier = new Applier({ clients, dir });
    const done = await applier.apply(plan.allowed, { title: 't', by: 'test' });
    assert.equal(done.landed, true);
    assert.equal(sims.foh.values.get('/ch/05/config/source'), snap.consoles.foh.values['/ch/05/config/source']);
    assert.equal((await applier.undo(done.undoId, 'test')).restored, 4);

    const before = JSON.stringify([...sims.foh.values, ...sims.mon.values]);
    const r = await run();
    assert.equal(JSON.stringify([...sims.foh.values, ...sims.mon.values]), before);
    assert.deepEqual(r.items.filter(x => x.status === 'problem').map(x => x.title), ['Backup AI'], JSON.stringify(r.items, null, 1));
    assert.ok(r.items.some(x => x.title === 'Booth talkback' && x.status === 'ok'));
    assert.ok(!fs.readdirSync(dir).some(n => n.startsWith('.selftest')));
    // The addresses swapped, and a desk switched off.
    const swapped = await run({ clients: new Map([['foh', clients.get('mon')], ['mon', clients.get('foh')]]) });
    assert.ok(swapped.items.some(x => /Swap the two/.test(x.detail)));
    const off = await run({ clients: new Map([['foh', foh], ['mon', { label: 'mon', host: '10.0.0.9', status: 'offline' }]]) });
    assert.match(off.items.find(x => x.group === 'mon').detail, /No answer from 10\.0\.0\.9/);
  } finally { for (const c of clients.values()) c.stop(); await sims.foh.stop(); await sims.mon.stop(); }
});
