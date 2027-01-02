// The catalogue behind "any X32 command": what's in it, what never is, its limits, and a round trip on the simulator.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATALOGUE, entryValue } from '../src/x32/catalogue.js';
import { encodeSetting, decodeSetting } from '../src/x32/processing.js';
import { dbToFader } from '../src/x32/law.js';
import { check, checkPlan } from '../src/safety/rules.js';
import { limitsFor } from '../src/safety/limits.js';
import { runTool, runToolLive } from '../src/ai/tools.js';
import { describe, formatValue } from '../src/x32/params.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

const def = p => CATALOGUE.get(p).def;
const rule = (p, value, current, more = {}) => check({ console: more.console ?? 'foh', path: p, value }, { current, get: x => CHURCH_PATCH.foh[x] ?? 0, ...more });

test('what is never changed is not in the list', () => {
  for (const p of CATALOGUE.keys()) assert.doesNotMatch(p, /phantom|headamp|insert|routing|userrout|^\/-|prefs|network|\/fx\/|\/src$|\/pos$|talk|osc\//, p);
  for (const p of ['/-prefs/ip/addr/0', '/-prefs/name', '/ch/13/insert/on', '/fx/1/type', '/config/talk/enable', '/config/osc/level', '/headamp/040/phantom_x', '/bus/17/eq/on', '/bus/05/eq/7/g', '/config/buslink/1-2']) {
    assert.equal(check({ console: 'foh', path: p, value: 1 }, { current: 0 }).ok, false, p);
  }
});

test('every setting has words, and every step of its scale survives the trip', () => {
  for (const e of CATALOGUE.values()) {
    assert.match(describe(e.path), /^(Ch|Aux in|FX return|Bus|Matrix|Main|Mono|Output)/, e.path);
    const d = e.def;
    if (!d.dec) continue;
    for (const i of [0, 1, Math.floor(d.steps / 2), d.steps]) assert.ok(Math.abs(encodeSetting(d, decodeSetting(d, i / d.steps)) - i / d.steps) < 1e-9, `${e.path} step ${i}`);
  }
  assert.equal(entryValue(CATALOGUE.get('/ch/13/grp/dca'), 5), '1, 3');
  assert.equal(formatValue('c:/bus/05/eq/2/g', encodeSetting(def('/bus/05/eq/2/g'), -3)), '-3 dB');
});

test('limits: dB steps, levels, the tick, the service, and the off-limits strips', () => {
  const g = '/bus/05/eq/2/g';
  assert.equal(rule(g, encodeSetting(def(g), 6), 0.5).ok, true);
  assert.match(rule(g, encodeSetting(def(g), 7), 0.5).reason, /6 dB/);
  const up = rule('/main/st/dyn/mgain', encodeSetting(def('/main/st/dyn/mgain'), 3), 0);
  assert.deepEqual([up.ok, up.needsConfirm], [true, true]);
  assert.match(rule('/fxrtn/01/mix/fader', dbToFader(8), dbToFader(0)).reason, /limit/);
  assert.match(rule('/main/m/mix/fader', dbToFader(2), dbToFader(0)).reason, /Above 0 dB/);
  assert.match(rule('/bus/03/mix/02/level', dbToFader(0), dbToFader(-20)).reason, /at once/);
  const dca = rule('/ch/13/grp/dca', 3, 1);
  assert.deepEqual([dca.ok, dca.needsConfirm], [true, true]);
  assert.match(rule('/ch/13/grp/dca', 3, 1, { serviceLock: true }).reason, /while the service is on/);
  assert.equal(rule('/bus/05/eq/on', 1, 0, { serviceLock: true }).ok, true);
  assert.match(rule('/auxin/05/preamp/trim', encodeSetting(def('/auxin/05/preamp/trim'), 4), 0.5, { serviceLock: true }).reason, /3 dB while the service is on/);
  for (const [p, v] of [['/ch/13/grp/dca', 256], ['/ch/13/grp/mute', 64], ['/bus/05/eq/1/type', 6], [g, 1.2], ['/fxrtn/01/config/name', 'much too long a name']]) assert.equal(rule(p, v, 0).ok, false, p);
  assert.match(rule(g, 0.5, undefined).reason, /hasn't been read/);
  assert.match(rule('/ch/07/mix/pan', 0.5, 0.2, { console: 'mon' }).reason, /talkback/);
  // An output's delay, once that output travels on the link.
  assert.equal(rule('/outputs/main/03/delay/on', 1, 0).ok, true);
  assert.match(rule('/outputs/main/03/delay/on', 1, 0, { get: p => (p === '/config/routing/AES50A/1-8' ? 20 : CHURCH_PATCH.foh[p] ?? 0) }).reason, /slot 3/);
});

test('on the simulator: read when asked for, proposed, applied, read back, logged and undone', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  for (const [p, v] of Object.entries(CHURCH_PATCH.foh)) sim.set(p, v);
  const client = new X32Client({ id: 'foh', label: 'FOH', host: `127.0.0.1:${sim.port}`, headamps: true, timing: { pace: 0, ping: 200, extra: 300 } });
  client.start();
  try {
    await new Promise(r => client.once('synced', r));
    sim.set('/bus/05/config/name', 'Vocals');
    const made = [];
    const consoles = { foh: client, mon: client };
    const ctx = {
      consoles, lockState: () => ({ on: false }), limitsOf: cid => limitsFor(undefined, cid), history: { recent: () => [] },
      propose: s => { const r = checkPlan(s.changes, (_, p) => client.get(p)); const plan = { id: 'p', changes: r.allowed, refused: [...s.refused, ...r.refused], confirmLive: r.needsConfirm }; made.push(plan); return plan; }
    };
    const input = { title: 't', changes: [
      { target: 'bus/5', setting: 'eq_gain', band: 5, change_db: -3 }, { target: 'main', setting: 'matrix_send_on', matrix: 2 },
      { target: 'ch/13', setting: 'delay_ms', value: 12.5 }, { target: 'ch/13', setting: 'dcas', groups: [1, 3] },
      { target: 'fxrtn/1', setting: 'send_level', bus: 4, value_db: -10 }, { target: 'fxrtn/2', setting: 'name', name: 'Hall' },
      { target: 'bus/5', setting: 'eq_gain', change_db: -3 }, { target: 'fxrtn/1', setting: 'gain', value: 3 }, { target: 'ch/13', setting: 'pan', value: 140 }
    ].map(c => ({ console: 'foh', reason: 'r', ...c })) };
    // Nothing is planned on a value nobody read.
    assert.match(runTool('propose_changes', { title: 't', changes: [input.changes[0]] }, ctx).result.refused[0].reason, /didn't answer/);
    const r = await runToolLive('propose_changes', input, ctx);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.result.changes.length, 6, JSON.stringify(r.result));
    assert.match(r.result.changes[0], /Bus 5 \(Vocals\) EQ band 5 gain, 0 dB → -3 dB \(everyone/);
    assert.equal(r.result.refused.length, 3);
    const strip = (await runToolLive('read_strip', { console: 'foh', target: 'bus/5' }, ctx)).result;
    assert.equal(strip.settings['eq_gain band 5'], '0 dB');
    assert.equal(strip.did_not_answer, undefined);

    const before = new Map(sim.values);
    const seen = [];
    client.on('change', c => seen.push(c));
    const applier = new Applier({ clients: new Map([['foh', client]]), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-cat-')) });
    const done = await applier.apply(made.at(-1).changes, { title: 't', by: 'test' });
    assert.equal(done.landed, true, JSON.stringify(done.results.filter(x => !x.landed)));
    assert.equal(sim.values.get('/ch/13/grp/dca'), 5);
    assert.ok(Math.abs(decodeSetting(def('/ch/13/delay/time'), sim.values.get('/ch/13/delay/time')) - 12.5) < 0.05);
    assert.equal(seen.filter(c => c.source === 'bridge (approved change)').length, 6);
    // A change at the desk is seen too, once the bridge has read the setting.
    sim.set('/bus/05/eq/5/q', 0.25);
    await new Promise(x => setTimeout(x, 100));
    assert.equal(client.get('/bus/05/eq/5/q'), 0.25);
    const undone = await applier.undo(done.undoId, 'test');
    assert.equal(undone.restored, 6, JSON.stringify(undone));
    for (const c of done.results) assert.ok(typeof before.get(c.path) === 'string' ? sim.values.get(c.path) === before.get(c.path) : Math.abs(sim.values.get(c.path) - before.get(c.path)) < 1e-5, c.path);
  } finally { client.stop(); await sim.stop(); }
});
