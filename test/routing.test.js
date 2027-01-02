// The patch: words to values, what is off limits, and a scene with routing on the simulator.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VALUES, pointPath, valueOf, routingAt } from '../src/x32/routing.js';
import { checkPlan, recallUndoType } from '../src/safety/rules.js';
import { limitsFor } from '../src/safety/limits.js';
import { runTool } from '../src/ai/tools.js';
import { parse } from '../src/ai/parse.js';
import { mirroredParams } from '../src/x32/params.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { defaultValue, X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

function desk(cid) {
  const v = new Map(mirroredParams({ headamps: cid === 'foh' }).map(p => [p.path, defaultValue(p)]));
  for (const [k, x] of Object.entries(CHURCH_PATCH[cid])) v.set(k, x);
  return { status: 'online', synced: true, get: p => v.get(p), set: (p, x) => v.set(p, x) };
}
function ctxFor(consoles, made = [], lock = false) {
  return {
    consoles, lockState: () => ({ on: lock }), limitsOf: cid => limitsFor(undefined, cid), history: { recent: () => [] },
    propose: s => {
      const r = checkPlan(s.changes, (cid, p) => consoles[cid].get(p), { serviceLock: lock });
      const plan = { id: 'p', steps: typeof s.steps === 'function' ? s.steps(r.allowed) : s.steps, changes: r.allowed, refused: [...s.refused, ...r.refused], confirmLive: lock || r.needsConfirm };
      made.push(plan);
      return plan;
    }
  };
}
const both = () => ({ foh: desk('foh'), mon: desk('mon') });
const rt = (console, point, from) => ({ console, point, from, reason: 'r' });
const ask = (routing, consoles = both(), more = {}, lock = false) => { const r = runTool('propose_changes', { title: 't', routing, ...more }, ctxFor(consoles, [], lock)); assert.equal(r.ok, true, r.error); return r.result; };

test('every value has one name, and every point has an address the bridge reads', () => {
  for (const [kind, list] of Object.entries(VALUES)) list.forEach((v, i) => assert.equal(valueOf(kind, v), i, `${kind} ${v}`));
  assert.equal(valueOf('source', 'input 5'), 5);
  assert.equal(valueOf('outSrc', 'bus 7'), 10);
  assert.equal(valueOf('userIn', 'aes50 a 9'), 41);
  assert.equal(valueOf('source', 'the piano'), undefined);
  const known = new Set(mirroredParams({ headamps: true }).map(p => p.path));
  for (const p of ['ch/13', 'ch/13/main', 'ch/13/bus/6/tap', 'in/1-8', 'in/aux', 'user_in/5', 'user_out/48', 'aes50b/41-48', 'card/25-32', 'xlr/5-8', 'out/16', 'auxout/6', 'p16/16', 'p16/4/tap']) assert.ok(known.has(pointPath(p)), p);
  for (const p of ['ch/33', 'ch/0', 'out/17', 'in/2-9', 'xlr/1-8', 'insert/1', '/ch/01/insert/sel', 'p16/0']) assert.equal(pointPath(p), null, p);
  assert.equal(routingAt('/ch/13/insert/sel'), null);
  assert.equal(recallUndoType('foh', '/ch/13/config/source'), null);
});

