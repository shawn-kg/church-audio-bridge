// Preamp gain, EQ, gate and compressor: the scales, the limits, and a plan applied and undone on the simulator.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROCESSING, GAIN, encodeSetting, decodeSetting, formatSetting, processingAt, processingPath } from '../src/x32/processing.js';
import { checkPlan, recallUndoType } from '../src/safety/rules.js';
import { limitsFor } from '../src/safety/limits.js';
import { runTool } from '../src/ai/tools.js';
import { parse } from '../src/ai/parse.js';
import { mirroredParams } from '../src/x32/params.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { defaultValue, X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

const g = db => encodeSetting(GAIN, db);
const enc = (id, x) => encodeSetting(PROCESSING[id], x);

function desk(cid = 'foh', values = {}) {
  const v = new Map(mirroredParams({ headamps: cid === 'foh' }).map(p => [p.path, defaultValue(p)]));
  for (const [k, x] of Object.entries({ ...CHURCH_PATCH[cid], ...values })) v.set(k, x);
  return { status: 'online', synced: true, get: p => v.get(p), set: (p, x) => v.set(p, x) };
}
function ctxFor(consoles, lock = false) {
  return {
    consoles, lockState: () => ({ on: lock }), limitsOf: cid => limitsFor(undefined, cid), history: { recent: () => [] },
    propose: s => { const r = checkPlan(s.changes, (cid, p) => consoles[cid].get(p), { serviceLock: lock }); return { id: 'p', changes: r.allowed, refused: [...s.refused, ...r.refused], confirmLive: lock || r.needsConfirm }; }
  };
}
const ask = (changes, consoles, lock) => { const r = runTool('propose_changes', { title: 't', changes: changes.map(c => ({ console: 'foh', reason: 'r', ...c })) }, ctxFor(consoles, lock)); assert.equal(r.ok, true, r.error); return r.result; };
const plan = (items, c, lock = false) => checkPlan(items.map(([p, value, console = 'foh']) => ({ console, path: p, value })), (_, p) => c.get(p), { serviceLock: lock });

test('scales: known points, and every step survives the trip', () => {
  assert.equal(decodeSetting(GAIN, 0.5), 24);
  assert.equal(decodeSetting(PROCESSING.eq_gain, 0.5), 0);
  assert.equal(Math.round(decodeSetting(PROCESSING.eq_hz, 0.5)), 632);
  assert.equal(decodeSetting(PROCESSING.eq_q, 0), 10);
  assert.ok(Math.abs(decodeSetting(PROCESSING.eq_q, 1) - 0.3) < 1e-9);
  assert.equal(formatSetting(PROCESSING.comp_ratio, 5), '3:1');
  assert.equal(formatSetting(PROCESSING.eq_gain, enc('eq_gain', -3)), '-3 dB');
  for (const [id, d] of Object.entries(PROCESSING)) {
    if (d.choices) { d.choices.forEach((c, i) => assert.equal(encodeSetting(d, c), i, id)); continue; }
    for (let i = 0; i <= d.steps; i++) assert.ok(Math.abs(encodeSetting(d, decodeSetting(d, i / d.steps)) - i / d.steps) < 1e-9, `${id} step ${i}`);
    assert.equal(encodeSetting(d, Math.max(d.min, d.max) + 1), undefined, id);
  }
  assert.equal(processingAt('/ch/13/eq/2/g').band, 2);
  for (const p of ['/ch/33/eq/2/g', '/ch/13/insert/on', '/headamp/040/gain', '/headamp/012/phantom', '/bus/01/eq/1/g']) assert.equal(processingAt(p), null, p);
});

