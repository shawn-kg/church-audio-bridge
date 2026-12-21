import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { press, check, parseLocation } from '../src/companion.js';
import { readUntil } from '../src/safety/apply.js';

/** A stand-in for Companion's HTTP API, answering as its source does. */
async function fakeCompanion({ apiOn = true, buttons = ['1/0/2'] } = {}) {
  const got = [];
  const server = http.createServer((req, res) => {
    got.push(`${req.method} ${req.url}`);
    if (!apiOn && req.url.startsWith('/api/')) { res.writeHead(403); return res.end(); }
    const m = req.url.match(/^\/api\/location\/(\d+\/\d+\/\d+)\/press$/);
    if (req.method === 'POST' && m) {
      if (!buttons.includes(m[1])) { res.writeHead(204); return res.end(); }
      res.writeHead(200); return res.end('ok');
    }
    if (req.method === 'GET' && req.url.startsWith('/api/custom-variable/')) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { got, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test('Companion: a press that lands, an empty location, the HTTP API off, and the wrong address each say so', async () => {
  const c = await fakeCompanion();
  try {
    assert.equal(await press(c.url, '1/0/2'), true);
    await assert.rejects(press(c.url, '1/3/7'), /no button at 1\/3\/7/);
    await assert.rejects(press(`${c.url}/`, ''), /No Companion button location/);
    const t = await check(c.url, { loadSunday: '1/0/2', waves: '', englishEars: '1-0-3' });
    assert.equal(t.ok, true);
    assert.match(t.message, /HTTP API is on/);
    assert.equal(t.buttons.waves.ok, null);
    assert.equal(t.buttons.englishEars.ok, false);
    assert.ok(!c.got.some(g => g.startsWith('POST') && g.includes('/style')), 'the test never restyles or presses a button');
  } finally { c.close(); }
  const off = await fakeCompanion({ apiOn: false });
  try {
    await assert.rejects(press(off.url, '1/0/2'), /HTTP API is turned off.*Protocols/);
    assert.match((await check(off.url, {})).message, /HTTP API is turned off/);
  } finally { off.close(); }
  await assert.rejects(press('http://127.0.0.1:1', '1/0/2'), /Couldn't reach Companion/);
  await assert.rejects(press('https://127.0.0.1:1', '1/0/2'), /doesn't need Companion's HTTPS server/);
  assert.deepEqual(parseLocation(' 2/1/0 '), { page: 2, row: 1, column: 0 });
});

test('a change is read back again when the desk first answers with the old value', async () => {
  // Like a desk that answers the query before it has taken in the write.
  const answers = ['Red', 'Alexa'];
  const client = { readBack: async () => answers.shift() ?? 'Alexa', get: () => 'Red' };
  assert.equal(await readUntil(client, '/ch/13/config/name', 'Alexa', { gapMs: 1 }), 'Alexa');
  // Trailing padding on a name still counts as landed.
  const padded = { readBack: async () => 'Alexa\0\0\0', get: () => undefined };
  assert.equal(await readUntil(padded, '/ch/13/config/name', 'Alexa', { gapMs: 1 }), 'Alexa\0\0\0');
  // Nothing ever answers: give up after the tries and report what was seen.
  let n = 0;
  const silent = { readBack: async () => { n++; return undefined; }, get: () => undefined };
  assert.equal(await readUntil(silent, '/ch/13/mix/on', 0, { tries: 3, gapMs: 1 }), undefined);
  assert.equal(n, 3);
});
