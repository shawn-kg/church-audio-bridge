// Phase 4.6: names, colours and scenes, end to end against the simulator over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createServer } from '../src/server.js';
import { Applier } from '../src/safety/apply.js';
import { X32Sim } from '../sim/x32-sim.js';
import { X32Client } from '../src/x32/client.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';
import { checkPlan } from '../src/safety/rules.js';
import { sceneChanges } from '../src/scenes.js';

const fast = { ping: 200, xremote: 500, offlineAfter: 800, pace: 0, passes: 2 };
const until = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); }
};

test('rules: a recall always needs the tick; overwriting needs a backup first; a backup only goes into an empty slot', () => {
  const vals = { '/-show/showfile/scene/003/hasdata': 1, '/-show/showfile/scene/003/name': 'Sunday' };
  const fake = { get: p => (p in vals ? vals[p] : p.startsWith('/-show/showfile/scene/') && p.endsWith('/hasdata') ? 0 : undefined) };
  const cur = (cid, p) => fake.get(p);
  let r = checkPlan([{ console: 'foh', action: 'sceneLoad', slot: 3, what: 'x' }], cur);
  assert.equal(r.allowed.length, 1);
  assert.equal(r.needsConfirm, true);
  r = checkPlan([{ console: 'foh', action: 'sceneLoad', slot: 4, what: 'x' }], cur);
  assert.match(r.refused[0].reason, /empty/);
  r = checkPlan([{ console: 'foh', action: 'sceneSave', slot: 3, name: 'New', note: '' }], cur);
  assert.match(r.refused[0].reason, /backup|back/i);
  r = checkPlan([{ console: 'foh', action: 'sceneCopy', slot: 3, to: 3 }], cur);
  assert.equal(r.allowed.length, 0);
  // sceneChanges builds the backup into the highest empty slot, then the save.
  const sc = sceneChanges(fake, 'foh', { action: 'save', slot: 3, name: 'Sunday v2' }, { now: new Date(2026, 11, 18) });
  assert.deepEqual(sc.changes.map(c => [c.action, c.slot, c.to]), [['sceneCopy', 3, 99], ['sceneSave', 3, undefined]]);
  assert.equal(sc.changes[1].note, 'Saved by the bridge 2026-12-18');
  r = checkPlan(sc.changes, cur);
  assert.equal(r.refused.length, 0, JSON.stringify(r.refused));
  assert.equal(checkPlan([{ console: 'foh', path: '/ch/05/config/name', value: 'Thirteen char' }], cur).refused.length, 1);
  assert.equal(checkPlan([{ console: 'foh', path: '/ch/05/config/color', value: 16 }], cur).refused.length, 1);
  assert.equal(checkPlan([{ console: 'mon', path: '/ch/07/config/name', value: 'Booth' }], cur).refused.length, 1);
});

