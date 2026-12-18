import test from 'node:test';
import assert from 'node:assert/strict';
import { dbToFader } from '../src/x32/law.js';
import { check, checkPlan } from '../src/safety/rules.js';
import { limitsFor, cleanSafety, CEILINGS } from '../src/safety/limits.js';
import { channelInput, channelsOnHeadamp, sourceName, outSrcName, IN_BLOCKS, OUT_BLOCKS, aes50Slot, physicalOut, userSourceName, OUT_LOCAL_A, OUT_LOCAL_B } from '../src/x32/patch.js';
import { describe, formatValue } from '../src/x32/params.js';

const fake = values => ({ get: p => values[p] });

test('the safety settings can only make a console stricter', () => {
  const l = limitsFor({ safety: { foh: { faderMaxDb: 12, stepMaxDb: 40, mainMaxDb: 6, phantomLocked: [3, '4', 99, 3], confirm: ['main', 'nonsense'] } } }, 'foh');
  assert.equal(l.faderMaxDb, CEILINGS.faderMaxDb, 'a higher fader limit is ignored');
  assert.equal(l.stepMaxDb, CEILINGS.stepMaxDb);
  assert.equal(l.mainMaxDb, CEILINGS.mainMaxDb);
  assert.deepEqual(l.phantomLocked, [3, 4]);
  assert.deepEqual(l.confirm, ['main']);
  const tight = limitsFor({ safety: { mon: { faderMaxDb: -3, stepMaxDb: 6 } } }, 'mon');
  assert.equal(tight.faderMaxDb, -3);
  assert.equal(tight.stepMaxDb, 6);
  assert.deepEqual(limitsFor(undefined, 'foh'), { ...CEILINGS, phantomLocked: [], confirm: [] });
  assert.deepEqual(cleanSafety({ foh: { phantomLocked: [5], faderMaxDb: 20 } }).foh, { phantomLocked: [5], confirm: [], faderMaxDb: 5 });
});

test('the rules use each console\'s limits', () => {
  const limits = limitsFor({ safety: { mon: { faderMaxDb: 0, stepMaxDb: 6 } } }, 'mon');
  assert.match(check({ console: 'mon', path: '/ch/05/mix/05/level', value: dbToFader(3) }, { limits }).reason, /Above 0 dB/);
  assert.match(check({ console: 'mon', path: '/ch/05/mix/05/level', value: dbToFader(-2) }, { limits, current: dbToFader(-10) }).reason, /limit is 6 dB/);
  assert.equal(check({ console: 'mon', path: '/ch/05/mix/05/level', value: dbToFader(-5) }, { limits, current: dbToFader(-10) }).ok, true);
});

test('48V locked for a channel is refused, following the patch to the right preamp', () => {
  const limits = limitsFor({ safety: { foh: { phantomLocked: [12] } } }, 'foh');
  // Channel 12 comes from a stage box: In 12 is in block 9-16, patched to AES50 A 1-8, so preamp 32 + 3 = 35.
  const c = fake({ '/ch/12/config/source': 12, '/config/routing/IN/9-16': 4 });
  assert.equal(channelInput(c, 12).headamp, 35);
  const r = checkPlan([{ console: 'foh', path: '/headamp/035/phantom', value: 1 }, { console: 'foh', path: '/headamp/011/phantom', value: 1 }],
    () => 0, { limitsOf: () => limits, phantomChannelsOf: (cid, h) => channelsOnHeadamp(c, h) });
  assert.deepEqual(r.refused.map(x => x.reason), ['48V is locked for channel 12 in the safety settings.']);
  assert.deepEqual(r.allowed.map(x => x.path), ['/headamp/011/phantom'], 'preamp 11 feeds nothing locked here');
});

test('kinds the settings name always need the tick box', () => {
  const limits = limitsFor({ safety: { foh: { confirm: ['dca'] } } }, 'foh');
  const r = checkPlan([{ console: 'foh', path: '/dca/1/on', value: 1 }], () => 0, { limitsOf: () => limits });
  assert.equal(r.needsConfirm, true);
  assert.equal(checkPlan([{ console: 'foh', path: '/ch/01/mix/on', value: 1 }], () => 0, { limitsOf: () => limits }).needsConfirm, false);
});

