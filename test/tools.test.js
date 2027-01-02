import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { TOOLS, runTool, validate, toolSpecs } from '../src/ai/tools.js';
import { checkPlan } from '../src/safety/rules.js';
import { limitsFor } from '../src/safety/limits.js';
import { mirroredParams } from '../src/x32/params.js';
import { faderToDb, dbToFader, quantize } from '../src/x32/law.js';
import { defaultValue, X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';
import { createServer } from '../src/server.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';

function church(cid, { values = {}, levels = {}, status = 'online' } = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps: cid === 'foh' })) v.set(p.path, defaultValue(p));
  for (const [k, x] of Object.entries({ ...CHURCH_PATCH[cid], ...values })) v.set(k, x);
  return { status, synced: true, info: { name: cid.toUpperCase(), model: 'X32', version: '4.06' }, get: p => v.get(p), channelLevelDb: ch => (ch in levels ? levels[ch] : -20), busLevelDb: () => -20, matrixLevelDb: () => -20, mainLevelDb: () => -20, watchMeters() { this.watched = true; } };
}

function ctxFor(consoles, { lock = false } = {}) {
  const proposed = [];
  return {
    proposed,
    consoles,
    lockState: () => ({ on: lock, why: lock ? 'Sunday service hours' : 'Outside service hours' }),
    limitsOf: cid => limitsFor(undefined, cid),
    history: { recent: () => [{ time: '2026-12-13T10:01:00Z', console: 'mon', what: 'Ch 15 → Bus 7 send level', from: '-10 dB', to: '-∞', source: 'desk, iPad or Stream Deck' }, { time: '2026-12-13T10:00:00Z', console: 'foh', what: 'DCA 3 mute', from: 'on', to: 'muted', source: 'desk, iPad or Stream Deck' }] },
    propose: setup => {
      const checked = checkPlan(setup.changes, (cid, p) => consoles[cid].get(p), { serviceLock: lock });
      const plan = { id: `p${proposed.length + 1}`, changes: checked.allowed, refused: [...setup.refused, ...checked.refused], confirmLive: lock };
      proposed.push(plan);
      return plan;
    }
  };
}
const both = (fohOpts, monOpts) => ({ foh: church('foh', fohOpts), mon: church('mon', monOpts) });
const ok = r => { assert.equal(r.ok, true, r.error); return r.result; };

test('every tool has a strict object schema, and the list never offers EQ, gain, 48V or routing', () => {
  for (const t of TOOLS) {
    assert.equal(t.input_schema.type, 'object', t.name);
    assert.equal(t.input_schema.additionalProperties, false, t.name);
  }
  assert.deepEqual(TOOLS.filter(t => t.kind === 'propose').map(t => t.name), ['propose_changes', 'propose_scene', 'propose_link', 'propose_button']);
  const item = TOOLS.find(t => t.name === 'propose_changes').input_schema.properties.changes.items.properties;
  assert.doesNotMatch(JSON.stringify([item.target, item.setting]), /headamp|phantom|\bgain\b|\beq\b|routing|insert|gate/i);
  assert.deepEqual(item.setting.enum, ['mute', 'unmute', 'fader', 'send_on', 'send_off', 'send_level', 'name', 'color']);
  assert.deepEqual(toolSpecs().map(t => Object.keys(t)), TOOLS.map(() => ['name', 'description', 'input_schema']));
});

test("get_setup uses the desk's names", () => {
  const names = { '/ch/13/config/name': 'Alexa' };
  const setup = ok(runTool('get_setup', {}, ctxFor(both({ values: names }, { values: names }))));
  const ch = setup.channels.find(c => c.channel === 13);
  assert.equal(ch.name, 'Alexa');
  assert.equal(ch.stage_name, 'Red');
  assert.equal('mon_name' in ch, false);
  assert.equal(setup.in_ears.find(p => p.id === 'red').mic_name, 'Alexa');
});

test('get_setup shows a monitor name that differs', () => {
  const setup = ok(runTool('get_setup', {}, ctxFor(both({ values: { '/ch/13/config/name': 'Alexa' } }, { values: { '/ch/13/config/name': 'Lexi' } }))));
  const ch = setup.channels.find(c => c.channel === 13);
  assert.equal(ch.name, 'Alexa');
  assert.equal(ch.mon_name, 'Lexi');
  assert.equal(setup.in_ears.find(p => p.id === 'red').mic_name, 'Lexi');
});

