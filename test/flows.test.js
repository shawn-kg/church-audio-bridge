// Flows: what a saved request asks, when it's suggested, and the whole round over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Flows, questionsFor, withAnswers, signature, stepWords } from '../src/flows.js';
import { IN_EARS } from '../src/knowledge/setup.js';
import { parse } from '../src/ai/parse.js';
import { createServer } from '../src/server.js';
import { hashPin } from '../src/config.js';
import { History } from '../src/history.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

const src = text => ({ tool: 'propose_changes', input: parse(text).input });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-flows-'));

test('a request for one person asks whose in-ear; the answer moves every part of it', () => {
  const s = src("In Joji's ears: keys up 3");
  const q = questionsFor(s).find(x => x.kind === 'person');
  assert.equal(q.was, 'joji');
  const other = Object.keys(IN_EARS).find(p => p !== 'joji');
  const r = withAnswers({ name: 'More keys', ...s, ask: [q] }, { person: other });
  assert.ok(r.input.changes.length && r.input.changes.every(c => c.bus === IN_EARS[other].bus), JSON.stringify(r.input));
  assert.ok(s.input.changes.every(c => c.bus === IN_EARS.joji.bus), 'the saved request stays as it was');
  assert.match(r.title, /^More keys \(/);
  assert.equal(withAnswers({ name: 'x', ...s, ask: [q] }, { person: 'nobody' }).error, 'Whose in-ear?');
  assert.deepEqual(questionsFor(src('mute channel 8')).map(x => x.kind), ['channel']);
  assert.deepEqual(questionsFor(src('rename channel 8 to Cello')), []);
  assert.ok(stepWords(s).every(x => /Monitor X32: channel \d+ to bus \d+, send level up 3 dB/.test(x)), stepWords(s).join());
});

test('the same kind of request counts whoever it is for; one-offs never do', () => {
  assert.equal(signature(src("In Joji's ears: keys up 3")), signature(src("In Red's ears: keys down 1")));
  assert.notEqual(signature(src("In Joji's ears: keys up 3")), signature(src("In Joji's ears: bass up 3")));
  assert.equal(signature(src('rename channel 8 to Cello')), null);
  const dir = tmp();
  const f = new Flows(dir);
  const s = src('mute channel 8');
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(() => f.applied(s)), [0, 0, 3, 0, 0, 6]);
  f.add({ name: 'Quiet', panel: 'startup', source: s, ask: [] });
  // Counts and buttons survive a restart, and a request that has a button isn't suggested again.
  const g = new Flows(dir);
  assert.equal(g.list()[0].name, 'Quiet');
  assert.deepEqual([7, 8, 9].map(() => g.applied(s)), [0, 0, 0]);
  fs.writeFileSync(path.join(dir, 'flows.json'), '{broken');
  assert.deepEqual(new Flows(dir).list(), []);
  assert.ok(fs.readdirSync(dir).some(n => n.includes('unreadable')), 'a broken file is kept');
});

test('over HTTP: suggested after three, saved with the PIN, run for someone else, renamed and removed', async () => {
  const foh = await new X32Sim({ port: 0, name: 'FOH' }).start();
  const mon = await new X32Sim({ port: 0, name: 'MON' }).start();
  for (const [p, v] of Object.entries(CHURCH_PATCH.mon)) mon.set(p, v);
  const fast = { ping: 200, xremote: 500, offlineAfter: 3000, pace: 0, passes: 2 };
  const clients = new Map([['foh', new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${foh.port}`, headamps: true, timing: fast })], ['mon', new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${mon.port}`, timing: fast })]]);
  const ready = Promise.all([...clients.values()].map(c => new Promise(r => c.once('synced', r))));
  for (const c of clients.values()) c.start();
  const dir = tmp();
  const config = { port: 0, consoles: { foh: { label: 'FOH X32', host: 'x' }, mon: { label: 'Monitor X32', host: 'y' } }, pins: { team: hashPin('1234') }, companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } } };
  const server = createServer({ config, dataDir: dir, clients, history: new History({ dir }), applier: new Applier({ clients, dir }), takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), now: () => new Date(2026, 11, 16, 19, 0) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234', ...body }) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    await ready;
    let last;
    for (const text of ['mute channel 8', 'unmute channel 8', 'mute channel 8', 'mute channel 8']) {
      if (text === 'mute channel 8') foh.set('/ch/08/mix/on', 1);
      await new Promise(r => setTimeout(r, 60));
      const a = await post('/api/ask', { text });
      assert.ok(a.body.plan?.flow, JSON.stringify(a.body));
      last = await post(`/api/plans/${a.body.plan.id}/apply`);
      assert.equal(last.body.landed, true, JSON.stringify(last.body));
    }
    assert.equal(last.body.suggest.times, 3);
    const save = { plan: last.body.suggest.plan, name: 'Quiet channel', panel: 'startup', ask: ['channel'] };
    assert.equal((await post('/api/flows', { ...save, pin: '0000' })).status, 403);
    assert.equal((await post('/api/flows', { ...save, name: ' ' })).status, 400);
    assert.equal((await post('/api/flows', { ...save, panel: 'toString' })).status, 400);
    const made = await post('/api/flows', save);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal((await post('/api/flows', save)).status, 409);
    const id = made.body.id;
    assert.match((await post(`/api/flows/${id}/run`)).body.error, /Which channel/);
    const run = await post(`/api/flows/${id}/run`, { answers: { channel: 9 } });
    assert.match(run.body.plan.changes[0].path, /^\/ch\/09\/mix\/on$/);
    assert.equal(run.body.plan.title, 'Quiet channel (channel 9)');
    assert.equal(run.body.plan.flow, undefined, "a button's own plan isn't offered as a button");
    assert.equal(foh.values.get('/ch/09/mix/on'), 1, 'running a button only builds a plan');
    assert.equal((await post(`/api/flows/${id}/rename`, { name: 'Hush' })).status, 200);
    assert.equal((await (await fetch(`${base}/api/flows`)).json()).flows[0].name, 'Hush');
    await post(`/api/flows/${id}/retire`);
    assert.equal((await (await fetch(`${base}/api/flows`)).json()).flows.length, 0);
    assert.equal((await post(`/api/flows/${id}/run`)).status, 404);
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
    for (const c of clients.values()) c.stop();
    await foh.stop(); await mon.stop();
  }
});
