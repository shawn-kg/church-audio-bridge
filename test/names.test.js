// Church, December 2026: Ask muted the aux keys when asked for the aux inputs named "Visual Comp",
// and said the keys didn't reach the mains when they go there through a subgroup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/ai/parse.js';
import { runTool, deskNames } from '../src/ai/tools.js';
import { SYSTEM, LIMITS } from '../src/ai/agent.js';
import { mirroredParams } from '../src/x32/params.js';
import { defaultValue } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

function church(cid, values = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps: cid === 'foh' })) v.set(p.path, defaultValue(p));
  for (const [k, x] of Object.entries({ ...CHURCH_PATCH[cid], ...values })) v.set(k, x);
  return { status: 'online', synced: true, info: {}, get: p => v.get(p), channelLevelDb: () => -20, busLevelDb: () => -20, matrixLevelDb: () => -20, mainLevelDb: () => -20, watchMeters() {} };
}
const noBus = ch => Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`/ch/${ch}/mix/${String(i + 1).padStart(2, '0')}/on`, 0]));
const noBusToMain = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`/bus/${String(i + 1).padStart(2, '0')}/mix/st`, 0]));
const DESK = {
  ...noBus('17'), ...noBusToMain,
  '/ch/17/config/name': 'Keys L', '/ch/18/config/name': 'Keys R', '/ch/21/config/name': 'Aux Keys L', '/ch/22/config/name': 'Aux Keys R',
  '/ch/17/mix/st': 0, '/ch/17/mix/03/on': 1, '/ch/17/mix/03/level': 0.75,
  '/bus/03/config/name': 'Band', '/bus/03/mix/st': 1, '/bus/03/mix/on': 1,
  '/auxin/05/config/name': 'Visual Comp', '/auxin/06/config/name': 'Visual Comp',
  '/dca/2/config/name': 'Instruments', '/mtx/03/config/name': 'Stream L'
};
const ctx = (values = DESK) => ({ consoles: { foh: church('foh', values), mon: church('mon') }, lockState: () => ({ on: false }), limitsOf: () => ({}) });
const run = (name, input, c = ctx()) => { const r = runTool(name, input, c); assert.equal(r.ok, true, r.error); return r.result; };
const names = (values = DESK) => deskNames(church('foh', values));
const hits = (t, n = names()) => { const r = parse(t, { names: n }); assert.equal(r.kind, 'changes', `${t}: ${JSON.stringify(r)}`); assert.deepEqual(r.notUnderstood, [], t); return r.input.changes.map(c => `${c.target} ${c.setting}`); };

const VISUAL = ['auxin/5 mute', 'auxin/6 mute'];
for (const t of ['mute Visual Comp', 'mute the auxiliary channels named Visual Comp', 'mute the auxliary channels named Visual Comp (Aux 5 and 6)', 'mute aux 5 and 6', 'mute aux in 5 and 6',
  'mute aux channels 5 and 6', 'mute aux 5-6', 'mute aux 5, 6', 'mute aux inputs 5 & 6', 'mute aux 5 and aux 6']) {
  test(`"${t}" is aux ins 5 and 6 only`, () => assert.deepEqual(hits(t), VISUAL));
}

test('"aux 5" is never input channel 5', () => assert.deepEqual(hits('mute aux channel 5'), ['auxin/5 mute']));

test('a list of channels is just those channels', () => {
  assert.deepEqual(hits('mute channels 13 and 15'), ['ch/13 mute', 'ch/15 mute']);
  assert.deepEqual(hits('mute channel 8 and 3 dB more bass'), ['ch/8 mute', 'ch/23 fader']);
  assert.deepEqual(hits('mute ch 1-3'), ['ch/1 mute', 'ch/2 mute', 'ch/3 mute']);
});

test('everything after "mute" is muted, up to the next action, and in the same place', () => {
  assert.deepEqual(hits('mute the keys, bass and click'), ['ch/17 mute', 'ch/18 mute', 'ch/23 mute', 'ch/4 mute']);
  assert.deepEqual(hits('mute the bass and click and unmute channel 8'), ['ch/23 mute', 'ch/4 mute', 'ch/8 unmute']);
  assert.deepEqual(hits('mute the click and bass up 3'), ['ch/4 mute', 'ch/23 fader']);
  const r = parse("mute the click and bass in Red's ears", { names: names() });
  assert.deepEqual(r.input.changes.map(c => [c.console, c.target, c.setting, c.bus]), [['mon', 'ch/4', 'send_off', 5], ['mon', 'ch/23', 'send_off', 5]]);
});

test('an L and R pair of strips is found by the name without L and R', () => {
  const d = { ...DESK, '/auxin/05/config/name': 'Vis Comp L', '/auxin/06/config/name': 'Vis Comp R' };
  assert.deepEqual(hits('mute vis comp', names(d)), VISUAL);
  assert.deepEqual(hits('mute vis comp r', names(d)), ['auxin/6 mute']);
});

test('aux keys, buses, DCAs and matrices are found by name', () => {
  assert.deepEqual(hits('mute the aux keys'), ['ch/21 mute', 'ch/22 mute']);
  assert.deepEqual(hits('mute the instruments'), ['dca/2 mute']);
  assert.deepEqual(hits('band down 2'), ['bus/3 fader']);
});