test('get_setup ignores blank and default names', () => {
  const setup = ok(runTool('get_setup', {}, ctxFor(both({ values: { '/ch/14/config/name': '', '/ch/15/config/name': 'Ch 15', '/ch/16/config/name': 'CH16' } }))));
  for (const [n, stage] of [[14, 'Green'], [15, 'Blue'], [16, 'Yellow']]) {
    const ch = setup.channels.find(c => c.channel === n);
    assert.equal(ch.name, null, `ch ${n}`);
    assert.equal(ch.stage_name, stage);
  }
});

test('get_setup works with a console offline', () => {
  const off = { status: 'offline', synced: false, get: () => undefined };
  const setup = ok(runTool('get_setup', {}, ctxFor({ foh: off, mon: off })));
  const ch = setup.channels.find(c => c.channel === 13);
  assert.equal(ch.name, null);
  assert.equal(ch.stage_name, 'Red');
  assert.equal(setup.in_ears.find(p => p.id === 'red').mic_name, null);
});

test('bad input is refused with a reason, not run', () => {
  const ctx = ctxFor(both());
  assert.match(runTool('get_channels', { console: 'stage' }, ctx).error, /one of foh, mon/);
  assert.match(runTool('get_channels', { console: 'foh', channels: [33] }, ctx).error, /at most 32/);
  assert.match(runTool('get_mix', { console: 'mon', bus: 5, eq: true }, ctx).error, /eq is not allowed/);
  assert.match(runTool('set_gain', {}, ctx).error, /no tool called/);
  assert.match(runTool('propose_changes', { title: 'x', changes: [{ console: 'foh', target: 'headamp/12', setting: 'fader', reason: 'x' }] }, ctx).error, /target doesn't look right/);
  assert.deepEqual(validate({ type: 'object', properties: {}, required: [], additionalProperties: false }, {}), []);
});

test('reads: status, setup, channels (with the real preamp, or the link for the monitor X32), mix, routing', () => {
  const ctx = ctxFor(both({ values: { '/ch/13/grp/dca': 0b10, '/headamp/012/phantom': 0 } }));
  const st = ok(runTool('get_status', {}, ctx));
  assert.equal(st.consoles.mon.connected, true);
  assert.equal(st.limits.foh.mainMaxDb, 0);
  const setup = ok(runTool('get_setup', {}, ctx));
  assert.deepEqual(setup.in_ears.find(p => p.person === 'Red'), { id: 'red', person: 'Red', mic_channel: 13, mic_name: null, console: 'mon', bus: 5, output: 1 });
  let ch = ok(runTool('get_channels', { console: 'foh', channels: [13] }, ctx)).channels[0];
  assert.equal(ch.preamp, 12);
  assert.equal(ch.phantom_48v, false);
  assert.deepEqual(ch.dcas, [2]);
  assert.equal(ch.fader_db, 0);
  ch = ok(runTool('get_channels', { console: 'mon', channels: [15] }, ctx)).channels[0];
  assert.match(ch.source, /user inputs \(AES50 A 15\)/);
  assert.match(ch.preamp, /on the FOH X32/);
  assert.equal(ch.gain_db, null);
  const mix = ok(runTool('get_mix', { console: 'mon', bus: 7 }, ctx));
  assert.deepEqual(mix.known_as, ["Blue's in-ear"]);
  assert.deepEqual(mix.outputs, ['output 3']);
  assert.equal(mix.sends.length, 32);
  assert.equal(mix.sends[14].level_db, -10);
  const rt = ok(runTool('get_routing', { console: 'mon' }, ctx));
  assert.equal(rt.inputs[0].block, 'UIN1-8');
  assert.equal(rt.p16[2].carries, 'channel 15 (Blue)');
  assert.match(rt.link, /local input 1/);
  assert.match(ok(runTool('get_routing', { console: 'foh' }, ctx)).xlr_outputs[1].plays, /AES50 A 10/);
});

test('reads: meters ask the console for meters; history filters; an offline console is said plainly', () => {
  const consoles = both({}, { levels: { 15: -32.44 } });
  const ctx = ctxFor(consoles);
  const m = ok(runTool('get_meters', { console: 'mon', channels: [15], buses: [7], main: true }, ctx));
  assert.equal(consoles.mon.watched, true);
  assert.equal(m.channels[15], -32.4);
  assert.equal(ok(runTool('get_history', { contains: 'dca' }, ctx)).changes.length, 1);
  assert.equal(ok(runTool('get_history', { console: 'mon' }, ctx)).changes[0].by, 'desk, iPad or Stream Deck');
  const off = runTool('get_channels', { console: 'mon' }, ctxFor(both({}, { status: 'offline' })));
  assert.match(off.error, /isn't connected/);
});

test('diagnose_signal_path and troubleshoot return findings with the fix as a console change', () => {
  const ctx = ctxFor(both({}, { values: { '/ch/15/mix/07/level': 0 } }));
  const d = ok(runTool('diagnose_signal_path', { console: 'mon', channel: 15, destination: { type: 'bus', number: 7 } }, ctx));
  assert.equal(d.findings[0].severity, 'problem');
  assert.equal(d.findings[0].change.path, '/ch/15/mix/07/level');
  assert.ok(d.steps.some(s => s.stage === 'link' && s.status === 'ok'));
  assert.match(runTool('diagnose_signal_path', { console: 'foh', channel: 1, destination: { type: 'bus' } }, ctx).error, /number is needed/);
  const t = ok(runTool('troubleshoot', { problem: 'p16', p16: 'slot:3' }, ctx));
  assert.equal(t.title, 'A P16 is silent, or missing something');
  assert.match(runTool('troubleshoot', { problem: 'p16', p16: 'slot:17' }, ctx).error, /p16 doesn't look right/);
});

test('propose_changes builds a plan through the rules and never writes', () => {
  const consoles = both({}, { values: { '/ch/17/mix/05/level': dbToFader(-12), '/config/buslink/5-6': 0, '/config/buslink/11-12': 1 } });
  const ctx = ctxFor(consoles);
  const r = ok(runTool('propose_changes', { title: "Red's in-ear: more keys", changes: [
    { console: 'mon', target: 'ch/17', setting: 'send_level', bus: 5, change_db: 3, reason: 'Red wants more keys' },
    { console: 'mon', target: 'ch/18', setting: 'send_level', bus: 5, value_db: -9, reason: 'Red wants more keys' },
    { console: 'mon', target: 'ch/13', setting: 'send_level', bus: 12, value_db: -5, reason: 'Wedge R' }, // linked: goes to bus 11
    { console: 'foh', target: 'dca/2', setting: 'unmute', reason: 'vocals' }, // already on
    { console: 'foh', target: 'main', setting: 'fader', value_db: 3, reason: 'louder' }, // above 0 dB: the rules refuse
    { console: 'mon', target: 'ch/7', setting: 'mute', reason: 'talkback' }, // booth talkback
    { console: 'foh', target: 'bus/6', setting: 'send_on', bus: 2, reason: 'x' } // a send needs a channel
  ] }, ctx));
  assert.equal(r.plan_id, 'p1');
  const plan = ctx.proposed[0];
  assert.deepEqual(plan.changes.map(c => c.path), ['/ch/17/mix/05/level', '/ch/18/mix/05/level', '/ch/13/mix/11/level']);
  assert.ok(Math.abs(faderToDb(plan.changes[0].value) + 9) < 0.2, '-12 dB + 3 dB');
  assert.match(r.changes[2], /stereo pair/);
  assert.deepEqual(r.already_so.map(x => x.reason), ['already unmuted']);
  assert.equal(r.refused.length, 3);
  assert.ok(r.refused.some(x => /booth talkback/.test(x.reason)));
  assert.ok(r.refused.some(x => /limit/.test(x.reason)));
  assert.match(r.note, /Nothing has changed yet/);
  // Nothing was written: the stand-in consoles have no write at all, and the values are unchanged.
  assert.equal(consoles.mon.get('/ch/17/mix/05/level'), dbToFader(-12));
});

test('propose_changes: relative changes need a known, audible level; mute groups; during the lock it needs the tick', () => {
  const ctx = ctxFor(both({ values: { '/ch/08/mix/fader': 0 } }), { lock: true });
  let r = ok(runTool('propose_changes', { title: 't', changes: [{ console: 'foh', target: 'ch/8', setting: 'fader', change_db: 3, reason: 'up' }] }, ctx));
  assert.equal(r.plan, null);
  assert.match(r.refused[0].reason, /all the way down/);
  r = ok(runTool('propose_changes', { title: 't', changes: [{ console: 'foh', target: 'mute_group/2', setting: 'mute', reason: 'band out' }, { console: 'foh', target: 'ch/8', setting: 'fader', value_db: 0, reason: 'pastor' }] }, ctx));
  assert.deepEqual(ctx.proposed[0].changes.map(c => [c.path, c.value]), [['/config/mute/2', 1], ['/ch/08/mix/fader', quantize('/ch/08/mix/fader', dbToFader(0))]]);
  assert.equal(r.needs_tick, true);
  assert.match(runTool('propose_changes', { title: 't', changes: [{ console: 'foh', target: 'mute_group/2', setting: 'fader', value_db: 0, reason: 'x' }] }, ctx).result.refused[0].reason, /mute group can only/);
});

const fast = { ping: 200, xremote: 500, offlineAfter: 800, pace: 0, passes: 2 };
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)); } };

