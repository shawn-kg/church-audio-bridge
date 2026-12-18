import test from 'node:test';
import assert from 'node:assert/strict';
import { walk } from '../src/diagnose/path.js';
import { mirroredParams } from '../src/x32/params.js';

// A console with the whole patch read, as the bridge mirrors it: channel N from local input N.
function patched({ values = {}, levels = {}, status = 'online' } = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps: true })) {
    const n = Number((p.path.match(/\/(\d+)\//) || [])[1] || 0);
    const d = {
      on: 1, fader: 0.75, sendOn: 1, send: 0.5, name: '', gain: 0.5, phantom: 0, toMain: 1, dca: 0,
      source: n, routeIn: { '1-8': 0, '9-16': 1, '17-24': 2, '25-32': 3 }[p.path.split('/').pop()],
      haIndex: n < 32 ? n : -1, tap: 3, gateOn: 0, insertOn: 0, insertSel: 0,
      outSrc: p.path.startsWith('/outputs/main/') ? 3 + n : 0
    }[p.kind];
    v.set(p.path, d);
  }
  for (const [k, x] of Object.entries(values)) v.set(k, x);
  return {
    status,
    get: p => v.get(p),
    channelLevelDb: ch => (ch in levels ? levels[ch] : -20),
    busLevelDb: () => -20,
    matrixLevelDb: () => -20,
    mainLevelDb: () => -20
  };
}
const problems = r => r.steps.filter(s => s.status === 'problem');

test('every stage is ok on a healthy console, and the patch is named', () => {
  const r = walk({ foh: patched() }, { console: 'foh', channel: 13 });
  assert.equal(problems(r).length, 0);
  assert.equal(r.stopped, false);
  assert.match(r.steps.find(s => s.stage === 'patch').detail, /takes In 13 from the console's own inputs, preamp 012/);
  assert.deepEqual(r.findings, []);
});

test('48V follows the patch: channel 12 on AES50 A input 4 means preamp 035', () => {
  const foh = patched({ levels: { 12: -Infinity }, values: { '/ch/12/config/source': 12, '/config/routing/IN/9-16': 4, '/-ha/11/index': 35, '/headamp/035/phantom': 0 } });
  // Channel 12 (Joji) doesn't need 48V in the setup notes; channel 23 (bass) does.
  const foh23 = patched({ levels: { 23: -Infinity }, values: { '/config/routing/IN/17-24': 4, '/-ha/22/index': 38, '/headamp/038/phantom': 0, '/headamp/022/phantom': 1 } });
  const r = walk({ foh: foh23 }, { console: 'foh', channel: 23 });
  const p = r.steps.find(s => s.title === '48V phantom power');
  assert.equal(p.status, 'problem');
  assert.equal(p.change.path, '/headamp/038/phantom');
  assert.ok(r.stopped);
  assert.ok(!walk({ foh }, { console: 'foh', channel: 12 }).steps.some(s => s.title === '48V phantom power'));
});

test('a channel from the card points at SuperRack, and has no preamp to check', () => {
  const foh = patched({ levels: { 5: -Infinity }, values: { '/config/routing/IN/1-8': 16, '/-ha/04/index': -1 } });
  const r = walk({ foh }, { console: 'foh', channel: 5 });
  assert.ok(r.steps.some(s => s.title === 'SuperRack (the card)' && s.status === 'check'));
  assert.ok(!r.steps.some(s => s.stage === 'preamp'));
});

test('a source set to off stops the walk and is left to the desk', () => {
  const r = walk({ foh: patched({ values: { '/ch/07/config/source': 0 } }) }, { console: 'foh', channel: 7 });
  assert.equal(problems(r)[0].title, 'Input patch');
  assert.equal(problems(r)[0].change, undefined);
  assert.match(problems(r)[0].fix, /leaves routing to the desk/);
});

test('a gate with its threshold above the signal is found, but not changed', () => {
  const foh = patched({ levels: { 13: -40 }, values: { '/ch/13/gate/on': 1, '/ch/13/gate/thr': 0.75 } }); // -20 dB
  const r = walk({ foh }, { console: 'foh', channel: 13 });
  const g = problems(r)[0];
  assert.equal(g.stage, 'gate');
  assert.equal(g.change, undefined);
  assert.equal(r.findings[0].severity, 'problem');
  assert.match(r.findings[0].suggestedFix, /gate threshold/);
});

test("a send's DCA fader matters only when the send is after the fader", () => {
  const values = { '/ch/15/grp/dca': 0b1, '/dca/1/fader': 0 };
  const pre = walk({ mon: patched({ values }) }, { console: 'mon', channel: 15, dest: { bus: 7 } });
  assert.equal(problems(pre).length, 0);
  const post = walk({ mon: patched({ values: { ...values, '/ch/15/mix/07/type': 4 } }) }, { console: 'mon', channel: 15, dest: { bus: 7 } });
  assert.deepEqual(problems(post).map(s => s.title), ['DCA 1 fader']);
  assert.equal(post.findings[0].change.path, '/dca/1/fader');
});

test('an in-ear output patched to the wrong mix is found and left to the desk', () => {
  const mon = patched({ values: { '/outputs/main/03/src': 3 + 2 } });
  const r = walk({ mon }, { console: 'mon', channel: 15, dest: { bus: 7 }, person: 'Blue', output: 3 });
  const s = problems(r)[0];
  assert.equal(s.title, 'Output 3 patch');
  assert.match(s.detail, /carries Bus 02, not mix 7/);
  assert.equal(s.change, undefined);
});

test('a matrix destination checks the matrix', () => {
  const r = walk({ foh: patched({ values: { '/mtx/03/mix/on': 0 } }) }, { console: 'foh', channel: 13, dest: { mtx: 3 } });
  assert.deepEqual(problems(r).map(s => s.change.path), ['/mtx/03/mix/on']);
});

test('a console that is not answering is reported, not guessed', () => {
  const r = walk({ mon: patched({ status: 'offline' }) }, { console: 'mon', channel: 15, dest: { bus: 7 } });
  assert.equal(r.steps.length, 1);
  assert.equal(r.findings[0].severity, 'unknown');
});