test('compressors and gain only work on input channels, whatever the strips are called', () => {
  assert.deepEqual(hits('turn on the comp on the keys'), ['ch/17 comp', 'ch/18 comp']);
  for (const t of ['more gain on Visual Comp', 'turn off the compressor on Visual Comp']) assert.equal(parse(t, { names: names() }).kind, 'unknown', t);
});

test('a name on two kinds of strip is asked about, unless the request says which', () => {
  const n = names({ ...DESK, '/ch/07/config/name': 'Visual Comp' });
  const r = parse('mute visual comp', { names: n });
  assert.equal(r.kind, 'unknown');
  assert.match(r.notUnderstood.join(' '), /Which "Visual Comp".*channel 7.*aux in 5/i);
  assert.deepEqual(hits('mute the aux inputs named visual comp', n), VISUAL);
  assert.deepEqual(hits('mute the channel named visual comp', n), ['ch/7 mute']);
});

test('a FOH bus or DCA name is not applied to someone\'s in-ear', () => {
  const r = parse("in Red's ears: instruments up 3", { names: names() });
  assert.equal(r.kind, 'unknown');
});

test('get_setup carries the desk names of aux ins, buses, DCAs and matrices, within the size limit', () => {
  const s = run('get_setup', {});
  assert.deepEqual(s.foh.aux_ins.filter(a => a.name).map(a => [a.aux_in, a.target, a.name]), [[5, 'auxin/5', 'Visual Comp'], [6, 'auxin/6', 'Visual Comp']]);
  assert.equal(s.foh.buses.find(b => b.bus === 3).name, 'Band');
  assert.equal(s.foh.dcas.find(d => d.dca === 2).name, 'Instruments');
  assert.equal(s.foh.matrices.find(m => m.matrix === 3).name, 'Stream L');
  assert.ok(JSON.stringify(s).length < LIMITS.maxResultChars, `${JSON.stringify(s).length} characters`);
});

test('get_channels says a channel reaches the mains through its subgroup', () => {
  const ch = c => run('get_channels', { console: 'foh', channels: [17] }, c).channels[0].main_route;
  const r = ch(ctx());
  assert.equal(r.reaches_main, true);
  assert.equal(r.direct, false);
  assert.deepEqual(r.through, ['Bus 3 (Band)']);
  assert.equal(ch(ctx({ ...DESK, '/ch/17/mix/03/on': 0 })).reaches_main, false);
  assert.equal(ch(ctx({ ...DESK, '/ch/17/mix/st': 1 })).direct, true);
});

test('a subgroup send has no level of its own, so its level is ignored', () => {
  const c = ctx({ ...DESK, '/ch/17/mix/03/level': 0, '/ch/17/mix/03/type': 5 });
  assert.equal(run('get_channels', { console: 'foh', channels: [17] }, c).channels[0].main_route.reaches_main, true);
  const w = JSON.stringify(run('diagnose_signal_path', { console: 'foh', channel: 17, destination: { type: 'main' } }, c));
  assert.doesNotMatch(w, /not assigned to main/);
});

test('all 32 channels fit in one answer to the AI', () => {
  // The longest it gets: 12-character names, two subgroups each, every DCA and mute group.
  const full = { ...DESK };
  for (let ch = 1; ch <= 32; ch++) {
    const p = `/ch/${String(ch).padStart(2, '0')}`;
    Object.assign(full, { [`${p}/config/name`]: `Long name ${ch}`, [`${p}/mix/st`]: 1, [`${p}/grp/dca`]: 255, [`${p}/grp/mute`]: 63 });
    for (const b of ['03', '05']) Object.assign(full, { [`${p}/mix/${b}/on`]: 1, [`${p}/mix/${b}/level`]: 0.75, [`/bus/${b}/mix/st`]: 1, [`/bus/${b}/config/name`]: 'Long bus nam' });
  }
  const r = run('get_channels', { console: 'foh' }, ctx(full));
  assert.equal(r.channels.length, 32);
  assert.match(r.channels[16].to_main, /^direct, Bus 3 \(Long bus nam\)/);
  const n = JSON.stringify(r).length;
  assert.ok(n < LIMITS.maxResultChars, `${n} characters`);
  assert.equal(run('get_channels', { console: 'foh' }).channels[16].to_main, 'Bus 3 (Band)');
});

test('the AI is told about aux ins, subgroups and asking when no name matches', () => {
  assert.match(SYSTEM, /auxin\/5/);
  assert.match(SYSTEM, /main_route/);
  assert.match(SYSTEM, /closest/);
});

test('two aux ins are coloured and named in one go', () => {
  assert.deepEqual(hits('make aux 5 and 6 blue'), ['auxin/5 color', 'auxin/6 color']);
  const r = parse('rename aux 5 to Vid L and aux 6 to Vid R', { names: names() });
  assert.deepEqual(r.input?.changes.map(c => [c.target, c.name]), [['auxin/5', 'Vid L'], ['auxin/6', 'Vid R']]);
});