test('over HTTP: tools need the team PIN; a proposal becomes a plan that only lands on Apply', async () => {
  const foh = await new X32Sim({ port: 0, name: 'FOH' }).start();
  const mon = await new X32Sim({ port: 0, name: 'MON' }).start();
  for (const [p, v] of Object.entries(CHURCH_PATCH.mon)) mon.set(p, v);
  const clients = new Map([
    ['foh', new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${foh.port}`, headamps: true, timing: fast })],
    ['mon', new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${mon.port}`, timing: fast })]
  ]);
  for (const c of clients.values()) c.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-tools-'));
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: 'x' }, mon: { label: 'Monitor X32', host: 'y' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } }
  };
  const server = createServer({
    config, dataDir: dir, clients, history: new History({ dir }), applier: new Applier({ clients, dir }),
    takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), now: () => new Date(2026, 11, 16, 19, 0)
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    await until(() => [...clients.values()].every(c => c.synced));
    const list = await fetch(base + '/api/tools').then(r => r.json());
    assert.equal(list.tools.length, TOOLS.length);
    assert.equal((await post('/api/tools/get_status', { pin: '0000' })).status, 403);
    const mix = await post('/api/tools/get_mix', { pin: '1234', input: { console: 'mon', bus: 5 } });
    assert.equal(mix.status, 200);
    assert.deepEqual(mix.body.known_as, ["Red's in-ear"]);
    assert.equal((await post('/api/tools/get_mix', { pin: '1234', input: { console: 'mon' } })).status, 400);

    const before = mon.values.get('/ch/17/mix/05/level');
    const r = await post('/api/tools/propose_changes', { pin: '1234', input: { title: 'Red: more keys', changes: [{ console: 'mon', target: 'ch/17', setting: 'send_level', bus: 5, change_db: 4, reason: 'Red wants more keys' }] } });
    assert.equal(r.status, 200);
    assert.match(r.body.changes[0], /-10 dB → -6 dB/);
    await new Promise(res => setTimeout(res, 300));
    assert.equal(mon.values.get('/ch/17/mix/05/level'), before, 'proposing writes nothing');
    const applied = await post(`/api/plans/${r.body.plan_id}/apply`, { pin: '1234' });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.landed, true);
    assert.ok(Math.abs(faderToDb(mon.values.get('/ch/17/mix/05/level')) + 6) < 0.2);
  } finally {
    server.close();
    for (const c of clients.values()) c.stop();
    await foh.stop();
    await mon.stop();
  }
});

