import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parse } from '../src/ai/parse.js';
import { runTool, TOOLS } from '../src/ai/tools.js';
import { diagnose, traceChoices } from '../src/troubleshoot.js';
import { checkPlan } from '../src/safety/rules.js';
import { limitsFor } from '../src/safety/limits.js';
import { mirroredParams } from '../src/x32/params.js';
import { faderToDb } from '../src/x32/law.js';
import { defaultValue, X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';
import { createServer } from '../src/server.js';
import { Applier } from '../src/safety/apply.js';
import { X32Client } from '../src/x32/client.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';

function church(cid, { values = {}, levels = {} } = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps: cid === 'foh' })) v.set(p.path, defaultValue(p));
  for (const [k, x] of Object.entries({ ...CHURCH_PATCH[cid], ...values })) v.set(k, x);
  return { status: 'online', synced: true, info: { name: cid, model: 'X32', version: '4.06' }, get: p => v.get(p), channelLevelDb: ch => (ch in levels ? levels[ch] : -20), busLevelDb: () => -20, matrixLevelDb: () => -20, mainLevelDb: () => -20, watchMeters() {} };
}
const both = (f, m) => ({ foh: church('foh', f), mon: church('mon', m) });
function ctxFor(consoles) {
  const proposed = [];
  return {
    proposed, consoles,
    lockState: () => ({ on: false, why: '' }),
    limitsOf: cid => limitsFor(undefined, cid),
    history: { recent: () => [] },
    propose: setup => {
      const checked = checkPlan(setup.changes, (cid, p) => consoles[cid].get(p), { serviceLock: false });
      const plan = { id: 'p1', changes: checked.allowed, refused: [...setup.refused, ...checked.refused] };
      proposed.push(plan);
      return plan;
    }
  };
}
const changes = t => { const r = parse(t); assert.equal(r.kind, 'changes', `${t}: ${JSON.stringify(r)}`); return r.input.changes.map(c => { const { reason, ...rest } = c; return rest; }); };

test('faders and mutes in the room go to the FOH X32', () => {
  assert.deepEqual(changes('mute channel 8'), [{ console: 'foh', target: 'ch/8', setting: 'mute' }]);
  assert.deepEqual(changes('Unmute DCA 3'), [{ console: 'foh', target: 'dca/3', setting: 'unmute' }]);
  assert.deepEqual(changes('keys and bass up 3'), [17, 18, 23].map(n => ({ console: 'foh', target: `ch/${n}`, setting: 'fader', change_db: 3 })));
  assert.deepEqual(changes('set the pastor to -5 dB'), [{ console: 'foh', target: 'ch/8', setting: 'fader', value_db: -5 }]);
  assert.deepEqual(changes('turn the main down a little'), [{ console: 'foh', target: 'main', setting: 'fader', change_db: -2 }]);
  assert.deepEqual(changes('drop the bass 3 dB'), [{ console: 'foh', target: 'ch/23', setting: 'fader', change_db: -3 }]);
  assert.deepEqual(changes('main talkback off'), [{ console: 'foh', target: 'ch/1', setting: 'mute' }]);
  assert.deepEqual(changes('mute the visual computer'), [5, 6].map(n => ({ console: 'foh', target: `auxin/${n}`, setting: 'mute' })));
  assert.deepEqual(changes('spotify off'), [5, 6].map(n => ({ console: 'foh', target: `auxin/${n}`, setting: 'mute' })));
  assert.deepEqual(changes('mute ch 1-3'), [1, 2, 3].map(n => ({ console: 'foh', target: `ch/${n}`, setting: 'mute' })));
  // A mute group "on" mutes.
  assert.deepEqual(changes('mute group 2 on'), [{ console: 'foh', target: 'mute_group/2', setting: 'mute' }]);
  assert.deepEqual(changes('mute group 2 off'), [{ console: 'foh', target: 'mute_group/2', setting: 'unmute' }]);
});

