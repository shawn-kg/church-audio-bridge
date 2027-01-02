import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { check, checkPlan } from '../src/safety/rules.js';
import { buildSetup } from '../src/setups.js';
import { Applier } from '../src/safety/apply.js';
import { X32Sim } from '../sim/x32-sim.js';
import { X32Client } from '../src/x32/client.js';
import { History } from '../src/history.js';
import { createServer } from '../src/server.js';
import { hashPin } from '../src/config.js';
import { dbToFader, quantize } from '../src/x32/law.js';
import { findCard } from '../src/mac.js';
import { parseLocation } from '../src/companion.js';

const fast = { ping: 200, xremote: 500, offlineAfter: 800, pace: 0, passes: 2 };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-p3-'));
const until = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); }
};

test('rules: allowed settings pass, everything else is refused', () => {
  assert.equal(check({ console: 'foh', path: '/ch/13/mix/on', value: 0 }).ok, true);
  assert.equal(check({ console: 'mon', path: '/ch/13/mix/05/level', value: dbToFader(0) }).ok, true);
  // Gain on FOH's own inputs is allowed within limits (test/processing.test.js); stage boxes and unread values aren't.
  assert.match(check({ console: 'foh', path: '/headamp/040/gain', value: 0.6 }).reason, /isn't on the list/);
  assert.match(check({ console: 'foh', path: '/headamp/012/gain', value: 0.6 }).reason, /hasn't been read/);
  // Names and colours (phase 4.6), within what the X32 holds.
  assert.equal(check({ console: 'foh', path: '/ch/13/config/name', value: 'Choir' }).ok, true);
  assert.match(check({ console: 'foh', path: '/ch/13/config/name', value: 'A name too long' }).reason, /12 plain characters/);
  assert.equal(check({ console: 'foh', path: '/dca/3/config/color', value: 2 }).ok, true);
  assert.match(check({ console: 'foh', path: '/ch/13/config/color', value: 16 }).reason, /16/);
  assert.match(check({ console: 'foh', path: '/fxrtn/01/config/name', value: 'x' }).reason, /isn't on the list/);
  assert.match(check({ console: 'foh', path: '/ch/13/mix/fader', value: dbToFader(8) }).reason, /limit/);
  assert.match(check({ console: 'foh', path: '/ch/13/mix/fader', value: dbToFader(0) }, { current: dbToFader(-20) }).reason, /20 dB at once/);
  assert.match(check({ console: 'foh', path: '/ch/13/mix/on', value: 2 }).reason, /0 or 1/);
  const main = check({ console: 'foh', path: '/main/st/mix/on', value: 0 });
  assert.equal(main.ok, true);
  assert.equal('needsOverride' in main, false, 'one PIN: no override');
  const plan = checkPlan([{ console: 'foh', path: '/ch/01/mix/on', value: 1 }, { console: 'foh', path: '/headamp/012/gain', value: 0.6 }], () => undefined);
  assert.equal(plan.allowed.length, 1);
  assert.equal(plan.refused.length, 1);
  // 48V is proposed only by Troubleshoot.
  assert.equal(check({ console: 'foh', path: '/headamp/000/phantom', value: 1 }).ok, true);
  assert.equal(check({ console: 'foh', path: '/headamp/040/phantom', value: 1 }).ok, true, 'a stage box preamp (AES50 A)');
  assert.match(check({ console: 'foh', path: '/headamp/128/phantom', value: 1 }).reason, /isn't on the list/);
  // Bringing a silent fader back isn't a "raise", so the 10 dB limit doesn't apply.
  assert.equal(check({ console: 'foh', path: '/ch/13/mix/fader', value: dbToFader(0) }, { current: dbToFader(-70) }).ok, true);
});

test('setup builder: unmutes what was picked, mutes the rest, and leaves the booth talkback alone', () => {
  const state = new Map();
  const fake = { get: p => (state.has(p) ? state.get(p) : 1) };
  const s = buildSetup({ groups: ['keys', 'red'], service: 'Malayalam', waves: true }, { foh: fake, mon: fake });
  const foh = s.changes.filter(c => c.console === 'foh');
  const mon = s.changes.filter(c => c.console === 'mon');
  // Everything starts on, so only mutes are proposed: 32 channels minus keys (2) and Red (1), plus Aux In 5-6.
  assert.equal(foh.length, 29 + 2);
  assert.ok(foh.every(c => c.value === 0));
  assert.ok(!foh.some(c => c.path === '/ch/17/mix/on'));
  assert.ok(!mon.some(c => c.path === '/ch/07/mix/on'), 'monitor channel 7 is the booth talkback');
  assert.equal(mon.length, 28);
  assert.deepEqual(s.steps.map(x => x.action), ['loadSunday', 'malayalamEars', 'waves']);
  assert.equal(s.title, 'Start up: Red vocal, Keys');
  assert.ok(s.changes.some(c => c.path === '/ch/11/mix/on'), 'Wireless 4 is muted');
});

test('apply writes, confirms on the console, logs as the bridge, and undo puts it back', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  const client = new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${sim.port}`, timing: fast });
  const clients = new Map([['foh', client]]);
  const changes = [];
  client.on('change', c => changes.push(c));
  client.start();
  try {
    await until(() => client.synced);
    const applier = new Applier({ clients, dir: tmp() });
    const plan = checkPlan([
      { console: 'foh', path: '/ch/13/mix/on', value: 0, what: 'Red muted' },
      { console: 'foh', path: '/ch/17/mix/fader', value: dbToFader(-5), what: 'Keys L fader' }
    ], (c, p) => client.get(p));
    const r = await applier.apply(plan.allowed, { title: 'test', by: 'team PIN' });
    assert.equal(r.landed, true);
    assert.equal(sim.values.get('/ch/13/mix/on'), 0);
    assert.ok(Math.abs(sim.values.get('/ch/17/mix/fader') - quantize('/ch/17/mix/fader', dbToFader(-5))) < 1e-6, 'rounded to one of the 1024 fader steps (OSC sends 32-bit floats)');
    assert.ok(changes.find(c => c.path === '/ch/13/mix/on')?.source.startsWith('bridge'));

    // Someone moves the keys fader on the desk afterwards: undo leaves it alone.
    sim.set('/ch/17/mix/fader', 0.6);
    await until(() => Math.abs(client.get('/ch/17/mix/fader') - 0.6) < 1e-6);
    const u = await applier.undo(r.undoId, 'team PIN');
    assert.equal(u.results.find(x => x.path === '/ch/13/mix/on').status, 'restored');
    assert.equal(u.results.find(x => x.path === '/ch/17/mix/fader').status, 'skipped');
    assert.equal(sim.values.get('/ch/13/mix/on'), 1);
    assert.equal(sim.values.get('/ch/17/mix/fader'), 0.6);
    await assert.rejects(applier.undo(r.undoId, 'team PIN'), /already undone/);
  } finally {
    client.stop();
    await sim.stop();
  }
});

test("undo asks the desk what it holds, so a stale copy (the rename seen at church) doesn't block it", async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  const client = new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${sim.port}`, timing: fast });
  client.start();
  try {
    await until(() => client.synced);
    const applier = new Applier({ clients: new Map([['foh', client]]), dir: tmp() });
    const plan = checkPlan([{ console: 'foh', path: '/ch/13/config/name', value: 'Alexa', what: 'Ch 13 name' }], (c, p) => client.get(p));
    const r = await applier.apply(plan.allowed, { title: 'rename', by: 'team PIN' });
    assert.equal(r.landed, true);
    // As at church: the desk has the new name but the bridge's copy still holds the old one.
    client.values.set('/ch/13/config/name', 'Ch 13');
    const u = await applier.undo(r.undoId, 'team PIN');
    assert.equal(u.results[0].status, 'restored');
    assert.equal(sim.values.get('/ch/13/config/name'), 'Ch 13');
    assert.deepEqual([u.restored, u.skipped, u.failed, u.undone], [1, 0, 0, true]);
    assert.equal(applier.recent()[0].undone.restored, 1);
  } finally {
    client.stop();
    await sim.stop();
  }
});

test('over HTTP: a plan needs the team PIN, and the override PIN when the service lock is on', async () => {
  const foh = await new X32Sim({ port: 0, name: 'FOH' }).start();
  const mon = await new X32Sim({ port: 0, name: 'MON' }).start();
  const clients = new Map([
    ['foh', new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${foh.port}`, headamps: true, timing: fast })],
    ['mon', new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${mon.port}`, timing: fast })]
  ]);
  for (const c of clients.values()) c.start();
  const dir = tmp();
  let clock = new Date(2026, 11, 16, 19, 0); // a Wednesday evening: no lock
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: 'x' }, mon: { label: 'Monitor X32', host: 'y' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } }
  };
  const server = createServer({
    config, dataDir: dir, clients, history: new History({ dir }), applier: new Applier({ clients, dir }),
    takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), now: () => clock
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    await until(() => [...clients.values()].every(c => c.synced));
    let plan = (await post('/api/plans', { groups: ['pastor'], service: 'English' })).body;
    assert.ok(plan.changes.length > 0);
    assert.equal(plan.confirmLive, false);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '0000' })).status, 403);
    const ok = await post(`/api/plans/${plan.id}/apply`, { pin: '1234' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.landed, true);
    assert.equal(foh.values.get('/ch/13/mix/on'), 0, 'Red muted on FOH');
    assert.equal(foh.values.get('/ch/08/mix/on'), 1, 'pastor mic stays on');
    assert.equal(mon.values.get('/ch/07/mix/on'), 1, 'booth talkback untouched');

    // Sunday morning: the lock is on, so a whole Start up needs the tick box too (one PIN).
    clock = new Date(2026, 11, 20, 10, 0);
    plan = (await post('/api/plans', { groups: ['pastor', 'keys'], service: 'English' })).body;
    assert.equal(plan.confirmLive, true);
    const locked = await post(`/api/plans/${plan.id}/apply`, { pin: '1234' });
    assert.equal(locked.status, 403);
    assert.match(locked.body.error, /whoever is at the desk/);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234', confirmLive: true })).status, 200);
    assert.equal(foh.values.get('/ch/17/mix/on'), 1, 'keys unmuted');

    const applied = await fetch(base + '/api/applied').then(r => r.json());
    assert.equal(applied.applied.length, 2);
  } finally {
    server.close();
    for (const c of clients.values()) c.stop();
    await foh.stop();
    await mon.stop();
  }
});

test('Mac and Companion helpers', () => {
  const prof = JSON.stringify({ SPAudioDataType: [{ _items: [{ _name: 'MacBook Speakers' }, { _name: 'X-USB', coreaudio_device_srate: 48000 }] }] });
  assert.deepEqual(findCard(prof), { name: 'X-USB', sampleRate: 48000 });
  assert.equal(findCard(JSON.stringify({ SPAudioDataType: [] })), null);
  assert.deepEqual(parseLocation('1/0/2'), { page: 1, row: 0, column: 2 });
  assert.equal(parseLocation('1-0-2'), null);
});