test('the patch: where a channel comes from and which preamp feeds it', () => {
  assert.equal(IN_BLOCKS.length, 24);
  assert.equal(OUT_BLOCKS.length, 36);
  // Local input, worked out from the block when the console hasn't said.
  assert.deepEqual(channelInput(fake({ '/ch/03/config/source': 3, '/config/routing/IN/1-8': 0 }), 3), { source: 'In 03', headamp: 2, known: true, input: 3, block: 'AN1-8', place: "the console's own inputs", via: { kind: 'AN', n: 3, label: 'local input 3' } });
  // The monitor X32 as at church: user in 15 = AES50 A 15, i.e. FOH's input 15 coming over the link.
  const mon = channelInput(fake({ '/ch/15/config/source': 15, '/config/routing/IN/9-16': 21, '/config/userrout/in/15': 47 }), 15);
  assert.equal(mon.block, 'UIN9-16');
  assert.deepEqual(mon.via, { kind: 'A', n: 15, label: 'AES50 A 15' });
  assert.equal(mon.headamp, 46);
  // The console's own answer wins.
  assert.equal(channelInput(fake({ '/ch/03/config/source': 3, '/config/routing/IN/1-8': 0, '/-ha/02/index': 7 }), 3).headamp, 7);
  // From the card (SuperRack): no preamp.
  const card = channelInput(fake({ '/ch/09/config/source': 9, '/config/routing/IN/9-16': 17, '/-ha/08/index': -1 }), 9);
  assert.equal(card.block, 'CARD9-16');
  assert.equal(card.headamp, null);
  // A channel taking a bus or USB has no preamp either.
  assert.equal(channelInput(fake({ '/ch/30/config/source': 39 }), 30).headamp, null);
  // No patch read (older state): channel N = local input N, as before.
  assert.equal(channelInput(fake({}), 13).headamp, 12);
  assert.equal(sourceName(0), 'off');
  assert.equal(sourceName(45), 'FX 3L');
  assert.equal(sourceName(56), 'Bus 08');
  assert.equal(outSrcName(20), 'Matrix 1');
  assert.equal(outSrcName(76), 'Talkback');
});

test('patch changes read well in the history', () => {
  assert.equal(describe('/config/routing/IN/9-16'), 'Input routing, inputs 9-16');
  assert.equal(formatValue('routeIn', 17), 'CARD9-16');
  assert.equal(describe('/ch/13/mix/05/type'), 'Ch 13 sends to buses 5–6: tap point');
  assert.equal(formatValue('tap', 4), 'post-fader');
  assert.equal(describe('/ch/13/gate/on'), 'Ch 13 gate on/off');
  assert.equal(describe('/outputs/main/07/src'), 'Output 7 source');
  assert.equal(formatValue('gateThr', 0.5), '-40 dB');
});

test('following a signal over AES50 and to the XLR outputs, as the church scenes have it', () => {
  // FOH sends its local inputs on AES50 A 1-32, and the card (SuperRack) on 9-16 when Waves is on.
  const foh = fake({ '/config/routing/AES50A/1-8': 0, '/config/routing/AES50A/9-16': 1, '/config/routing/AES50A/41-48': 23 });
  assert.deepEqual(aes50Slot(foh, 'A', 15), { block: 'AN9-16', kind: 'AN', n: 15, label: 'local input 15' });
  assert.equal(aes50Slot(foh, 'A', 44).label, 'P16 out 12');
  assert.equal(aes50Slot(fake({ '/config/routing/AES50A/9-16': 17 }), 'A', 12).label, 'card 12');
  assert.equal(aes50Slot(fake({}), 'A', 3), null, 'not read yet');
  // Through user out: AES50 slot 5 carries user out 5, which is AES50 B 7.
  assert.equal(aes50Slot(fake({ '/config/routing/AES50A/1-8': 26, '/config/userrout/out/05': 87 }), 'A', 5).label, 'AES50 B 7');
  // FOH's XLR outputs 1-4 play AES50 A 9-12: the monitor X32's outputs 9-12 (the wedge mixes).
  assert.equal(OUT_LOCAL_A[5], 'A9-12');
  assert.equal(OUT_LOCAL_B[20], 'OUT5-8');
  assert.deepEqual(physicalOut(fake({ '/config/routing/OUT/1-4': 5 }), 2), { block: 'A9-12', kind: 'A', n: 10, label: 'AES50 A 10' });
  assert.equal(physicalOut(fake({ '/config/routing/OUT/1-4': 20 }), 3).label, 'output 3');
  assert.equal(physicalOut(fake({ '/config/routing/OUT/13-16': 21 }), 14).label, 'output 14');
  assert.equal(userSourceName(72), 'AES50 A 40');
  assert.equal(formatValue('userIn', 136), 'card 8');
  assert.equal(formatValue('routeLocalA', 5), 'A9-12');
  assert.equal(formatValue('outPos', 7), 'pre-fader, after the mute');
  assert.equal(describe('/config/userrout/in/07'), 'User in 7');
  assert.equal(describe('/outputs/p16/03/pos'), 'P16 out 3 tap point');
});
