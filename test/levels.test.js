import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { quantize, dbToFader } from '../src/x32/law.js';
import { buildLevels, strips, listMixes } from '../src/levels.js';
import { serviceGate, createServer } from '../src/server.js';
import { Applier } from '../src/safety/apply.js';
import { X32Sim } from '../sim/x32-sim.js';
import { X32Client } from '../src/x32/client.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';

const fast = { ping: 200, xremote: 500, offlineAfter: 800, pace: 0, passes: 2 };
const until = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); }
};

test('levels are rounded to steps the console holds', () => {
  assert.equal(quantize('/ch/17/mix/05/level', 0.4777), 76 / 160);
  assert.equal(quantize('/ch/17/mix/fader', 0.5), 512 / 1023);
  assert.equal(quantize('/ch/17/mix/on', 1), 1);
});

const fakeConsole = (over = {}) => {
  const values = new Map(Object.entries(over));
  return { synced: true, get: p => (values.has(p) ? values.get(p) : p.startsWith('/config/buslink') ? 0 : p.endsWith('/on') ? 1 : 0.5) };
};

test('only faders and buttons on the Levels page can be set, and unchanged ones are dropped', () => {
  const consoles = { foh: fakeConsole(), mon: fakeConsole() };
  const r = buildLevels([
    { mix: 'mon-bus-5', path: '/ch/17/mix/05/level', value: dbToFader(-5) },
    { mix: 'mon-bus-5', path: '/ch/07/mix/05/level', value: 0.6 }, // booth talkback on the monitor X32
    { mix: 'foh-ch', path: '/headamp/000/gain', value: 0.6 },
    { mix: 'foh-ch', path: '/ch/08/mix/fader', value: 0.5 }, // already there
    { mix: 'mon-bus-5', path: '/bus/05/mix/fader', value: dbToFader(-3) },
    { mix: 'foh-ch', path: '/ch/17/mix/on', value: 0 },
    { mix: 'mon-bus-5', path: '/ch/18/mix/05/on', value: 0 },
    { mix: 'foh-ch', path: '/ch/18/mix/on', value: 1 } // already on
  ], consoles);
  assert.deepEqual(r.changes.map(c => c.path), ['/ch/17/mix/05/level', '/bus/05/mix/fader', '/ch/17/mix/on', '/ch/18/mix/05/on']);
  assert.equal(r.refused.length, 2);
  assert.equal(r.changes[0].what, 'Red in-ear: 17 · Keys L, -10 dB → -5 dB');
  assert.equal(r.changes[2].what, 'FOH channel faders: 17 · Keys L muted');
  assert.equal(r.changes[3].what, 'Red in-ear: 18 · Keys R send off');
  assert.equal(r.title, 'Levels: Red in-ear, FOH channel faders');
  const mixes = listMixes(consoles);
  assert.equal(mixes.length, 34, 'channel faders plus 16 buses on each board');
  assert.ok(!strips(mixes.find(m => m.id === 'mon-bus-5'), consoles.mon).some(s => s.ch === 7));
  assert.ok(strips(mixes.find(m => m.id === 'foh-ch'), consoles.foh).some(s => s.ch === 7), 'FOH channel 7 (SPD) is offered');
});

test('a stereo-linked bus pair shows once, and its second bus is never written', () => {
  const consoles = { foh: fakeConsole(), mon: fakeConsole({ '/config/buslink/5-6': 1 }) };
  const mixes = listMixes(consoles);
  const pair = mixes.find(m => m.id === 'mon-bus-5');
  assert.equal(pair.label, 'Red in-ear / Green in-ear · Bus 5–6 (stereo)');
  assert.ok(!mixes.some(m => m.id === 'mon-bus-6'));
  assert.equal(mixes.length, 33);
  const r = buildLevels([
    { mix: 'mon-bus-5', path: '/ch/17/mix/06/level', value: 0.6 },
    { mix: 'mon-bus-6', path: '/ch/17/mix/06/level', value: 0.6 }
  ], consoles);
  assert.equal(r.changes.length, 0);
  assert.equal(r.refused.length, 2);
});

test('during a service, up to 3 small changes need a confirmation; more need the override PIN', () => {
  const plan = n => ({ allowed: Array.from({ length: n }, () => ({})), needsOverride: false });
  const gate = (...a) => { const g = serviceGate(...a); return { override: g.override, confirm: g.confirm }; };
  assert.deepEqual(gate(plan(5), false), { override: false, confirm: false });
  assert.deepEqual(gate(plan(3), true), { override: false, confirm: true });
  assert.deepEqual(gate(plan(4), true), { override: true, confirm: false });
  assert.deepEqual(gate({ allowed: [{}], needsOverride: true }, true), { override: true, confirm: false }, 'a non-everyday change in service');
  assert.deepEqual(gate({ allowed: [{}], needsConfirm: true }, false), { override: false, confirm: true }, 'the safety settings ask for a second look');
  assert.match(serviceGate(plan(1), true).confirmText, /service is on/);
});

