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
    await until(() => client.synced && client.filled);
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
    // The only messages with an argument are meter subscriptions, which name a meter bank
    // and change nothing on the console.
    client.watchMeters(1000);
    await new Promise(r => setTimeout(r, 100));
    const withArgs = sim.received.filter(m => m.args > 0);
    assert.ok(withArgs.length > 0);
    assert.ok(withArgs.every(m => m.address === '/meters'), 'only /meters carries an argument');
    assert.ok(sim.received.filter(m => m.args > 0 && m.address !== '/meters').length === 0, 'no setting was sent a value');
    const kinds = new Set(sim.received.map(m => (m.address.startsWith('/x') || m.address === '/meters' ? m.address : 'query')));
    assert.deepEqual([...kinds].sort(), ['/meters', '/xinfo', '/xremote', 'query']);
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

test('meters: channel, bus, matrix and main levels arrive in dBFS', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  sim.setChannelLevel(13, 0);   // Red is silent
  sim.setChannelLevel(23, 0.5); // bass at about -6 dBFS
  sim.setBusLevel(5, 0.01);     // Red's mix at -40 dBFS
  const client = new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${sim.port}`, timing: fast });
  client.start();
  try {
    await until(() => client.synced);
    assert.equal(client.channelLevelDb(1), null, 'no meters until asked');
    client.watchMeters(5000);
    await until(() => client.channelLevelDb(23) !== null && client.busLevelDb(5) !== null);
    assert.equal(client.channelLevelDb(13), -Infinity);
    assert.ok(Math.abs(client.channelLevelDb(23) - -6.02) < 0.1);
    assert.ok(Math.abs(client.busLevelDb(5) - -40) < 0.1);
    assert.ok(Math.abs(client.mainLevelDb() - -20) < 0.1);
    assert.ok(Math.abs(client.matrixLevelDb(3) - -20) < 0.1);
  } finally {
    client.stop();
    await sim.stop();
  }
});