test("someone's in-ear or a wedge means sends on the monitor X32, carried across the sentence", () => {
  assert.deepEqual(changes("In Red's ears: more keys, less bass"), [
    { console: 'mon', target: 'ch/17', setting: 'send_level', bus: 5, change_db: 3 },
    { console: 'mon', target: 'ch/18', setting: 'send_level', bus: 5, change_db: 3 },
    { console: 'mon', target: 'ch/23', setting: 'send_level', bus: 5, change_db: -3 }
  ]);
  assert.deepEqual(changes('add 2 dB of keys for Green'), [17, 18].map(n => ({ console: 'mon', target: `ch/${n}`, setting: 'send_level', bus: 6, change_db: 2 })));
  assert.deepEqual(changes("Yellow's mix: kill the click and bring back the pastor"), [
    { console: 'mon', target: 'ch/4', setting: 'send_off', bus: 8 },
    { console: 'mon', target: 'ch/8', setting: 'send_on', bus: 8 }
  ]);
  assert.deepEqual(changes('left wedge: take out the click'), [{ console: 'mon', target: 'ch/4', setting: 'send_off', bus: 11 }]);
  assert.deepEqual(changes('both wedges more bass'), [11, 12].map(bus => ({ console: 'mon', target: 'ch/23', setting: 'send_level', bus, change_db: 3 })));
  // No thing named: the mix itself.
  assert.deepEqual(changes("Joji's in-ear up 2"), [{ console: 'mon', target: 'bus/2', setting: 'fader', change_db: 2 }]);
  // "in the room" switches back to FOH.
  assert.deepEqual(changes("more keys in Red's ears and bass down in the room"), [
    { console: 'mon', target: 'ch/17', setting: 'send_level', bus: 5, change_db: 3 },
    { console: 'mon', target: 'ch/18', setting: 'send_level', bus: 5, change_db: 3 },
    { console: 'foh', target: 'ch/23', setting: 'fader', change_db: -3 }
  ]);
});

test('it never guesses: a mix without a name, EQ, gain, routing and nonsense are not understood', () => {
  for (const [t, why] of [
    ['more keys in my ears', /whose mix/],
    ['EQ the bass', /low cut on channel 13/],
    ['turn off phantom on 23', /48V stays at the desk/],
    ['more gain on the kick', /gain/],
    ['repatch channel 4', /Routing/],
    ['delete scene 4', /never deletes scenes/],
    ['rename the keys to Piano', /name one at a time/],
    ['rename channel 5 to A Very Long Name', /1 to 12 characters/],
    ['save the scene as Sunday', /which console/],
    ['channel 40 up', /no such channel/],
    ['hello', /hello/]
  ]) {
    const r = parse(t);
    assert.equal(r.kind, 'unknown', t);
    assert.match(r.notUnderstood.join(' '), why, t);
  }
  assert.equal(parse('').kind, 'unknown');
});

test('problems people describe become the right check', () => {
  const q = t => { const r = parse(t); assert.equal(r.kind, 'troubleshoot', t); return r.query; };
  assert.deepEqual(q("Blue can't hear herself"), { problem: 'inear', person: 'blue' });
  assert.deepEqual(q("Joji can't hear the keys"), { problem: 'trace', console: 'mon', channel: 17, dest: 'bus:2' });
  assert.deepEqual(q('the stream has no sound'), { problem: 'stream' });
  assert.deepEqual(q('keys p16 is silent'), { problem: 'p16', p16: 'player:keys' });
  assert.deepEqual(q('P16 channel 3 is missing'), { problem: 'p16', p16: 'slot:3' });
  assert.deepEqual(q('the right wedge is dead'), { problem: 'wedge', wedge: 'right' });
  assert.deepEqual(q('kick is not working'), { problem: 'channel', channel: 24 });
  assert.deepEqual(q('nothing is coming out of the speakers'), { problem: 'room' });
  assert.deepEqual(q("what's muted?"), { problem: 'scan' });
});

test('what the parser understands goes through propose_changes, with its checks', () => {
  const consoles = both({}, { values: { '/ch/04/mix/05/on': 0 } });
  const ctx = ctxFor(consoles);
  const p = parse("Red's ears: more keys, add the click, and mute the booth talkback");
  assert.match(p.notUnderstood.join(' '), /booth talkback.*never changed/i);
  const r = runTool('propose_changes', p.input, ctx);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result.changes.length, 3, JSON.stringify(r.result));
  assert.match(r.result.changes.join('\n'), /Ch 17.*-10 dB → -7 dB/);
  assert.match(r.result.changes.join('\n'), /send on/);
  assert.ok(ctx.proposed[0].changes.every(c => !c.path.startsWith('/ch/07/')));
});

