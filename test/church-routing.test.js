import test from 'node:test';
import assert from 'node:assert/strict';
import { walk } from '../src/diagnose/path.js';
import { diagnose, p16Choices } from '../src/troubleshoot.js';
import { mirroredParams } from '../src/x32/params.js';
import { defaultValue } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

// Both consoles as the simulator starts them, with the church's patch on top.
function church(cid, { values = {}, levels = {}, status = 'online' } = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps: cid === 'foh' })) v.set(p.path, defaultValue(p));
  for (const [k, x] of Object.entries({ ...CHURCH_PATCH[cid], ...values })) v.set(k, x);
  return { status, get: p => v.get(p), channelLevelDb: ch => (ch in levels ? levels[ch] : -20), busLevelDb: () => -20, matrixLevelDb: () => -20, mainLevelDb: () => -20 };
}
const problems = r => r.steps.filter(s => s.status === 'problem');

test("a singer's mic on the monitor X32 is followed back over AES50 A to FOH's input", () => {
  const r = walk({ foh: church('foh'), mon: church('mon') }, { console: 'mon', channel: 15, dest: { bus: 7 }, person: 'Blue', output: 3 });
  assert.match(r.steps.find(s => s.title === 'Input patch').detail, /takes In 15 from user inputs \(AES50 A 15\)/);
  assert.match(r.steps.find(s => s.stage === 'link').detail, /FOH X32 sends its local input 15 \(its channel 15, Blue\) on AES50 A 15/);
  assert.equal(problems(r).length, 0);
  assert.match(r.steps.find(s => s.title === 'Output 3 patch').detail, /carries mix 7/);
});

test('FOH hears it, the monitor X32 does not: the AES50 cable, compared on the right FOH channel', () => {
  // FOH's input 15 is on FOH channel 20 here (a moved patch); the monitor X32's channel 15 still takes AES50 A 15.
  const foh = church('foh', { values: { '/ch/20/config/source': 15, '/ch/15/config/source': 0, '/-ha/19/index': 14, '/-ha/14/index': -1 }, levels: { 15: -Infinity, 20: -18 } });
  const r = walk({ foh, mon: church('mon', { levels: { 15: -Infinity } }) }, { console: 'mon', channel: 15, dest: { bus: 7 } });
  assert.match(problems(r)[0].detail, /hears it on its channel 20/);
  assert.match(problems(r)[0].fix, /AES50 cable/);
});

test('FOH sending the wrong block on AES50 A is found and left to the desk', () => {
  const foh = church('foh', { values: { '/config/routing/AES50A/9-16': 20 } }); // OUT1-8 instead of the inputs
  const r = walk({ foh, mon: church('mon') }, { console: 'mon', channel: 13, dest: { bus: 5 } });
  const p = problems(r)[0];
  assert.equal(p.stage, 'link');
  assert.match(p.detail, /sends output 5 on AES50 A 13/);
  assert.equal(p.change, undefined);
});

test('with Waves on, the vocals reach the monitor X32 from the card, and SuperRack is named', () => {
  const foh = church('foh', { values: { '/config/routing/AES50A/9-16': 17 } }); // CARD9-16
  const r = walk({ foh, mon: church('mon', { levels: { 14: -Infinity } }) }, { console: 'mon', channel: 14, dest: { bus: 6 } });
  assert.match(r.steps.find(s => s.stage === 'link').detail, /sends card 14 on AES50 A 14: the signal back from SuperRack/);
  assert.match(problems(r)[0].fix, /SuperRack/);
});

test('an in-ear output patched away from its mix on the XLR routing is found', () => {
  const mon = church('mon', { values: { '/config/routing/OUT/1-4': 5 } }); // outputs 1-4 play AES50 A 9-12
  const r = walk({ foh: church('foh'), mon }, { console: 'mon', channel: 13, dest: { bus: 5 }, output: 1 });
  assert.match(problems(r)[0].detail, /XLR output 1 plays AES50 A 9/);
});

