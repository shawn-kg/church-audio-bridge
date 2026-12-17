import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode } from '../src/osc.js';
import { faderToDb, dbToFader, gainToDb, formatDb } from '../src/x32/law.js';
import { describe, formatValue } from '../src/x32/params.js';

test('OSC messages survive a round trip', () => {
  const buf = encode('/ch/13/mix/fader', [{ type: 'f', value: 0.75 }]);
  assert.equal(buf.length % 4, 0);
  const msg = decode(buf);
  assert.equal(msg.address, '/ch/13/mix/fader');
  assert.equal(msg.args[0].type, 'f');
  assert.equal(msg.args[0].value, 0.75);

  const info = decode(encode('/xinfo', [{ type: 's', value: '192.168.1.20' }, { type: 's', value: 'FOH' }, { type: 'i', value: 7 }]));
  assert.deepEqual(info.args.map(a => a.value), ['192.168.1.20', 'FOH', 7]);
});

test('a query is an address with no arguments', () => {
  const msg = decode(encode('/ch/01/mix/on'));
  assert.equal(msg.address, '/ch/01/mix/on');
  assert.equal(msg.args.length, 0);
});

test('fader law matches the X32 at its break points', () => {
  assert.equal(faderToDb(0), -Infinity);
  assert.equal(faderToDb(1), 10);
  assert.equal(faderToDb(0.75), 0);
  assert.equal(faderToDb(0.5), -10);
  assert.equal(faderToDb(0.25), -30);
  assert.ok(Math.abs(faderToDb(0.0625) + 60) < 1e-9);
  for (const d of [10, 5, 0, -3.5, -10, -20, -30, -45, -60, -75]) {
    assert.ok(Math.abs(faderToDb(dbToFader(d)) - d) < 1e-9, `round trip at ${d} dB`);
  }
});

test('preamp gain spans -12 to +60 dB', () => {
  assert.equal(gainToDb(0), -12);
  assert.equal(gainToDb(1), 60);
  assert.equal(gainToDb(0.5), 24);
});

test('settings are described in plain words', () => {
  const names = { '/ch/13/config/name': 'Red', '/bus/05/config/name': 'Red IEM' };
  const look = p => names[p];
  assert.equal(describe('/ch/13/mix/fader', look), 'Ch 13 (Red) fader');
  assert.equal(describe('/ch/13/mix/05/level', look), 'Ch 13 (Red) send to bus 5 (Red IEM)');
  assert.equal(describe('/headamp/012/gain', look), 'Ch 13 (Red) preamp gain');
  assert.equal(describe('/main/st/mix/on', look), 'Main L/R mute');
  assert.equal(describe('/ch/04/mix/on', p => (p === '/ch/04/config/name' ? 'CH 4' : undefined)), 'Ch 4 mute', 'a default name is not repeated');
  assert.equal(formatValue('on', 0), 'muted');
  assert.equal(formatValue('fader', 0.75), formatDb(0));
});