test('limits: 6 dB a plan, 3 dB of gain during the service, and gain always needs the tick', () => {
  const c = desk();
  const gp = '/headamp/012/gain';
  assert.equal(plan([[gp, g(30)]], c).allowed.length, 1);
  assert.equal(plan([[gp, g(30)]], c).needsConfirm, true);
  assert.match(plan([[gp, g(31)]], c).refused[0].reason, /most in one plan is 6 dB/);
  assert.match(plan([[gp, g(17)]], c).refused[0].reason, /6 dB/, 'down counts too');
  assert.equal(plan([[gp, g(27)]], c, true).allowed.length, 1);
  assert.match(plan([[gp, g(28)]], c, true).refused[0].reason, /3 dB while the service is on/);
  const eq = processingPath(13, 'eq_gain', 2);
  assert.equal(plan([[eq, enc('eq_gain', 6)]], c).needsConfirm, false);
  assert.equal(plan([[eq, enc('eq_gain', 6.5)]], c).refused.length, 1);
  // Gain, trim and make-up gain add up on one channel.
  const two = plan([[gp, g(28)], ['/ch/13/preamp/trim', enc('trim', 4)]], c);
  assert.deepEqual([two.allowed.length, two.refused.length], [1, 1]);
  assert.match(two.refused[0].reason, /other gain changes/);
  // Off limits whatever the value.
  assert.equal(plan([['/headamp/006/gain', g(25), 'mon']], desk('mon')).allowed.length, 0);
  assert.match(plan([['/ch/07/eq/1/g', enc('eq_gain', 1), 'mon']], desk('mon')).refused[0].reason, /talkback/);
  for (const [p, v] of [['/ch/13/insert/on', 1], ['/ch/13/config/source', 65], ['/headamp/040/gain', 0.5], ['/ch/13/eq/2/type', 6], ['/ch/13/eq/2/type', 1.5], [eq, 2], [eq, NaN]]) assert.equal(plan([[p, v]], c).allowed.length, 0, `${p} ${v}`);
  // A value the bridge never read can't be judged, or undone.
  assert.equal(checkPlan([{ console: 'foh', path: eq, value: 0.5 }], () => undefined).allowed.length, 0);
  // The safety settings can only tighten.
  const tight = checkPlan([{ console: 'foh', path: eq, value: enc('eq_gain', 3) }], (_, p) => c.get(p), { limitsOf: () => limitsFor({ safety: { foh: { stepMaxDb: 2, confirm: ['eq'] } } }, 'foh') });
  assert.match(tight.refused[0].reason, /2 dB/);
  assert.equal(recallUndoType('foh', eq), null, 'undoing a recall still leaves processing alone');
});

