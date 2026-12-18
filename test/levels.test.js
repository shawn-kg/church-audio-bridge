import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { quantize, dbToFader } from '../src/x32/law.js';
import { buildLevels, strips, mixOf } from '../src/levels.js';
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

test('only faders on the Levels page can be set, and unchanged ones are dropped', () => {
  const values = new Map();
  const fake = { get: p => values.get(p) ?? (p.endsWith('/on') ? 1 : 0.5) };
  const consoles = { foh: fake, mon: fake };
  const r = buildLevels([
    { mix: 'red', path: '/ch/17/mix/05/level', value: dbToFader(-5) },
    { mix: 'red', path: '/ch/07/mix/05/level', value: 0.6 }, // booth talkback on the monitor X32
    { mix: 'foh', path: '/headamp/000/gain', value: 0.6 },
    { mix: 'foh', path: '/ch/08/mix/fader', value: 0.5 }, // already there
    { mix: 'red', path: '/bus/05/mix/fader', value: dbToFader(-3) }
  ], consoles);
  assert.deepEqual(r.changes.map(c => c.path), ['/ch/17/mix/05/level', '/bus/05/mix/fader']);
  assert.equal(r.refused.length, 2);
  assert.match(r.changes[0].what, /^Red in-ear: 17 · Keys L, -10 dB → -5 dB$/);
  assert.equal(r.title, 'Levels: Red in-ear');
  assert.ok(!strips(mixOf('red'), fake).some(s => s.ch === 7));
  assert.ok(strips(mixOf('foh'), fake).some(s => s.ch === 7), 'FOH channel 7 (SPD) is offered');
});

test('during a service, up to 3 small changes need a confirmation; more need the override PIN', () => {
  const plan = n => ({ allowed: Array.from({ length: n }, () => ({})), needsOverride: false });
  assert.deepEqual(serviceGate(plan(5), false), { override: false, confirm: false });
  assert.deepEqual(serviceGate(plan(3), true), { override: false, confirm: true });
  assert.deepEqual(serviceGate(plan(4), true), { override: true, confirm: false });
  assert.deepEqual(serviceGate({ allowed: [{}], needsOverride: true }, false), { override: true, confirm: false });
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
    assert.equal(mixes.mixes.length, 8);
    const red = await fetch(base + '/api/levels/red').then(r => r.json());
    assert.equal(red.strips.length, 32, '31 channel sends (no booth talkback) plus the master');

    // A value between the console's steps still counts as landed: it is rounded before it is sent.
    let plan = (await post('/api/plans', { levels: [{ mix: 'red', path: '/ch/17/mix/05/level', value: 0.6031 }] })).body;
    assert.equal(plan.needsOverride, false);
    assert.equal(plan.confirmLive, false);
    const ok = await post(`/api/plans/${plan.id}/apply`, { pin: '1234' });
    assert.equal(ok.body.landed, true);
    assert.equal(mon.values.get('/ch/17/mix/05/level'), 96 / 160, '0.6031 is step 96.5 → 96');

    // Sunday morning: one level is a small fix, so the team PIN plus the tick box is enough.
    clock = new Date(2026, 11, 20, 10, 0);
    plan = (await post('/api/plans', { levels: [{ mix: 'foh', path: '/ch/08/mix/fader', value: dbToFader(-3) }] })).body;
    assert.equal(plan.confirmLive, true);
    assert.equal(plan.needsOverride, false);
    const noTick = await post(`/api/plans/${plan.id}/apply`, { pin: '1234' });
    assert.equal(noTick.status, 403);
    assert.match(noTick.body.error, /tick the box/);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234', confirmLive: true })).status, 200);

    // Four levels in service is more than a small fix.
    plan = (await post('/api/plans', { levels: [8, 9, 10, 12].map(ch => ({ mix: 'foh', path: `/ch/${String(ch).padStart(2, '0')}/mix/fader`, value: dbToFader(-6) })) })).body;
    assert.equal(plan.needsOverride, true);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234', confirmLive: true })).status, 403);
  } finally {
    server.close();
    for (const c of clients.values()) c.stop();
    await foh.stop();
    await mon.stop();
  }
});