test('"Follow one channel" walks any channel to any destination, and refuses nonsense', () => {
  const consoles = both({}, { values: { '/ch/17/mix/02/on': 0 } });
  const r = diagnose({ problem: 'trace', console: 'mon', channel: 17, dest: 'bus:2' }, consoles);
  assert.match(r.verdict, /Found it/);
  assert.deepEqual(r.fixes.map(f => [f.console, f.path, f.value]), [['mon', '/ch/17/mix/02/on', 1]]);
  assert.equal(diagnose({ problem: 'trace', console: 'foh', channel: 8, dest: 'main' }, consoles).fixes.length, 0);
  assert.ok(diagnose({ problem: 'trace', console: 'mon', channel: 13, dest: 'p16:1' }, consoles).steps.length > 2);
  for (const bad of [{ console: 'x', channel: 1 }, { console: 'foh', channel: 33 }, { console: 'mon', channel: 1, dest: 'mtx:1' }, { console: 'foh', channel: 1, dest: 'p16:1' }, { console: 'foh', channel: 1, dest: 'bus:17' }]) {
    assert.throws(() => diagnose({ problem: 'trace', ...bad }, consoles), /Pick/);
  }
  const ch = traceChoices(consoles);
  assert.ok(ch.dests.mon.some(d => d.id === 'bus:5' && /Red's in-ear/.test(d.label)));
  assert.ok(ch.dests.mon.some(d => d.id === 'p16:16'));
  assert.ok(!ch.dests.mon.some(d => d.id.startsWith('mtx')));
  // The assistant's troubleshoot tool keeps to the problems it can fill in; trace is diagnose_signal_path.
  assert.ok(!TOOLS.find(t => t.name === 'troubleshoot').input_schema.properties.problem.enum.includes('trace'));
});

const fast = { ping: 200, xremote: 500, offlineAfter: 800, pace: 0, passes: 2 };
const targetsIn = r => r.input.changes.map(c => c.target);

test('desk names are understood', () => {
  const r = parse('mute alexa', { names: [['alexa', [13]]] });
  assert.equal(r.kind, 'changes');
  assert.deepEqual(targetsIn(r), ['ch/13']);
  assert.match(r.understood[0], /^Alexa \(ch 13\)/);
});

test('a desk name beats a stage word', () => {
  assert.deepEqual(targetsIn(parse('mute keys', { names: [['keys', [21]]] })), ['ch/21']);
});

test('one desk name on two channels', () => {
  const r = parse('unmute vox', { names: [['vox', [13, 14]]] });
  assert.deepEqual(targetsIn(r), ['ch/13', 'ch/14']);
  assert.match(r.understood[0], /13/);
  assert.match(r.understood[0], /14/);
});

test('stage words still work alongside desk names', () => {
  assert.deepEqual(targetsIn(parse('mute the kick', { names: [['alexa', [13]]] })), ['ch/24']);
});

test('rename by desk name', () => {
  const r = parse('rename alexa to Maria', { names: [['alexa', [13]]] });
  assert.deepEqual(r.input.changes.map(c => [c.target, c.setting, c.name]), [['ch/13', 'name', 'Maria']]);
});

test("a person's mix still works when their channel carries their name", () => {
  const r = parse("In Red's ears: more keys", { names: [['red', [13]]] });
  assert.deepEqual(r.input.changes.map(c => [c.console, c.target]), [['mon', 'ch/17'], ['mon', 'ch/18']]);
});

test('a short desk name does not take a word out of a longer stage phrase', () => {
  assert.deepEqual(targetsIn(parse('mute band talkback', { names: [['talkback', [1]]] })), ['ch/2']);
  assert.deepEqual(targetsIn(parse('mute aux keys', { names: [['keys', [17, 18]]] })), ['ch/21', 'ch/22']);
  assert.deepEqual(targetsIn(parse('turn the snare bottom down', { names: [['snare', [25, 26]]] })), ['ch/26']);
  assert.deepEqual(targetsIn(parse('wireless 3 up', { names: [['wireless', [9]]] })), ['ch/10']);
});

test('without desk names nothing changes', () => {
  assert.deepEqual(parse('mute alexa'), parse('mute alexa', {}));
});

const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)); } };