test('a wedge: the return over AES50 to FOH output 2 is checked, and a broken return is found', () => {
  let r = diagnose({ problem: 'wedge', wedge: 'left' }, { foh: church('foh'), mon: church('mon') });
  assert.match(r.steps.find(s => s.title === 'Mix 11 back at FOH').detail, /output 10, crosses on AES50 A 10 and plays from FOH output 2/);
  assert.equal(problems(r).length, 0);
  r = diagnose({ problem: 'wedge', wedge: 'right' }, { foh: church('foh', { values: { '/config/routing/OUT/1-4': 20 } }), mon: church('mon') });
  assert.equal(problems(r)[0].title, 'Mix 12 back at FOH');
  assert.equal(r.fixes.length, 0);
});

test('P16: one channel missing follows it from the P16 out to the singer mic and its mute', () => {
  const mon = church('mon', { values: { '/ch/13/mix/on': 0 } });
  const r = diagnose({ problem: 'p16', p16: 'slot:1' }, { foh: church('foh'), mon });
  assert.equal(problems(r)[0].title, 'Channel 13 on the monitor X32');
  assert.deepEqual(r.fixes.map(f => [f.console, f.path, f.value]), [['mon', '/ch/13/mix/on', 1]]);
  assert.ok(r.steps.some(s => s.title === 'On the P16: channel 1 up and not muted'));
});

test("P16: a pre-fader tap without the mute ignores the channel's mute; a post-fader one checks the fader and DCA", () => {
  let r = diagnose({ problem: 'p16', p16: 'slot:3' }, { foh: church('foh'), mon: church('mon', { values: { '/outputs/p16/03/pos': 6, '/ch/15/mix/on': 0 } }) });
  assert.equal(problems(r).length, 0);
  assert.match(r.steps.find(s => s.title === 'P16 channel 3').detail, /don't affect it/);
  r = diagnose({ problem: 'p16', p16: 'slot:3' }, { foh: church('foh'), mon: church('mon', { values: { '/outputs/p16/03/pos': 8, '/ch/15/grp/dca': 1, '/dca/1/fader': 0 } }) });
  assert.deepEqual(problems(r).map(s => s.title), ['DCA 1 fader']);
});

test('P16: a channel with no source, a bus channel, and a whole P16', () => {
  let r = diagnose({ problem: 'p16', p16: 'slot:9' }, { foh: church('foh'), mon: church('mon', { values: { '/outputs/p16/09/src': 0 } }) });
  assert.match(r.byHand[0], /Routing → P16 Out channel 9/);
  r = diagnose({ problem: 'p16', p16: 'slot:12' }, { foh: church('foh'), mon: church('mon', { values: { '/bus/13/mix/on': 0 } }) });
  assert.equal(problems(r)[0].title, 'Mix 13 master mute');
  r = diagnose({ problem: 'p16', p16: 'player:auxKeys' }, { foh: church('foh'), mon: church('mon') });
  assert.match(r.steps.find(s => s.stage === 'output').detail, /sends 16 of 16 channels/);
  assert.ok(r.steps.some(s => s.title === 'Keys P16 on and connected'));
  r = diagnose({ problem: 'p16', p16: 'all' }, { foh: church('foh'), mon: church('mon', { values: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`/outputs/p16/${String(i + 1).padStart(2, '0')}/src`, 0])) }) });
  assert.match(problems(r)[0].detail, /Every P16 channel is off/);
});

test('the P16 question lists what each P16 channel carries now', () => {
  const choices = p16Choices({ foh: church('foh'), mon: church('mon') });
  assert.equal(choices.find(c => c.id === 'slot:3').label, 'P16 channel 3: channel 15 (Blue)');
  assert.equal(choices.find(c => c.id === 'slot:12').label, 'P16 channel 12: mix 13');
  assert.equal(choices.filter(c => c.group === 'A whole P16').length, 7);
});