test('over HTTP: an in-ear level lands on the console, and a small fix in service needs the tick box', async () => {
  const foh = await new X32Sim({ port: 0, name: 'FOH' }).start();
  const mon = await new X32Sim({ port: 0, name: 'MON' }).start();
  const clients = new Map([
    ['foh', new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${foh.port}`, headamps: true, timing: fast })],
    ['mon', new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${mon.port}`, timing: fast })]
  ]);
  for (const c of clients.values()) c.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-levels-'));
  let clock = new Date(2026, 11, 16, 19, 0);
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: 'x' }, mon: { label: 'Monitor X32', host: 'y' } },
    pins: { team: hashPin('1234'), override: hashPin('5678') },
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
    const mixes = await fetch(base + '/api/levels').then(r => r.json());
    assert.equal(mixes.mixes.length, 34);
    const red = await fetch(base + '/api/levels/mon-bus-5').then(r => r.json());
    assert.equal(red.strips.length, 32, '31 channel sends (no booth talkback) plus the master');

    // A value between the console's steps still counts as landed: it is rounded before it is sent.
    let plan = (await post('/api/plans', { levels: [{ mix: 'mon-bus-5', path: '/ch/17/mix/05/level', value: 0.6031 }] })).body;
    assert.equal(plan.needsOverride, false);
    assert.equal(plan.confirmLive, false);
    const ok = await post(`/api/plans/${plan.id}/apply`, { pin: '1234' });
    assert.equal(ok.body.landed, true);
    assert.equal(mon.values.get('/ch/17/mix/05/level'), 96 / 160, '0.6031 is step 96.5 → 96');

    // One PIN: main L/R needs only the team PIN outside a service.
    plan = (await post('/api/plans', { levels: [{ mix: 'foh-ch', path: '/main/st/mix/on', value: 0 }] })).body;
    assert.equal(plan.needsOverride, false);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234' })).status, 200);
    assert.equal(foh.values.get('/main/st/mix/on'), 0);
    plan = (await post('/api/plans', { levels: [{ mix: 'foh-ch', path: '/main/st/mix/on', value: 1 }] })).body;
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234' })).status, 200);

    // Sunday morning: one level is a small fix, so the team PIN plus the tick box is enough.
    clock = new Date(2026, 11, 20, 10, 0);
    plan = (await post('/api/plans', { levels: [{ mix: 'foh-ch', path: '/ch/08/mix/fader', value: dbToFader(-3) }] })).body;
    assert.equal(plan.confirmLive, true);
    assert.equal(plan.needsOverride, false);
    const noTick = await post(`/api/plans/${plan.id}/apply`, { pin: '1234' });
    assert.equal(noTick.status, 403);
    assert.match(noTick.body.error, /tick the box/);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234', confirmLive: true })).status, 200);

    // Four levels in service is more than a small fix.
    plan = (await post('/api/plans', { levels: [8, 9, 10, 12].map(ch => ({ mix: 'foh-ch', path: `/ch/${String(ch).padStart(2, '0')}/mix/fader`, value: dbToFader(-6) })) })).body;
    assert.equal(plan.needsOverride, true);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234', confirmLive: true })).status, 403);

    // Troubleshoot finds a muted main mix and fixes it through a plan (main L/R: override PIN).
    clock = new Date(2026, 11, 16, 19, 0);
    foh.set('/main/st/mix/on', 0);
    await until(() => clients.get('foh').get('/main/st/mix/on') === 0);
    const found = (await post('/api/troubleshoot', { problem: 'room' })).body;
    assert.deepEqual(found.fixes.map(f => f.path), ['/main/st/mix/on']);
    plan = (await post('/api/plans', { troubleshoot: { problem: 'room' } })).body;
    assert.equal(plan.title, 'Fix: Nothing is coming out of the speakers');
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.needsOverride, false);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234' })).status, 200);
    assert.equal(foh.values.get('/main/st/mix/on'), 1);
    const again = await post('/api/plans', { troubleshoot: { problem: 'room' } });
    assert.equal(again.status, 409, 'nothing left to fix');

    // The scan: a muted DCA in use and a mute group. Unticking one leaves it alone.
    foh.set('/ch/13/grp/dca', 0b10);
    foh.set('/dca/2/on', 0);
    foh.set('/ch/20/grp/mute', 0b1);
    foh.set('/config/mute/1', 1);
    await until(() => clients.get('foh').get('/config/mute/1') === 1 && clients.get('foh').get('/dca/2/on') === 0);
    const alerts = await fetch(base + '/api/alerts').then(r => r.json());
    assert.deepEqual(alerts.alerts, ['FOH X32: DCA 2 is muted', 'FOH X32: Mute group 1 is on, muting Ch 20']);
    plan = (await post('/api/plans', { troubleshoot: { problem: 'scan' }, only: ['foh|/dca/2/on', 'foh|/ch/01/mix/on'] })).body;
    assert.deepEqual(plan.changes.map(c => c.path), ['/dca/2/on'], 'only ticked fixes, and only real ones');
    assert.equal(plan.needsOverride, false, 'one PIN: DCAs need only the team PIN');
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234' })).status, 200);
    assert.equal(foh.values.get('/dca/2/on'), 1);
    assert.equal(foh.values.get('/config/mute/1'), 1, 'the unticked mute group is left on');
    plan = (await post('/api/plans', { troubleshoot: { problem: 'scan' }, only: ['foh|/config/mute/1'] })).body;
    assert.equal(plan.needsOverride, false, 'a mute group outside a service needs only the team PIN');
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234' })).status, 200);
    assert.equal(foh.values.get('/config/mute/1'), 0);

    // DCAs are on the Levels page too.
    const fohCh = await fetch(base + '/api/levels/foh-ch').then(r => r.json());
    assert.equal(fohCh.strips.filter(s => /^\/dca\//.test(s.path)).length, 8);
  } finally {
    server.close();
    for (const c of clients.values()) c.stop();
    await foh.stop();
    await mon.stop();
  }
});
