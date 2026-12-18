import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from '../src/troubleshoot.js';
import { mirroredParams } from '../src/x32/params.js';
import { faderToDb, dbToFader } from '../src/x32/law.js';

// A console stand-in: every setting at a sensible default, levels set per test.
function fakeConsole({ headamps = false, values = {}, levels = {}, bus = {}, status = 'online' } = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps })) {
    const d = { on: 1, fader: 0.75, sendOn: 1, send: 0, name: '', color: 0, gain: 0.5, phantom: 0, toMain: 0, dca: 0 }[p.kind];
    v.set(p.path, d);
  }
  // FOH-like routing: bus 6 is the vocal subgroup, feeding main.
  v.set('/bus/06/mix/st', 1);
  v.set('/bus/06/config/name', 'Vocal Subgrp');
  for (const [k, x] of Object.entries(values)) v.set(k, x);
  return {
    status,
    get: p => v.get(p),
    channelLevelDb: ch => (ch in levels ? levels[ch] : -20),
    busLevelDb: b => (b in bus ? bus[b] : -20),
    matrixLevelDb: () => -20,
    mainLevelDb: () => -20
  };
}
const firstProblem = r => r.steps.find(s => s.status === 'problem');

test('a silent channel points to the physical checks, in signal order', () => {
  const foh = fakeConsole({ headamps: true, levels: { 13: -Infinity } });
  const r = diagnose({ problem: 'channel', channel: 13 }, { foh, mon: fakeConsole() });
  assert.match(firstProblem(r).detail, /no signal/);
  const byHand = r.steps.filter(s => s.status === 'check').map(s => s.title);
  assert.deepEqual(byHand, ['Red SLXD+ mic switched on, batteries charged', 'Red receiver in the snake room shows signal', 'Receiver into the main snake, input 13']);
  assert.match(r.verdict, /^Found it/);
});

test('missing 48V is named when a channel that needs it is silent', () => {
  const foh = fakeConsole({ headamps: true, levels: { 23: -Infinity }, values: { '/headamp/022/phantom': 0 } });
  const r = diagnose({ problem: 'channel', channel: 23 }, { foh, mon: fakeConsole() });
  const s = r.steps.find(x => x.title === '48V phantom power');
  assert.equal(s.status, 'problem');
  assert.match(s.fix, /Turn on 48V for channel 23/);
});

test('a channel with signal but a muted DCA finds the DCA', () => {
  const foh = fakeConsole({ headamps: true, values: { '/ch/13/grp/dca': 0b10, '/dca/2/on': 0, '/dca/2/config/name': 'Vocals', '/ch/13/mix/06/on': 1, '/ch/13/mix/06/level': 0.75 } });
  const r = diagnose({ problem: 'channel', channel: 13 }, { foh, mon: fakeConsole() });
  assert.equal(firstProblem(r).title, 'DCA 2 (Vocals) mute');
  assert.ok(r.steps.some(s => s.title === 'Bus 6 (Vocal Subgrp) mute' && s.status === 'ok'), 'its subgroup is checked too');
});

test('a channel routed nowhere is reported', () => {
  const foh = fakeConsole({ headamps: true, values: { '/ch/19/mix/06/on': 0 } });
  const r = diagnose({ problem: 'channel', channel: 19 }, { foh, mon: fakeConsole() });
  assert.equal(firstProblem(r).title, 'Route to the main mix');
});

test("an in-ear problem: the singer's send turned down in their mix", () => {
  const mon = fakeConsole({ values: { '/ch/15/mix/07/level': 0 } });
  const r = diagnose({ problem: 'inear', person: 'blue' }, { foh: fakeConsole({ headamps: true }), mon });
  assert.equal(firstProblem(r).title, "Blue's mic level in their mix");
  assert.ok(r.steps.some(s => s.title.startsWith('Pack and transmitter on the same channel')));
});

