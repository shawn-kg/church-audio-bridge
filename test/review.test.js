// Faults found by the review of the 2027-01-02 pull requests, one test each.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parse } from '../src/ai/parse.js';
import { checkPlan } from '../src/safety/rules.js';
import { press } from '../src/companion.js';
import { linkFault } from '../src/x32/routing.js';
import { OUT_BLOCKS } from '../src/x32/patch.js';
import { PROCESSING, encodeSetting, processingPath } from '../src/x32/processing.js';
import { buildRestore } from '../src/restore.js';
import { runTool } from '../src/ai/tools.js';
import { dbToFader } from '../src/x32/law.js';
import { mirroredParams } from '../src/x32/params.js';
import { X32Client } from '../src/x32/client.js';
import { defaultValue, X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

const desk = (cid, more = {}) => ({ ...Object.fromEntries(mirroredParams({ headamps: cid === 'foh' }).map(p => [p.path, defaultValue(p)])), ...CHURCH_PATCH[cid], ...more });
const enc = (id, x) => encodeSetting(PROCESSING[id], x);
const plan = (changes, v, o) => checkPlan(changes, (_, p) => v[p], o);
const ch13 = id => processingPath(13, id);

test('a channel range is never read as a value', () => {
  const r = parse('turn on the low cut on channels 13 to 24');
  assert.deepEqual(r.input.changes.map(c => [c.target, c.setting, c.choice]), Array.from({ length: 12 }, (_, i) => [`ch/${i + 13}`, 'low_cut', 'on']));
  assert.equal(parse('trim on channels 1 to 4').kind, 'unknown');
  const v = parse('low cut on channels 13 to 15 to 100 hz').input.changes.filter(c => c.setting === 'low_cut_hz');
  assert.deepEqual(v.map(c => [c.target, c.value]), [['ch/13', 100], ['ch/14', 100], ['ch/15', 100]]);
  assert.match(parse('gain on channels 13 and 15 to 18').notUnderstood[0], /15 to 18/);
  assert.equal(parse('gain on channel 13 to 30').input.changes[0].value, 30);
});

test('switching on a compressor counts the make-up gain it has stored', () => {
  const on = { console: 'foh', path: ch13('comp'), value: 1 };
  const v = db => desk('foh', { [ch13('comp')]: 0, [ch13('comp_makeup')]: enc('comp_makeup', db) });
  assert.match(plan([on], v(24)).refused[0].reason, /24 dB of make-up gain/);
  assert.match(plan([on], v(4)).allowed[0].confirmText, /adds 4 dB/);
  assert.equal(plan([on], v(0)).needsConfirm, false);
  const trim = { console: 'foh', path: ch13('trim'), value: enc('trim', 4) };
  const now = desk('foh', { ...v(4), [ch13('trim')]: enc('trim', 0) });
  assert.match(plan([trim, on], now).refused[0].reason, /other gain changes/);
  // Turned up first while it's off, it counts once, when it comes on.
  const up = { console: 'foh', path: ch13('comp_makeup'), value: enc('comp_makeup', 6) };
  assert.equal(plan([up, on], v(2)).refused.length, 0);
  const mix = { '/bus/05/dyn/on': 0, '/bus/05/dyn/mgain': enc('comp_makeup', 20) };
  assert.match(plan([{ console: 'mon', path: '/bus/05/dyn/on', value: 1 }], mix).refused[0].reason, /20 dB/);
  assert.match(plan([{ console: 'mon', path: '/bus/05/dyn/on', value: 1 }], { '/bus/05/dyn/on': 0 }).refused[0].reason, /hasn't been read/);
});

test('gain on a channel the same plan patches elsewhere is refused', () => {
  const v = desk('foh');
  const c = { label: 'FOH X32', status: 'online', synced: true, get: p => v[p] };
  const go = routing => {
    let setup = null;
    const ctx = { consoles: { foh: c, mon: null }, lockState: () => ({ on: false }), limitsOf: () => ({ stepMaxDb: 10, faderMaxDb: 5, mainMaxDb: 0, confirm: [], phantomLocked: [] }), propose: s => { setup = s; return { id: 'x', changes: s.changes, refused: s.refused, steps: [] }; } };
    const r = runTool('propose_changes', { title: 't', changes: [{ console: 'foh', target: 'ch/13', setting: 'gain', change_db: 3, reason: 'r' }], routing }, ctx);
    assert.equal(r.ok, true, JSON.stringify(r));
    return setup;
  };
  const s = go([{ console: 'foh', point: 'ch/13', from: 'In 05', reason: 'r' }]);
  assert.deepEqual(s.changes.map(x => x.path), ['/ch/13/config/source']);
  assert.match(s.refused[0].reason, /patch first/);
  assert.equal(go([{ console: 'foh', point: 'ch/14', from: 'In 05', reason: 'r' }]).changes.length, 2);
});

test('an aux output carried by the link is protected', () => {
  const v = desk('foh', { '/config/routing/AES50A/33-40': OUT_BLOCKS.indexOf('AUX1-6/Mon') });
  assert.match(linkFault('foh', p => v[p], '/outputs/aux/01/src', 5), /slot 33/);
  assert.equal(linkFault('foh', p => desk('foh')[p], '/outputs/aux/01/src', 5), null);
});

test('a snapshot puts a gate back whole or not at all, and switches it on last', () => {
  const snap = more => ({ time: '2026-12-27T19:10:00Z', consoles: { foh: { values: desk('foh', { [ch13('gate')]: 1, ...more }) } } });
  const now = desk('foh', { [ch13('gate')]: 0, [ch13('gate_threshold')]: enc('gate_threshold', -8) });
  const build = s => plan(buildRestore(s, 'foh', ['processing'], { get: p => now[p] }).changes, now);
  const far = build(snap({ [ch13('gate_threshold')]: enc('gate_threshold', -48) }));
  assert.deepEqual(far.allowed.map(c => c.path), []);
  assert.match(far.refused.find(c => c.path === ch13('gate')).reason, /Left out with the rest of channel 13's gate/);
  const near = build(snap({ [ch13('gate_threshold')]: enc('gate_threshold', -12) }));
  assert.deepEqual(near.allowed.map(c => c.path), [ch13('gate_threshold'), ch13('gate')]);
});

test('a pair linked since the snapshot is refused when its two sides differ', () => {
  const linked = { '/config/chlink/17-18': 1, '/config/linkcfg/fdrmute': 1, '/config/linkcfg/dyn': 1, '/ch/17/mix/fader': dbToFader(-8), '/ch/18/mix/fader': dbToFader(-8) };
  const now = desk('foh', linked);
  const go = (a, b, more = {}) => buildRestore({ time: '2026-12-27T19:10:00Z', consoles: { foh: { values: desk('foh', { ...linked, '/ch/17/mix/fader': dbToFader(a), '/ch/18/mix/fader': dbToFader(b), ...more }) } } }, 'foh', ['levels', 'processing'], { get: p => now[p] });
  const r = go(0, -5);
  assert.deepEqual(r.changes, []);
  assert.match(r.refused[0].reason, /Channels 17 and 18 are linked now.*Unlink them/);
  assert.equal(go(-5, -5).changes.length, 2);
  // Different thresholds leave the gates' switches out as well.
  const g = go(-8, -8, { '/ch/17/gate/on': 1, '/ch/18/gate/on': 1, '/ch/17/gate/thr': enc('gate_threshold', -40), '/ch/18/gate/thr': enc('gate_threshold', -30) });
  assert.deepEqual(g.changes, []);
});

test('a press Companion never answers says it may have been pressed', async () => {
  const deck = http.createServer(req => req.socket.destroy());
  await new Promise(r => deck.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${deck.address().port}`;
  try {
    await assert.rejects(press(url, '1/0/1'), e => e.maybe === true && /may or may not/.test(e.message));
  } finally { await new Promise(r => deck.close(r)); }
  await assert.rejects(press(url, '1/0/1'), e => !e.maybe);
});

test('after a dropout, an EQ value counts as unread until the desk has sent it again', async () => {
  const sim = await new X32Sim({ port: 0, name: 'MON' }).start();
  const c = new X32Client({ id: 'mon', label: 'mon', host: `127.0.0.1:${sim.port}`, timing: { pace: 0, ping: 200 } });
  const path = processingPath(13, 'eq_gain', 2);
  try {
    const first = new Promise(r => c.once('filled', r));
    c.start();
    await first;
    const old = c.get(path);
    assert.notEqual(old, undefined);
    sim.values.set(path, 0.25); // changed at the desk while the bridge couldn't hear it
    const seen = [];
    const changes = [];
    c.on('change', x => changes.push(x));
    c.once('synced', () => seen.push(c.get(path), path in c.snapshot()));
    const again = new Promise(r => c.once('filled', r));
    c._sync();
    await again;
    assert.deepEqual(seen, [undefined, false]);
    assert.equal(c.get(path), 0.25);
    assert.equal(changes.find(x => x.path === path).from, old, 'still reported against the old value');
  } finally { c.stop(); await sim.stop(); }
});