test('over HTTP: Ask needs the team PIN, builds a plan, and only Apply changes the console', async () => {
  const foh = await new X32Sim({ port: 0, name: 'FOH' }).start();
  const mon = await new X32Sim({ port: 0, name: 'MON' }).start();
  for (const [p, v] of Object.entries(CHURCH_PATCH.mon)) mon.set(p, v);
  const clients = new Map([
    ['foh', new X32Client({ id: 'foh', label: 'FOH X32', host: `127.0.0.1:${foh.port}`, headamps: true, timing: fast })],
    ['mon', new X32Client({ id: 'mon', label: 'Monitor X32', host: `127.0.0.1:${mon.port}`, timing: fast })]
  ]);
  for (const c of clients.values()) c.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-ask-'));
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
    assert.equal((await post('/api/ask', { pin: '0000', text: 'mute channel 8' })).status, 403);
    assert.equal((await post('/api/ask', { pin: '1234', text: '' })).status, 400);

    const t = await post('/api/ask', { pin: '1234', text: "Blue can't hear herself" });
    assert.deepEqual([t.status, t.body.kind, t.body.query], [200, 'troubleshoot', { problem: 'inear', person: 'blue' }]);
    const u = await post('/api/ask', { pin: '1234', text: 'EQ the kick' });
    assert.equal(u.body.kind, 'unknown');

    // A channel renamed on the desk is found by its new name.
    foh.set('/ch/13/config/name', 'Alexa');
    await until(() => clients.get('foh').get('/ch/13/config/name') === 'Alexa');
    const named = await post('/api/ask', { pin: '1234', simple: true, text: 'mute Alexa' });
    assert.deepEqual(named.body.plan.changes.map(c => c.path), ['/ch/13/mix/on']);

    const before = mon.values.get('/ch/17/mix/05/level');
    const r = await post('/api/ask', { pin: '1234', text: "In Red's ears: more keys" });
    assert.equal(r.status, 200);
    assert.equal(r.body.kind, 'changes');
    assert.equal(r.body.plan.changes.length, 2);
    assert.match(r.body.plan.title, /^Ask: /);
    await new Promise(res => setTimeout(res, 300));
    assert.equal(mon.values.get('/ch/17/mix/05/level'), before, 'asking writes nothing');
    assert.equal((await post(`/api/plans/${r.body.plan.id}/apply`, { pin: '0000' })).status, 403);
    const applied = await post(`/api/plans/${r.body.plan.id}/apply`, { pin: '1234' });
    assert.equal(applied.body.landed, true);
    assert.ok(Math.abs(faderToDb(mon.values.get('/ch/17/mix/05/level')) + 7) < 0.2);

    // The trace check and its choices come over the same Troubleshoot endpoints.
    const choices = await fetch(base + '/api/troubleshoot').then(x => x.json());
    assert.ok(choices.problems.some(p => p.id === 'trace'));
    assert.ok(choices.trace.dests.foh.some(d => d.id === 'mtx:3'));
    const tr = await post('/api/troubleshoot', { problem: 'trace', console: 'foh', channel: 8, dest: 'main' });
    assert.equal(tr.status, 200);
    assert.equal((await post('/api/troubleshoot', { problem: 'trace', console: 'foh', channel: 99 })).status, 400);
  } finally {
    server.close();
    for (const c of clients.values()) c.stop();
    await foh.stop();
    await mon.stop();
  }
});