test('the link between the desks and the booth talkback are off limits, also by the back door', () => {
  const r = ask([
    rt('foh', 'aes50a/1-8', 'AN9-16'), rt('mon', 'aes50a/9-16', 'AN1-8'), rt('mon', 'in/9-16', 'AN9-16'),
    rt('mon', 'user_in/13', 'local input 13'), rt('mon', 'ch/7', 'In 08')
  ]);
  assert.equal(r.plan, undefined);
  assert.equal(r.changes.length, 0);
  assert.equal(r.refused.length, 5);
  assert.equal(r.refused.filter(x => /AES50 link/.test(x.reason)).length, 4);
  assert.match(r.refused.find(x => /source/.test(x.what)).reason, /talkback/);
  // FOH's P16 9-16 travel on link slots 41-48; its P16 1-8 don't.
  const p16 = ask([rt('foh', 'p16/9', 'Bus 01'), rt('foh', 'p16/1', 'Bus 01')]);
  assert.deepEqual([p16.changes.length, p16.refused.length], [1, 1]);
  assert.match(p16.refused[0].reason, /feeds slot 41/);
  // A user out matters once a link block takes user outs, even two steps apart.
  const c = both();
  c.foh.set('/config/routing/AES50A/1-8', 26);
  assert.match(ask([rt('foh', 'user_out/3', 'local input 9')], c).refused[0].reason, /slot 3/);
  assert.equal(ask([rt('foh', 'user_out/9', 'local input 9')], c).changes.length, 1);
  // Not read yet: refused, not guessed.
  c.foh.set('/config/routing/AES50A/41-48', undefined);
  assert.match(ask([rt('foh', 'user_out/9', 'local input 9')], c).refused[0].reason, /hasn't been read/);
});

test('a plan shows each signal before and after, needs the tick, and waits for the service to end', () => {
  const c = both();
  c.foh.set('/ch/13/config/name', 'Alexa');
  const r = ask([rt('foh', 'ch/13', 'In 05'), rt('foh', 'out/5', 'Matrix 2'), rt('mon', 'ch/14', 'In 15')], c);
  assert.equal(r.changes.length, 3, JSON.stringify(r.refused));
  assert.equal(r.needs_tick, true);
  assert.ok(r.signal_paths.some(s => /FOH X32: Channel 13 \(Alexa\): local input 13 → local input 5/.test(s)), r.signal_paths.join('\n'));
  assert.ok(r.signal_paths.some(s => /XLR output 5: Matrix 5 → Matrix 2/.test(s)), r.signal_paths.join('\n'));
  assert.ok(r.signal_paths.some(s => /Monitor X32: Channel 14: AES50 A 14 → AES50 A 15/.test(s)), r.signal_paths.join('\n'));
  // A whole block moves eight channels, and the plan names them all.
  assert.equal(ask([rt('foh', 'in/9-16', 'CARD9-16')]).signal_paths.length, 8);
  assert.match(ask([rt('foh', 'ch/13', 'In 05')], both(), {}, true).refused[0].reason, /while the service is on/);
  assert.equal(checkPlan([{ console: 'foh', path: '/ch/13/config/source', value: 65 }], () => 1).allowed.length, 0);
  // The scene isn't saved without the routing it was asked for.
  const s = ask([rt('foh', 'aes50a/1-8', 'AN9-16'), rt('foh', 'ch/13', 'In 05')], c, { save_scenes: [{ console: 'foh', name: 'Youth' }] });
  assert.ok(s.changes.every(x => !/scene/i.test(x)) && s.refused.some(x => /isn't saved/.test(x.reason)), JSON.stringify(s));
});

test('the simple reader takes two plain forms', () => {
  assert.deepEqual(parse('patch channel 13 to input 5').input.routing.map(({ reason, ...x }) => x), [{ console: 'foh', point: 'ch/13', from: 'In 5' }]);
  assert.equal(ask(parse('feed output 5 from matrix 2').input.routing).changes.length, 1);
  assert.match(parse('feed output 5 from matrix 2').understood[0], /FOH/);
  assert.equal(parse('patch the keys to the card').kind, 'unknown');
});

test('on the simulator: routing and a name, then the scene; Undo puts the routing back and keeps the scene', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  for (const [p, v] of Object.entries(CHURCH_PATCH.foh)) sim.set(p, v);
  const client = new X32Client({ id: 'foh', label: 'FOH', host: `127.0.0.1:${sim.port}`, headamps: true, timing: { pace: 0, ping: 200 } });
  client.start();
  try {
    await new Promise(r => client.once('synced', r));
    const made = [];
    const propose = routing => {
      const r = runTool('propose_changes', { title: 't', routing, changes: [{ console: 'foh', target: 'ch/13', setting: 'name', name: 'Cello', reason: 'r' }], save_scenes: [{ console: 'foh', name: 'Youth' }] }, ctxFor({ foh: client, mon: desk('mon') }, made));
      assert.equal(r.ok, true, r.error);
      return made.at(-1).changes;
    };
    const applier = new Applier({ clients: new Map([['foh', client]]), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-route-')) });
    const done = await applier.apply(propose([rt('foh', 'ch/13', 'In 05')]), { title: 't', by: 'test' });
    assert.equal(done.landed, true, JSON.stringify(done.results));
    assert.equal(sim.values.get('/ch/13/config/source'), 5);
    const saved = done.results.find(r => r.action === 'sceneSave');
    await applier.undo(done.undoId, 'test');
    assert.equal(sim.values.get('/ch/13/config/source'), 13);
    assert.equal(client.get(`/-show/showfile/scene/${String(saved.slot).padStart(3, '0')}/hasdata`), 1);

    // A change the desk doesn't take stops the save.
    const plan = propose([rt('foh', 'ch/14', 'In 06')]);
    const write = client.write.bind(client);
    client.write = (p, ...a) => (p === '/ch/14/config/source' ? undefined : write(p, ...a));
    const half = await applier.apply(plan, { title: 't', by: 'test' });
    const save = half.results.find(r => r.action === 'sceneSave');
    assert.deepEqual([half.landed, save.landed], [false, false]);
    assert.match(save.detail, /wasn't saved/);
    assert.notEqual(sim.values.get(`/-show/showfile/scene/${String(save.slot).padStart(3, '0')}/hasdata`), 1);
  } finally { client.stop(); await sim.stop(); }
});