test('an in-ear problem where FOH hears the mic but the monitor X32 does not points to AES50', () => {
  const mon = fakeConsole({ levels: { 13: -Infinity } });
  const r = diagnose({ problem: 'inear', person: 'red' }, { foh: fakeConsole({ headamps: true }), mon });
  assert.match(firstProblem(r).fix, /AES50/);
});

test('nothing from the speakers: a muted PA matrix is found', () => {
  const foh = fakeConsole({ headamps: true, values: { '/mtx/02/mix/on': 0, '/mtx/02/config/name': 'FOH PA' } });
  const r = diagnose({ problem: 'room' }, { foh, mon: fakeConsole() });
  assert.equal(firstProblem(r).title, 'Matrix 2 (FOH PA) mute');
});

test('a console that is not answering is reported, not guessed', () => {
  const r = diagnose({ problem: 'stream' }, { foh: fakeConsole({ status: 'offline' }), mon: fakeConsole() });
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].status, 'unknown');
  assert.match(r.verdict, /could not be made/);
});

/* ---------- fixes ---------- */

test('a muted DCA comes with the fix, and routing is left to the desk', () => {
  const foh = fakeConsole({ headamps: true, values: { '/ch/13/grp/dca': 0b10, '/dca/2/on': 0, '/ch/13/mix/06/on': 1, '/ch/13/mix/06/level': 0.75 } });
  const r = diagnose({ problem: 'channel', channel: 13 }, { foh, mon: fakeConsole() });
  assert.deepEqual(r.fixes.map(f => [f.console, f.path, f.value]), [['foh', '/dca/2/on', 1]]);
  assert.deepEqual(r.byHand, []);

  const r2 = diagnose({ problem: 'channel', channel: 19 }, { foh: fakeConsole({ headamps: true, values: { '/ch/19/mix/06/on': 0 } }), mon: fakeConsole() });
  assert.equal(r2.fixes.length, 0);
  assert.match(r2.byHand[0], /leaves routing to the desk/);
});

test('missing 48V comes with a fix that turns it on', () => {
  const foh = fakeConsole({ headamps: true, levels: { 23: -Infinity }, values: { '/headamp/022/phantom': 0 } });
  const r = diagnose({ problem: 'channel', channel: 23 }, { foh, mon: fakeConsole() });
  assert.deepEqual(r.fixes.map(f => [f.path, f.value]), [['/headamp/022/phantom', 1]]);
});

test('a pulled-down in-ear send goes back to its last level from the history, or -10 dB', () => {
  const mon = fakeConsole({ values: { '/ch/15/mix/07/level': 0 } });
  const consoles = { foh: fakeConsole({ headamps: true }), mon };
  let r = diagnose({ problem: 'inear', person: 'blue' }, consoles);
  assert.equal(r.fixes[0].console, 'mon');
  assert.equal(r.fixes[0].path, '/ch/15/mix/07/level');
  assert.ok(Math.abs(faderToDb(r.fixes[0].value) + 10) < 0.01);
  assert.match(r.steps.find(s => s.change).fix, /no earlier level/);

  r = diagnose({ problem: 'inear', person: 'blue' }, consoles, { lastLevel: (cid, p) => (cid === 'mon' && p === '/ch/15/mix/07/level' ? dbToFader(-4) : undefined) });
  assert.ok(Math.abs(faderToDb(r.fixes[0].value) + 4) < 0.01);
  assert.match(r.steps.find(s => s.change).fix, /where it was before/);
});

test('a main fader remembered above 0 dB is only brought back to 0 dB', () => {
  const foh = fakeConsole({ headamps: true, values: { '/main/st/mix/fader': 0 } });
  const r = diagnose({ problem: 'room' }, { foh, mon: fakeConsole() }, { lastLevel: () => dbToFader(3) });
  assert.equal(r.fixes[0].path, '/main/st/mix/fader');
  assert.equal(r.fixes[0].value, dbToFader(0));
});
