import test from 'node:test';
import assert from 'node:assert/strict';
import { X32Sim } from '../sim/x32-sim.js';
import { X32Client } from '../src/x32/client.js';

const fast = { ping: 200, xremote: 500, offlineAfter: 800, pace: 0, passes: 2 };
const until = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 20));
  }
};

test('the client mirrors the console and reports changes made on the desk', async () => {
  const sim = await new X32Sim({ port: 0, name: 'FOH-TEST' }).start();
  const client = new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${sim.port}`, headamps: true, timing: fast });
  const changes = [];
  client.on('change', c => changes.push(c));
  client.start();
  try {
    await until(() => client.synced);
    assert.equal(client.status, 'online');
    assert.equal(client.info.name, 'FOH-TEST');
    assert.equal(client.values.size, client.params.size, 'every setting mirrored');
    assert.equal(client.get('/ch/13/config/name'), 'Ch 13');

    sim.set('/ch/13/mix/fader', 0.5);
    await until(() => changes.length > 0);
    assert.equal(changes[0].path, '/ch/13/mix/fader');
    assert.equal(changes[0].from, 0.75);
    assert.equal(changes[0].to, 0.5);
    assert.equal(client.get('/ch/13/mix/fader'), 0.5);
  } finally {
    client.stop();
    await sim.stop();
  }
});

test('the client is read-only: it never sends a value to the console', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  const client = new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${sim.port}`, timing: fast });
  client.start();
  try {
    await until(() => client.synced);
    await new Promise(r => setTimeout(r, 600)); // let a keep-alive go out too
    assert.ok(sim.received.length > 100);
    const withArgs = sim.received.filter(m => m.args > 0);
    assert.deepEqual(withArgs, [], 'no message carried a value');
    const kinds = new Set(sim.received.map(m => (m.address.startsWith('/x') ? m.address : 'query')));
    assert.deepEqual([...kinds].sort(), ['/xinfo', '/xremote', 'query']);
  } finally {
    client.stop();
    await sim.stop();
  }
});

test('the client notices when a console stops answering, and catches up when it is back', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  const port = sim.port;
  const client = new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${port}`, timing: fast });
  const changes = [];
  client.on('change', c => changes.push(c));
  client.start();
  try {
    await until(() => client.synced);
    await sim.stop();
    await until(() => client.status === 'offline', 4000);
    assert.equal(client.synced, false);

    const back = new X32Sim({ port });
    back.values.set('/ch/01/mix/on', 0); // muted while we were away
    await back.start();
    await until(() => client.synced, 8000);
    assert.equal(client.get('/ch/01/mix/on'), 0);
    const missed = changes.find(c => c.path === '/ch/01/mix/on');
    assert.ok(missed, 'the mute made while it was away is reported');
    assert.equal(missed.source, 'changed while the console was not answering');
    await back.stop();
  } finally {
    client.stop();
  }
});
