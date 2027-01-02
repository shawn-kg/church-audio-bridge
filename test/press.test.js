// Stream Deck buttons pressed from the page: always confirmed, lock respected, and in the history.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createServer } from '../src/server.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';
import { openSuperRack } from '../src/mac.js';
import { parse } from '../src/ai/parse.js';
import { Applier } from '../src/safety/apply.js';
import { checkPlan } from '../src/safety/rules.js';

test('a Stream Deck press needs a yes, a second one during the service, and is logged', async () => {
  const pressed = [];
  const deck = http.createServer((req, res) => { pressed.push(req.url); res.writeHead(req.url.includes('/1/0/1/') ? 200 : 204); res.end(); });
  await new Promise(r => deck.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-press-'));
  const history = new History({ dir });
  const tags = [];
  const desk = id => ({ tagChanges: s => tags.push([id, s]), untag: s => tags.push([id, 'untag', s]) });
  let now = new Date(2026, 11, 30, 12, 0);
  const server = createServer({
    config: { port: 0, consoles: {}, pins: { team: hashPin('1234') }, companion: { url: `http://127.0.0.1:${deck.address().port}`, buttons: { loadSunday: '1/0/1', englishEars: '1/0/9', malayalamEars: '', waves: '' } } },
    dataDir: dir, clients: new Map([['foh', desk('foh')], ['mon', desk('mon')]]), history, applier: {}, takeSnapshot() {}, restartClients() {}, events: new EventEmitter(), now: () => now
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/companion/press`, { method: 'POST', body: JSON.stringify({ pin: '1234', ...body }) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const first = await post({ action: 'loadSunday' });
    assert.deepEqual([first.status, first.body.confirmPress, first.body.live], [409, true, false]);
    assert.match(first.body.error, /names, levels, EQ, effects and routing.*can't undo/);
    assert.equal(pressed.length, 0, 'nothing pressed yet');

    now = new Date(2027, 0, 3, 10, 0); // Sunday, in the lock
    const live = await post({ action: 'loadSunday', confirm: true });
    assert.deepEqual([live.status, live.body.live], [409, true]);
    assert.match(live.body.error, /service is on/);
    assert.equal(pressed.length, 0);

    assert.equal((await post({ action: 'loadSunday', confirm: true, confirmLive: true })).status, 200);
    assert.equal(pressed.length, 1);
    const [line] = history.recent();
    assert.match(line.what, /"Load Sunday Scene" pressed/);
    assert.match(line.source, /bridge page/);
    assert.match(tags[0][1], /right after "Load Sunday Scene" was pressed/);

    // A press that finds no button is neither logged nor blamed for later changes.
    assert.equal((await post({ action: 'englishEars', confirm: true, confirmLive: true })).status, 502);
    assert.equal(history.recent().length, 1);
    assert.equal(tags.at(-1)[1], 'untag');
    assert.equal((await post({ action: 'toString', confirm: true })).status, 400);
  } finally { server.close(); server.closeAllConnections(); deck.close(); deck.closeAllConnections(); }
});

test('the simple reader knows Waves on, and says what it can\'t do about Waves off', () => {
  for (const t of ['Turn on Waves', 'turn waves on please', 'Waves on', 'start SuperRack', 'can you turn on the waves?']) assert.equal(parse(t).button, 'waves', t);
  assert.match(parse('turn off waves').notUnderstood[0], /not off/);
  assert.notEqual(parse('mute the keys').kind, 'button');
});

test('a button is a plan on its own, always with the tick', () => {
  const c = { console: 'foh', action: 'deckPress', button: 'waves' };
  const r = checkPlan([c], () => undefined);
  assert.equal(r.needsConfirm, true);
  assert.match(r.allowed[0].confirmText, /can't undo/);
  assert.match(checkPlan([c, { console: 'foh', path: '/ch/01/mix/on', value: 0 }], () => 1).refused[0].reason, /on its own/);
  assert.equal(checkPlan([{ ...c, button: 'constructor' }], () => undefined).allowed.length, 0);
});

test('"turn on Waves" in Ask: a plan, pressed only on Apply, with no undo record', async () => {
  const pressed = [];
  const deck = http.createServer((req, res) => { pressed.push(req.url); res.writeHead(200); res.end('ok'); });
  await new Promise(r => deck.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-waves-'));
  const clients = new Map([['foh', { status: 'online', synced: true, get: () => undefined, tagChanges() {} }]]);
  const applier = new Applier({ clients, dir });
  const buttons = { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' };
  let open = false;
  let opens = false;
  let tries = 0;
  const server = createServer({
    macChecks: async () => [{ title: 'SuperRack Performer is open', status: open ? 'ok' : 'problem', closed: !open, detail: open ? 'It is running.' : "SuperRack Performer isn't running." }],
    openSuperRack: async () => { tries++; return opens; },
    config: { port: 0, consoles: {}, pins: { team: hashPin('1234') }, ai: { provider: 'none', backup: 'none', models: {}, keys: {} }, companion: { url: `http://127.0.0.1:${deck.address().port}`, buttons } },
    dataDir: dir, clients, history: new History({ dir }), applier, takeSnapshot() {}, restartClients() {}, events: new EventEmitter(), now: () => new Date(2026, 11, 30, 12, 0)
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const post = (p, body) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', body: JSON.stringify({ pin: '1234', ...body }) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const unset = await post('/api/ask', { text: 'turn on waves' });
    assert.match(JSON.stringify(unset.body), /isn't set up in Settings/);
    buttons.waves = '1/0/4';
    const { body } = await post('/api/ask', { text: 'turn on waves' });
    assert.equal(body.plan.changes[0].button, 'waves');
    assert.equal(body.plan.confirmLive, true);
    assert.equal(pressed.length, 0);
    assert.equal((await post(`/api/plans/${body.plan.id}/apply`, {})).status, 403, 'needs the tick');
    const shut = await post(`/api/plans/${body.plan.id}/apply`, { confirmLive: true });
    assert.equal(shut.status, 409);
    assert.match(shut.body.error, /would go silent\. SuperRack Performer isn't running/);
    assert.equal(pressed.length, 0, 'never pressed with SuperRack closed');
    assert.match((await post('/api/companion/press', { action: 'waves', confirm: true })).body.error, /would go silent/);
    assert.equal(pressed.length, 0);
    opens = true;
    const opening = await post(`/api/plans/${body.plan.id}/apply`, { confirmLive: true });
    assert.equal(opening.status, 409);
    assert.match(opening.body.error, /is opening it.*hasn't been pressed.*apply again/);
    assert.deepEqual([tries, pressed.length], [3, 0], 'opening it never presses in the same go');
    open = true; // the same plan still applies
    const done = await post(`/api/plans/${body.plan.id}/apply`, { confirmLive: true });
    assert.deepEqual([done.status, done.body.landed, done.body.undoId], [200, true, null]);
    assert.deepEqual(pressed, ['/api/location/1/0/4/press']);
    assert.equal(tries, 3, 'not opened again once it is running');
    assert.equal(applier.recent().length, 0);
    assert.equal((await post('/api/plans', { button: 'waves' })).body.title, 'Ask: Turn on Waves');
  } finally { server.close(); server.closeAllConnections(); deck.close(); deck.closeAllConnections(); }
});

test('SuperRack is opened by name, on a Mac only, and a failure is not taken for success', async () => {
  const ran = [];
  const exec = out => async (cmd, args) => { ran.push([cmd, ...args]); return out; };
  assert.equal(await openSuperRack({ platform: 'darwin', exec: exec('') }), true);
  assert.equal(await openSuperRack({ platform: 'darwin', exec: exec(null) }), false);
  assert.equal(await openSuperRack({ platform: 'linux', exec: exec('') }), false);
  assert.deepEqual(ran, Array(2).fill(['open', '-a', 'SuperRack Performer']));
});