test('names, colours and scenes through the tools', () => {
  const scene = { '/-show/showfile/scene/000/hasdata': 1, '/-show/showfile/scene/000/name': 'Sunday', '/-show/prepos/current': 0 };
  const ctx = ctxFor(both({ values: scene }, { values: scene }));
  const sc = ok(runTool('get_scenes', { console: 'foh' }, ctx));
  assert.deepEqual(sc.scenes, [{ slot: 0, name: 'Sunday', notes: '' }]);
  assert.equal(sc.selected_on_desk, 0);
  // A new scene from a description: the changes, then a save into the first empty slot.
  let r = ok(runTool('propose_changes', {
    title: 'Youth night',
    changes: [
      { console: 'foh', target: 'ch/17', setting: 'name', name: 'Youth keys', reason: 'youth night' },
      { console: 'foh', target: 'dca/3', setting: 'color', color: 'green_inv', reason: 'youth night' },
      { console: 'foh', target: 'ch/8', setting: 'mute', reason: 'youth night' }
    ],
    save_scenes: [{ console: 'foh', name: 'Youth night' }]
  }, ctx));
  const plan = ctx.proposed.at(-1);
  assert.deepEqual(plan.changes.map(c => c.action || c.path), ['/ch/17/config/name', '/dca/3/config/color', '/ch/08/mix/on', 'sceneSave']);
  assert.equal(plan.changes[1].value, 10);
  assert.equal(plan.changes[3].slot, 1);
  assert.match(r.changes[0], /"Ch 17" → "Youth keys"/);
  // Refused: too long, the booth talkback, a mute group's colour.
  assert.match(runTool('propose_changes', { title: 'x', changes: [{ console: 'foh', target: 'ch/5', setting: 'name', name: 'Far too long a name', reason: 'x' }] }, ctx).error, /too long/);
  r = ok(runTool('propose_changes', { title: 'x', changes: [
    { console: 'foh', target: 'ch/5', setting: 'name', name: 'Bad\u0007', reason: 'x' },
    { console: 'mon', target: 'ch/7', setting: 'color', color: 'red', reason: 'x' },
    { console: 'foh', target: 'mute_group/2', setting: 'name', name: 'Band', reason: 'x' }
  ] }, ctx));
  assert.equal(r.plan, null);
  assert.equal(r.refused.length, 3);
  // A recall and a save over a scene.
  r = ok(runTool('propose_scene', { scenes: [{ console: 'mon', action: 'recall', slot: 0 }], reason: 'Sunday' }, ctx));
  assert.match(r.note, /Undo after a recall/);
  r = ok(runTool('propose_scene', { scenes: [{ console: 'mon', action: 'save', slot: 0 }], reason: 'update it' }, ctx));
  assert.deepEqual(ctx.proposed.at(-1).changes.map(c => [c.action, c.slot, c.to ?? c.name]), [['sceneCopy', 0, 99], ['sceneSave', 0, 'Sunday']]);
  r = ok(runTool('propose_scene', { scenes: [{ console: 'mon', action: 'recall', slot: 5 }], reason: 'x' }, ctx));
  assert.match(r.refused[0].reason, /empty/);
  // Both consoles in one plan: a recall on each, then one recall per console only.
  r = ok(runTool('propose_scene', { scenes: [{ console: 'foh', action: 'recall', slot: 0 }, { console: 'mon', action: 'recall', slot: 0 }], reason: 'Sunday on both' }, ctx));
  assert.deepEqual(ctx.proposed.at(-1).changes.map(c => [c.console, c.action]), [['foh', 'sceneLoad'], ['mon', 'sceneLoad']]);
  assert.match(ctx.proposed.at(-1).id, /p\d+/);
  r = ok(runTool('propose_scene', { scenes: [{ console: 'foh', action: 'recall', slot: 0 }, { console: 'foh', action: 'recall', slot: 0 }], reason: 'x' }, ctx));
  assert.match(r.refused[0].reason, /one recall per console/);
  // Two saves on one console in one plan take two different empty slots.
  ok(runTool('propose_scene', { scenes: [{ console: 'foh', action: 'save', name: 'A' }, { console: 'foh', action: 'save', name: 'B' }], reason: 'x' }, ctx));
  assert.deepEqual(ctx.proposed.at(-1).changes.map(c => c.slot), [1, 2]);
  // Changes on both consoles and a save on each: one plan.
  ok(runTool('propose_changes', { title: 'Youth night on both', changes: [
    { console: 'foh', target: 'ch/12', setting: 'name', name: 'Choir', reason: 'x' },
    { console: 'mon', target: 'ch/12', setting: 'name', name: 'Choir', reason: 'x' }
  ], save_scenes: [{ console: 'foh', name: 'Youth night' }, { console: 'mon', name: 'Youth night' }] }, ctx));
  assert.deepEqual(ctx.proposed.at(-1).changes.map(c => [c.console, c.action || c.path]), [['foh', '/ch/12/config/name'], ['mon', '/ch/12/config/name'], ['foh', 'sceneSave'], ['mon', 'sceneSave']]);
  assert.match(runTool('propose_changes', { title: 'x', changes: [{ console: 'foh', target: 'ch/1', setting: 'mute', reason: 'x' }], save_scenes: [{ console: 'foh', name: 'A' }, { console: 'foh', name: 'B' }] }, ctx).error, /one save per console/);
});