test('the AI proposes processing in people\'s units, and is told why when it can\'t', () => {
  const consoles = { foh: desk('foh', { '/ch/13/config/name': 'Alexa' }), mon: desk('mon') };
  const r = ask([
    { target: 'ch/13', setting: 'low_cut_hz', value: 120 }, { target: 'ch/13', setting: 'low_cut', choice: 'on' },
    { target: 'ch/13', setting: 'eq_gain', band: 2, change_db: -3 }, { target: 'ch/13', setting: 'gain', change_db: 2 },
    { target: 'ch/13', setting: 'eq_gain', change_db: -3 }, { target: 'bus/1', setting: 'eq', choice: 'on' },
    { target: 'ch/13', setting: 'gate_mode', choice: 'bell' }, { console: 'mon', target: 'ch/13', setting: 'gain', change_db: 2 }
  ], consoles);
  assert.equal(r.changes.length, 4, JSON.stringify(r));
  assert.match(r.changes[0], /Ch 13 \(Alexa\) low cut frequency, .* Hz → 1(19|20|21) Hz/);
  assert.match(r.changes[2], /EQ band 2 gain, 0 dB → -3 dB/);
  assert.match(r.changes[3], /preamp gain, \+24 dB → \+26 dB \(also heard in the in-ears/);
  assert.deepEqual([r.refused.length, r.needs_tick], [4, true]);
  const got = runTool('get_processing', { console: 'foh', channels: [13] }, ctxFor(consoles)).result.channels[0];
  assert.equal(got.preamp_gain, '+24 dB');
  assert.equal(got.settings['eq_gain band 4'], '0 dB');
  assert.match(runTool('get_processing', { console: 'mon', channels: [13] }, ctxFor(consoles)).result.channels[0].preamp_gain, /FOH/);
});

test('copying EQ is all or nothing, and never brings gain along', () => {
  const near = { '/ch/03/eq/on': 1, '/ch/03/eq/2/g': enc('eq_gain', 4), '/ch/03/eq/2/f': 0.7, '/ch/03/preamp/trim': 1 };
  const consoles = { foh: desk('foh', near), mon: desk('mon') };
  const copy = { target: 'ch/4', setting: 'copy_processing', from_channel: 3, parts: ['eq'] };
  const r = ask([copy], consoles);
  assert.equal(r.changes.length, 3);
  assert.ok(!r.changes.some(c => /trim|gain,.*in-ears/.test(c)));
  consoles.foh.set('/ch/03/eq/4/g', enc('eq_gain', 9));
  const big = ask([copy], consoles);
  assert.equal(big.plan, null);
  assert.match(big.refused[0].reason, /all or nothing/);
});

test('the simple reader takes the plain forms and never guesses the rest', () => {
  const one = t => { const r = parse(t); assert.equal(r.kind, 'changes', `${t}: ${r.notUnderstood}`); return r.input.changes.map(({ reason, ...c }) => c); };
  assert.deepEqual(one('gain on channel 13 up 2'), [{ console: 'foh', target: 'ch/13', setting: 'gain', change_db: 2 }]);
  assert.deepEqual(one("turn the keys' gain down 2").map(c => [c.target, c.change_db]), [['ch/17', -2], ['ch/18', -2]]);
  assert.deepEqual(one('low cut off on channels 13 and 15').map(c => c.target), ['ch/13', 'ch/15']);
  assert.deepEqual(one('low cut on channel 13 at 100 Hz').map(c => c.setting), ['low_cut_hz', 'low_cut']);
  assert.deepEqual(one('turn off the gate on channel 24')[0].choice, 'off');
  assert.equal(one('turn on the compressor on ch 8 on the monitors')[0].console, 'mon');
  for (const t of ['EQ the bass', 'more gain on the kick', 'boost the treble on red', 'gain on channel 13 up 2 and mute channel 4', 'turn on the gate', 'eq and gate off on channel 3']) assert.equal(parse(t).kind, 'unknown', t);
  assert.match(parse('48v on channel 3').notUnderstood[0], /48V/);
  const names = [['visual comp', [], 'Visual Comp', { auxin: [5, 6], bus: [], dca: [], mtx: [] }]];
  assert.equal(parse('mute visual comp', { names }).input.changes[0].target, 'auxin/5');
});

test('applied on the simulator, read back, and undone', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  const client = new X32Client({ id: 'foh', label: 'FOH', host: `127.0.0.1:${sim.port}`, headamps: true, timing: { pace: 0, ping: 200 } });
  client.start();
  try {
    await new Promise(r => client.once('filled', r));
    const consoles = { foh: client, mon: desk('mon') };
    const before = new Map(sim.values);
    const made = [];
    const ctx = ctxFor(consoles);
    const r = runTool('propose_changes', { title: 't', changes: [
      { console: 'foh', target: 'ch/5', setting: 'gain', change_db: 2, reason: 'r' },
      { console: 'foh', target: 'ch/5', setting: 'eq_hz', band: 3, value: 2500, reason: 'r' },
      { console: 'foh', target: 'ch/5', setting: 'eq_q', band: 3, value: 2, reason: 'r' },
      { console: 'foh', target: 'ch/5', setting: 'comp_ratio', choice: '4', reason: 'r' },
      { console: 'foh', target: 'ch/5', setting: 'gate', choice: 'on', reason: 'r' }] }, { ...ctx, propose: s => { const p = ctx.propose(s); made.push(p); return p; } });
    assert.equal(r.ok, true, r.error);
    const applier = new Applier({ clients: new Map([['foh', client]]), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-proc-')) });
    const done = await applier.apply(made[0].changes, { title: 't', by: 'test' });
    assert.equal(done.results.length, 5);
    assert.equal(done.landed, true, JSON.stringify(done.results.filter(x => !x.landed)));
    assert.equal(sim.values.get('/ch/05/dyn/ratio'), 6);
    assert.ok(Math.abs(decodeSetting(GAIN, sim.values.get('/headamp/004/gain')) - 26) < 0.01);
    const undone = await applier.undo(done.undoId, 'test');
    assert.equal(undone.restored, 5, JSON.stringify(undone));
    for (const [p, v] of before) if (typeof v === 'number') assert.ok(Math.abs(sim.values.get(p) - v) < 1e-5, p);
  } finally { client.stop(); await sim.stop(); }
});

test('the desk comes online before the processing is read, and a plan for it waits', async () => {
  const sim = await new X32Sim({ port: 0 }).start();
  const client = new X32Client({ id: 'foh', label: 'FOH', host: `127.0.0.1:${sim.port}`, headamps: true, timing: { pace: 0, ping: 200 } });
  const eq = processingPath(13, 'eq_gain', 2);
  client.start();
  try {
    await new Promise(r => client.once('synced', r));
    assert.deepEqual([client.status, client.filled, client.get(eq)], ['online', false, undefined]);
    assert.match(checkPlan([{ console: 'foh', path: eq, value: 0.52 }], (_, p) => client.get(p)).refused[0].reason, /hasn't been read/);
    const seen = [];
    client.on('change', c => seen.push(c));
    const { missing } = await new Promise(r => client.once('filled', r));
    assert.deepEqual([missing, client.filled, typeof client.get(eq), seen.length], [0, true, 'number', 0]);
  } finally { client.stop(); await sim.stop(); }
});