test('over HTTP: names, colours, saving over a scene with a backup, recalling, and Undo', async () => {
  const foh = await new X32Sim({ port: 0, name: 'FOH' }).start();
  const mon = await new X32Sim({ port: 0, name: 'MON' }).start();
  foh.set('/ch/05/mix/fader', 0.5);
  foh.saveScene(1, 'Sunday', 'English service');
  foh.set('/ch/05/mix/fader', 0.75);
  mon.saveScene(1, 'Sunday ears');
  const clients = new Map([
    ['foh', new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${foh.port}`, headamps: true, timing: fast })],
    ['mon', new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${mon.port}`, timing: fast })]
  ]);
  for (const c of clients.values()) c.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-scenes-'));
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: 'x' }, mon: { label: 'Monitor X32', host: 'y' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } },
    ai: { provider: 'gemini', backup: 'groq', models: {}, keys: {} }
  };
  const history = new History({ dir });
  const server = createServer({
    config, dataDir: dir, clients, history, applier: new Applier({ clients, dir }),
    takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), now: () => new Date(2026, 11, 16, 19, 0)
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    await until(() => [...clients.values()].every(c => c.synced));

    // The scene list.
    const list = await fetch(base + '/api/scenes').then(r => r.json());
    assert.deepEqual(list.foh.scenes, [{ slot: 1, name: 'Sunday', notes: 'English service' }]);
    assert.equal(list.mon.read, true);

    // A name and a colour typed in the Ask box (the simple reader: no AI keys saved).
    let a = (await post('/api/ask', { pin: '1234', text: 'rename channel 5 to Choir' })).body;
    assert.equal(a.kind, 'changes');
    assert.match(a.plan.changes[0].what, /"Ch 5" → "Choir"/);
    assert.equal((await post(`/api/plans/${a.plan.id}/apply`, { pin: '1234' })).body.landed, true);
    assert.equal(foh.values.get('/ch/05/config/name'), 'Choir');
    a = (await post('/api/ask', { pin: '1234', text: 'make the keys blue' })).body;
    assert.equal(a.plan.changes.length, 2);
    const blue = (await post(`/api/plans/${a.plan.id}/apply`, { pin: '1234' })).body;
    assert.equal(foh.values.get('/ch/17/config/color'), 4);
    await post(`/api/applied/${blue.undoId}/undo`, { pin: '1234' });
    assert.equal(foh.values.get('/ch/17/config/color'), 0, 'Undo puts the colour back');
    a = (await post('/api/ask', { pin: '1234', text: 'rename channel 7 on the monitor x32 to Booth' })).body;
    assert.equal(a.plan, null);
    assert.match(a.refused.map(r => r.reason).join(' '), /booth talkback/);

    // Save over "Sunday": a backup to slot 99 first, the tick box, then the save.
    let plan = (await post('/api/scenes/plan', { console: 'foh', action: 'save', slot: 1, name: 'Sunday v2' })).body;
    assert.deepEqual(plan.changes.map(c => c.action), ['sceneCopy', 'sceneSave']);
    assert.equal(plan.confirmLive, true);
    assert.match(plan.confirmText, /overwrites a scene/);
    assert.equal((await post(`/api/plans/${plan.id}/apply`, { pin: '1234' })).status, 403);
    const saved = (await post(`/api/plans/${plan.id}/apply`, { pin: '1234', confirmLive: true })).body;
    assert.equal(saved.landed, true, JSON.stringify(saved.results));
    assert.equal(foh.values.get('/-show/showfile/scene/099/name'), 'Sunday');
    assert.equal(foh.values.get('/-show/showfile/scene/001/name'), 'Sunday v2');
    assert.equal(foh.scenes.get(1).get('/ch/05/config/name'), 'Choir', 'the new scene holds the console as it is now');

    // Undo copies the backup back.
    let undo = (await post(`/api/applied/${saved.undoId}/undo`, { pin: '1234' })).body;
    assert.deepEqual(undo.results.map(x => x.status), ['restored', 'kept']);
    assert.equal(foh.values.get('/-show/showfile/scene/001/name'), 'Sunday');

    // Recall "Sunday" by name from the Ask box: the fader and the name go back to the scene's.
    a = (await post('/api/ask', { pin: '1234', text: 'recall the sunday scene' })).body;
    assert.equal(a.kind, 'unknown', 'two scenes match');
    assert.match(a.notUnderstood[0], /^Which "sunday"\? FOH X32 scene 1 "Sunday"; FOH X32 scene 99 "Sunday"/);
    a = (await post('/api/ask', { pin: '1234', text: 'recall scene 1 on the foh' })).body;
    assert.equal(a.plan.changes[0].action, 'sceneLoad');
    assert.equal(a.plan.confirmLive, true);
    assert.match(a.plan.confirmText, /recalls a whole scene: Undo only puts back/);
    const seen = [];
    clients.get('foh').on('change', e => seen.push(e));
    const recalled = (await post(`/api/plans/${a.plan.id}/apply`, { pin: '1234', confirmLive: true })).body;
    assert.equal(recalled.landed, true, JSON.stringify(recalled.results));
    assert.ok(recalled.results[0].moved >= 2);
    await until(() => clients.get('foh').get('/ch/05/mix/fader') === 0.5);
    assert.equal(clients.get('foh').get('/ch/05/config/name'), 'Ch 5');
    assert.ok(seen.some(e => e.path === '/ch/05/mix/fader' && e.source === 'scene 1 recalled by the bridge'), 'the history says who');

    // Undo after a recall puts back the fader and the name, and says what it can't.
    undo = (await post(`/api/applied/${recalled.undoId}/undo`, { pin: '1234' })).body;
    assert.equal(foh.values.get('/ch/05/mix/fader'), 0.75);
    assert.equal(foh.values.get('/ch/05/config/name'), 'Choir');
    assert.match(undo.results.at(-1).why, /can't be undone by the bridge/);

    // Both desks from one sentence: one plan, one tick, one Apply.
    a = (await post('/api/ask', { pin: '1234', text: 'recall scene 1 on both desks' })).body;
    assert.deepEqual(a.plan.changes.map(c => [c.console, c.action, c.slot]), [['foh', 'sceneLoad', 1], ['mon', 'sceneLoad', 1]]);
    const both = (await post(`/api/plans/${a.plan.id}/apply`, { pin: '1234', confirmLive: true })).body;
    assert.equal(both.landed, true, JSON.stringify(both.results));
    assert.equal(foh.values.get('/-show/prepos/current'), 1);
    assert.equal(mon.values.get('/-show/prepos/current'), 1);
    // Different scenes by name on each desk; an exact name wins over "Morning Malayalam".
    foh.saveScene(5, 'Morning');
    foh.saveScene(6, 'Morning Malayalam');
    mon.saveScene(2, 'English Ears');
    await until(() => clients.get('foh').get('/-show/showfile/scene/006/hasdata') === 1 && clients.get('mon').get('/-show/showfile/scene/002/hasdata') === 1);
    a = (await post('/api/ask', { pin: '1234', text: 'load the Morning scene on FOH and English Ears on the monitor console' })).body;
    assert.deepEqual(a.understood, ['Recall FOH X32 scene 5 "Morning"', 'Recall monitor X32 scene 2 "English Ears"']);
    assert.deepEqual(a.plan.changes.map(c => [c.console, c.slot]), [['foh', 5], ['mon', 2]]);
    a = (await post('/api/ask', { pin: '1234', text: 'change channel 13s name on both to Choir' })).body;
    assert.deepEqual(a.plan.changes.map(c => [c.console, c.path, c.value]), [['foh', '/ch/13/config/name', 'Choir'], ['mon', '/ch/13/config/name', 'Choir']]);
    a = (await post('/api/ask', { pin: '1234', text: 'name channel 12 Choir on both consoles' })).body;
    assert.deepEqual(a.plan.changes.map(c => c.console), ['foh', 'mon']);
  } finally {
    server.close();
    for (const c of clients.values()) c.stop();
    await foh.stop();
    await mon.stop();
  }
});