test('names, colours and scenes', () => {
  const one = t => parse(t).input.changes;
  assert.deepEqual(one('rename channel 5 to Choir'), [{ console: 'foh', target: 'ch/5', setting: 'name', name: 'Choir', reason: 'rename channel 5 to Choir' }]);
  assert.equal(one('call DCA 3 Keys')[0].target, 'dca/3');
  assert.deepEqual(one('rename monitor channel 9 to Wireless 2').map(c => [c.console, c.name]), [['mon', 'Wireless 2']]);
  assert.deepEqual(one('make the keys blue').map(c => [c.target, c.color]), [['ch/17', 'blue'], ['ch/18', 'blue']]);
  assert.equal(one('make dca 3 yellow inverted')[0].color, 'yellow_inv');
  assert.equal(one('make the white mic purple')[0].color, 'magenta');
  assert.equal(one('colour channel 3 off')[0].color, 'off');
  // "off" without the word colour is still a mute.
  assert.equal(one('turn channel 5 off')[0].setting, 'mute');
  assert.deepEqual(parse('recall scene 3 on the foh').scenes, [{ action: 'recall', console: 'foh', slot: 3, name: undefined }]);
  assert.equal(parse('load the Sunday scene').scenes[0].name, 'sunday');
  assert.deepEqual(parse("recall 'Youth' on the monitor x32").scenes, [{ action: 'recall', console: 'mon', slot: undefined, name: 'youth' }]);
  assert.deepEqual(parse('save the FOH scene as Sunday AM into slot 12').scenes, [{ action: 'save', console: 'foh', slot: 12, name: 'Sunday AM' }]);
  // Both consoles in one request.
  assert.deepEqual(one('name channel 12 Choir on both consoles').map(c => [c.console, c.target, c.name]), [['foh', 'ch/12', 'Choir'], ['mon', 'ch/12', 'Choir']]);
  assert.deepEqual(one('make the keys blue on both desks').map(c => c.console), ['foh', 'foh', 'mon', 'mon']);
  assert.deepEqual(parse('recall the sunday scenes on both desks').scenes, [{ action: 'recall', console: 'both', slot: undefined, name: 'sunday' }]);
  assert.equal(parse('save both consoles as Youth night').scenes[0].console, 'both');
  // Plain language, one request across both desks.
  const sc = t => parse(t).scenes.map(x => [x.console, x.slot ?? x.name]);
  assert.deepEqual(sc('load the Sunday scene on FOH and English Ears on the monitor console'), [['foh', 'sunday'], ['mon', 'english ears']]);
  assert.deepEqual(sc('put on the Malayalam scene on FOH, then Malayalam Ears on the monitors'), [['foh', 'malayalam'], ['mon', 'malayalam ears']]);
  assert.deepEqual(sc('load sunday on foh and on the monitor console'), [['foh', 'sunday'], ['mon', 'sunday']]);
  assert.deepEqual(sc('load Praise and Worship on foh'), [['foh', 'praise and worship']]);
  assert.deepEqual(sc('recall scene 1 on both desks'), [['both', 1]]);
  const nm = t => parse(t).input.changes.map(c => [c.console, c.target, c.name ?? c.color]);
  assert.deepEqual(nm('change channel 13s name on both to Choir'), [['foh', 'ch/13', 'Choir'], ['mon', 'ch/13', 'Choir']]);
  assert.deepEqual(nm("change channel 13's name to Choir on both"), [['foh', 'ch/13', 'Choir'], ['mon', 'ch/13', 'Choir']]);
  assert.deepEqual(nm('change the name of channel 13 to Choir'), [['foh', 'ch/13', 'Choir']]);
  assert.deepEqual(nm('rename ch 5 to Stage Left'), [['foh', 'ch/5', 'Stage Left']]);
  assert.deepEqual(nm('set dca 2s name to Band on the foh'), [['foh', 'dca/2', 'Band']]);
  assert.deepEqual(nm('change the colour of ch 4 to green on both'), [['foh', 'ch/4', 'green'], ['mon', 'ch/4', 'green']]);
});

test('several renames in one sentence, and the console said once at the end goes with each', () => {
  const names = t => parse(t).input?.changes.map(c => [c.console, c.target, c.name]);
  assert.deepEqual(names('Rename channel 13 to Alexa and channel 14 to Matt'), [['foh', 'ch/13', 'Alexa'], ['foh', 'ch/14', 'Matt']]);
  assert.deepEqual(names('name channel 13 Alexa and channel 14 Matt'), [['foh', 'ch/13', 'Alexa'], ['foh', 'ch/14', 'Matt']]);
  assert.deepEqual(names('rename channel 13 to Alexa and 14 to Matt'), [['foh', 'ch/13', 'Alexa'], ['foh', 'ch/14', 'Matt']]);
  assert.deepEqual(names("change channel 13's name to Alexa and channel 14's name to Matt"), [['foh', 'ch/13', 'Alexa'], ['foh', 'ch/14', 'Matt']]);
  assert.deepEqual(names('rename ch 1 to Lead, ch 2 to Alto and dca 3 to Band on the monitor desk'), [['mon', 'ch/1', 'Lead'], ['mon', 'ch/2', 'Alto'], ['mon', 'dca/3', 'Band']]);
  // "and" inside a name isn't a second rename.
  assert.equal(parse('rename channel 5 to Rock and Roll').kind, 'unknown', '13 characters is too long, and it is one name');
  assert.deepEqual(names('rename channel 5 to Bass & Keys'), [['foh', 'ch/5', 'Bass & Keys']]);
});

test('every example on the Ask page is understood by the simple reader', () => {
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const chips = [...html.matchAll(/<button type="button" class="chip">([^<]+)<\/button>/g)].map(m => m[1].replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&'));
  assert.ok(chips.length >= 8);
  for (const c of chips) assert.notEqual(parse(c).kind, 'unknown', c);
  assert.deepEqual(parse("What's in Yellow's mix?"), { kind: 'mix', console: 'mon', buses: [8], label: "Yellow's in-ear", understood: ["What's in Yellow's in-ear"], notUnderstood: [] });
  assert.equal(parse('what is in the wedges?').buses.length, 2);
});
