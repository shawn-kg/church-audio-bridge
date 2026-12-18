import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createServer, SESSION_MS } from '../src/server.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-session-'));
  let t = Date.UTC(2026, 11, 20, 15, 0);
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: '' }, mon: { label: 'Monitor X32', host: '' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } }
  };
  const server = createServer({
    config, dataDir: dir, clients: new Map(), history: new History({ dir }), applier: {},
    takeSnapshot: () => ({ name: 'snap' }), restartClients: () => {}, events: new EventEmitter(),
    now: () => new Date(t), clock: () => t
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (p, body, cookie) => fetch(base + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(async r => ({ status: r.status, body: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }));
  return { server, req, advance: ms => { t += ms; } };
}

test('the team PIN unlocks a browser once, for 5 hours, then asks again', async () => {
  const { server, req, advance } = await start();
  try {
    assert.equal(SESSION_MS, 5 * 3600 * 1000);
    assert.equal((await req('/api/session')).body.unlocked, false);
    // Locked: a change without the PIN is refused, and the page is told to ask for it.
    const locked = await req('/api/snapshots', {});
    assert.deepEqual([locked.status, locked.body.needPin], [403, true]);

    assert.equal((await req('/api/unlock', { pin: '0000' })).status, 403);
    const u = await req('/api/unlock', { pin: '1234' });
    assert.equal(u.status, 200);
    assert.match(u.cookie, /^bridge_session=[a-f0-9]{48}$/);
    const s = await req('/api/session', undefined, u.cookie);
    assert.equal(s.body.unlocked, true);
    assert.equal(s.body.until - Date.UTC(2026, 11, 20, 15, 0), SESSION_MS);

    // Unlocked: no PIN needed. A made-up cookie doesn't count.
    assert.equal((await req('/api/snapshots', {}, u.cookie)).status, 200);
    assert.equal((await req('/api/snapshots', {}, `bridge_session=${'0'.repeat(48)}`)).status, 403);
    assert.equal((await req('/api/ask', { text: 'hello' }, u.cookie)).status, 200);

    // Using it doesn't extend it: 5 hours after unlocking it's locked again.
    advance(SESSION_MS - 1000);
    assert.equal((await req('/api/snapshots', {}, u.cookie)).status, 200);
    advance(2000);
    assert.equal((await req('/api/snapshots', {}, u.cookie)).status, 403);
    assert.equal((await req('/api/session', undefined, u.cookie)).body.unlocked, false);

    // The PIN in the body still works (scripts, tests); Lock now ends a session at once.
    assert.equal((await req('/api/snapshots', { pin: '1234' })).status, 200);
    const u2 = await req('/api/unlock', { pin: '1234' });
    assert.equal((await req('/api/signout', {}, u2.cookie)).status, 200);
    assert.equal((await req('/api/snapshots', {}, u2.cookie)).status, 403);
  } finally { server.close(); }
});

test('wrong PINs are limited to 5 a minute, and a new PIN locks other browsers', async () => {
  const { server, req, advance } = await start();
  try {
    const other = await req('/api/unlock', { pin: '1234' });
    const mine = await req('/api/unlock', { pin: '1234' });
    for (let i = 0; i < 5; i++) assert.equal((await req('/api/unlock', { pin: '9999' })).status, 403);
    assert.equal((await req('/api/unlock', { pin: '1234' })).status, 429, 'even the right PIN waits');
    assert.match((await req('/api/snapshots', { pin: '1234' })).body.error, /Too many wrong PINs/);
    assert.equal((await req('/api/snapshots', {}, mine.cookie)).status, 200, 'an unlocked browser carries on');
    advance(61000);
    assert.equal((await req('/api/unlock', { pin: '1234' })).status, 200);

    // Changing the PIN from one browser keeps it unlocked and locks the rest.
    assert.equal((await req('/api/setup', { pins: { team: '5678' } }, mine.cookie)).status, 200);
    assert.equal((await req('/api/session', undefined, mine.cookie)).body.unlocked, true);
    assert.equal((await req('/api/session', undefined, other.cookie)).body.unlocked, false);
    assert.equal((await req('/api/unlock', { pin: '5678' })).status, 200);
  } finally { server.close(); }
});
