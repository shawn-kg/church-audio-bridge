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
