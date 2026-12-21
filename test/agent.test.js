import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { runAgent, SYSTEM } from '../src/ai/agent.js';
import { groq, gemini, geminiSchema, providersFrom, ProviderError, pickModel, modelGone } from '../src/ai/providers.js';
import { toolSpecs, runTool, describeMix } from '../src/ai/tools.js';
import { checkPlan } from '../src/safety/rules.js';
import { limitsFor } from '../src/safety/limits.js';
import { mirroredParams } from '../src/x32/params.js';
import { defaultValue } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';
import { createServer } from '../src/server.js';
import { History } from '../src/history.js';
import { hashPin } from '../src/config.js';

function church(cid, values = {}) {
  const v = new Map();
  for (const p of mirroredParams({ headamps: cid === 'foh' })) v.set(p.path, defaultValue(p));
  for (const [k, x] of Object.entries({ ...CHURCH_PATCH[cid], ...values })) v.set(k, x);
  return { status: 'online', synced: true, info: { name: cid, model: 'X32', version: '4.06' }, get: p => v.get(p), channelLevelDb: () => -20, busLevelDb: () => -20, matrixLevelDb: () => -20, mainLevelDb: () => -20, watchMeters() {} };
}
function ctxFor() {
  const consoles = { foh: church('foh'), mon: church('mon') };
  let n = 0;
  return {
    consoles,
    lockState: () => ({ on: false, why: '' }),
    limitsOf: cid => limitsFor(undefined, cid),
    history: { recent: () => [] },
    propose: setup => {
      const checked = checkPlan(setup.changes, (cid, p) => consoles[cid].get(p), { serviceLock: false });
      return { id: `plan${++n}`, title: setup.title, changes: checked.allowed, refused: [...setup.refused, ...checked.refused] };
    }
  };
}
/** A fake AI that plays back replies in order and keeps what it was sent. */
function scripted(replies) {
  const seen = [];
  return { name: 'Fake', model: 'fake-1', seen, async chat(req) { seen.push(structuredClone({ ...req, signal: undefined })); const r = replies[Math.min(seen.length - 1, replies.length - 1)]; return typeof r === 'function' ? r(req) : r; } };
}

test('the loop: the AI looks, proposes a plan, and answers; nothing is applied', async () => {
  const ai = scripted([
    { text: '', toolCalls: [{ id: 'a', name: 'get_setup', input: {} }] },
    { text: '', toolCalls: [{ id: 'b', name: 'propose_changes', input: { title: "Red: more keys", changes: [{ console: 'mon', target: 'ch/17', setting: 'send_level', bus: 5, change_db: 3, reason: 'Red asked' }] } }] },
    { text: "I've made a plan: keys up 3 dB in Red's in-ear. Press Apply to make it.", toolCalls: [] }
  ]);
  const r = await runAgent({ question: "More keys in Red's ears", provider: ai, ctx: ctxFor() });
  assert.equal(r.stopped, null);
  assert.equal(r.steps, 3);
  assert.match(r.answer, /Press Apply/);
  assert.deepEqual(r.calls.map(c => [c.name, c.ok]), [['get_setup', true], ['propose_changes', true]]);
  assert.equal(r.plans.length, 1);
  assert.match(r.plans[0].changes[0].what, /Ch 17 send to bus 5, -10 dB → -7 dB/);
  // What the AI was sent: the system prompt, the tools, and each tool result matched to its call.
  assert.equal(ai.seen[0].system, SYSTEM);
  assert.deepEqual(ai.seen[0].tools.map(t => t.name), toolSpecs().map(t => t.name));
  const third = ai.seen[2].messages;
  assert.deepEqual(third.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
  assert.equal(third[4].results[0].id, 'b');
  assert.match(third[4].results[0].content, /plan_id/);
  assert.match(SYSTEM, /Never say you changed/);
});

test('bad tool calls are answered with an error the AI can read, not thrown', async () => {
  const ai = scripted([
    { text: '', toolCalls: [{ id: 'a', name: 'set_eq', input: {} }, { id: 'b', name: 'get_channels', input: { console: 'stage' } }, { id: 'c', name: 'get_mix', input: { __unreadable: '{bus:' } }] },
    { text: 'Sorry, I can only read and propose.', toolCalls: [] }
  ]);
  const r = await runAgent({ question: 'EQ the kick', provider: ai, ctx: ctxFor() });
  assert.deepEqual(r.calls.map(c => c.ok), [false, false, false]);
  const res = ai.seen[1].messages.at(-1).results.map(x => JSON.parse(x.content).error);
  assert.match(res[0], /no tool called set_eq/);
  assert.match(res[1], /one of foh, mon/);
  assert.ok(res[2]);
});

test('the step limit, the call limit and the time limit stop it, keeping a plan already made', async () => {
  const loop = scripted([{ text: '', toolCalls: [{ id: 'x', name: 'get_status', input: {} }] }]);
  const r = await runAgent({ question: 'loop', provider: loop, ctx: ctxFor(), limits: { maxSteps: 3 } });
  assert.equal(r.stopped, 'steps');
  assert.equal(r.steps, 3);
  assert.match(r.answer, /more steps/);

  const many = scripted([{ text: '', toolCalls: Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, name: 'get_status', input: {} })) }, { text: 'done', toolCalls: [] }]);
  const r2 = await runAgent({ question: 'many', provider: many, ctx: ctxFor(), limits: { maxCalls: 3 } });
  assert.deepEqual(r2.calls.map(c => c.ok), [true, true, true, false, false]);
  assert.match(r2.calls[3].error, /limit/);

  const slow = scripted([
    { text: '', toolCalls: [{ id: 'p', name: 'propose_changes', input: { title: 'Mute 8', changes: [{ console: 'foh', target: 'ch/8', setting: 'mute', reason: 'asked' }] } }] },
    req => new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(new ProviderError('Fake took too long to answer.'))))
  ]);
  const r3 = await runAgent({ question: 'slow', provider: slow, ctx: ctxFor(), limits: { timeoutMs: 100 } });
  assert.equal(r3.stopped, 'time');
  assert.equal(r3.plans.length, 1);
  assert.match(r3.answer, /too long.*plan below/);

  // A provider failure that isn't the time limit is passed up, so the caller can fall back.
  const down = scripted([() => { throw new ProviderError("Couldn't reach Fake (no internet?).", { retryable: true }); }]);
  await assert.rejects(runAgent({ question: 'x', provider: down, ctx: ctxFor() }), ProviderError);
});

test('long tool results are cut down before they are sent', async () => {
  const ai = scripted([{ text: '', toolCalls: [{ id: 'a', name: 'get_channels', input: { console: 'foh' } }] }, { text: 'ok', toolCalls: [] }]);
  await runAgent({ question: 'all channels', provider: ai, ctx: ctxFor(), limits: { maxResultChars: 500 } });
  const c = ai.seen[1].messages.at(-1).results[0].content;
  assert.ok(c.length < 800);
  assert.equal(JSON.parse(c).truncated, true);
});

/** A local stand-in for the provider's API: records each request and plays back responses. */
async function mockApi(respond) {
  const got = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => {
      got.push({ method: req.method, url: req.url, headers: req.headers, body: b ? JSON.parse(b) : null });
      const [status, body] = respond(got.length, got.at(-1));
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { got, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test('Groq: OpenAI-style tools and tool messages, and tool calls read back', async () => {
  const api = await mockApi(n => n === 1
    ? [200, { choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_mix', arguments: '{"console":"mon","bus":5}' } }] } }] }]
    : [200, { choices: [{ message: { content: "Red's mix has keys at -10 dB." } }] }]);
  try {
    const p = groq({ apiKey: 'gsk_test_key_123', baseUrl: api.base });
    const r = await runAgent({ question: "What's in Red's mix?", provider: p, ctx: ctxFor() });
    assert.equal(r.answer, "Red's mix has keys at -10 dB.");
    const [first, second] = api.got;
    assert.equal(first.url, '/chat/completions');
    assert.equal(first.headers.authorization, 'Bearer gsk_test_key_123');
    assert.equal(first.body.model, 'openai/gpt-oss-120b');
    assert.equal(first.body.messages[0].role, 'system');
    assert.equal(first.body.tools[0].type, 'function');
    assert.equal(first.body.tools.find(t => t.function.name === 'get_mix').function.parameters.additionalProperties, false);
    const msgs = second.body.messages;
    assert.deepEqual(msgs.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
    assert.equal(msgs[2].tool_calls[0].function.arguments, '{"console":"mon","bus":5}');
    assert.equal(msgs[3].tool_call_id, 'call_1');
    assert.match(msgs[3].content, /Red's in-ear/);
  } finally { api.close(); }
});

test('Gemini: function declarations in its schema subset, function responses, and errors in plain words', async () => {
  const api = await mockApi((n, req) => n === 1
    ? [200, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'troubleshoot', args: { problem: 'inear', person: 'blue' } } }] } }] }]
    : n === 2 ? [200, { candidates: [{ content: { role: 'model', parts: [{ text: "Blue's own mic is all the way down in her mix." }] } }] }]
    : [401, { error: { message: 'API key not valid.' } }]);
  try {
    const p = gemini({ apiKey: 'AIza_test_key_456', baseUrl: api.base });
    const r = await runAgent({ question: "Blue can't hear herself", provider: p, ctx: ctxFor() });
    assert.match(r.answer, /all the way down/);
    const [first, second] = api.got;
    assert.equal(first.url, '/models/gemini-flash-latest:generateContent');
    assert.equal(first.headers['x-goog-api-key'], 'AIza_test_key_456');
    assert.ok(!first.url.includes('key='), 'the key is not in the URL');
    assert.match(first.body.systemInstruction.parts[0].text, /sound assistant/);
    const decls = first.body.tools[0].functionDeclarations;
    assert.ok(!JSON.stringify(decls).includes('additionalProperties'));
    assert.ok(!JSON.stringify(decls).includes('"pattern"'));
    assert.equal(decls.find(d => d.name === 'get_status').parameters, undefined, 'no parameters for a tool without inputs');
    assert.deepEqual(second.body.contents.map(c => c.role), ['user', 'model', 'user']);
    assert.equal(second.body.contents[2].parts[0].functionResponse.name, 'troubleshoot');
    assert.ok(second.body.contents[2].parts[0].functionResponse.response.content.verdict);
    await assert.rejects(p.chat({ system: 's', messages: [{ role: 'user', text: 'x' }], tools: [] }), e => e instanceof ProviderError && /API key was refused/.test(e.message));
  } finally { api.close(); }
  assert.deepEqual(geminiSchema({ type: 'object', additionalProperties: false, properties: { a: { type: 'string', pattern: 'x', enum: ['y'] } } }), { type: 'object', properties: { a: { type: 'string', enum: ['y'] } } });
  assert.deepEqual(providersFrom({ provider: 'groq', backup: 'none', keys: { groq: '' } }), []);
  assert.deepEqual(providersFrom({ provider: 'none', backup: 'groq', keys: { groq: 'k' } }), [], 'no main provider means no AI');
  const both = providersFrom({ provider: 'gemini', backup: 'groq', models: { gemini: '', groq: 'llama-3.1-8b-instant' }, keys: { gemini: 'k', groq: 'k2' } });
  assert.deepEqual(both.map(p => [p.name, p.model]), [['Gemini', 'gemini-flash-latest'], ['Groq', 'llama-3.1-8b-instant']]);
  assert.deepEqual(providersFrom({ provider: 'gemini', backup: 'groq', keys: { gemini: '', groq: 'k2' } }).map(p => p.name), ['Groq'], 'a provider without a key is skipped');
});

test('over HTTP: AI settings never send the key back, and Test the connection works', async () => {
  const api = await mockApi(() => [200, { choices: [{ message: { content: 'OK' } }] }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-ai-'));
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: '' }, mon: { label: 'Monitor X32', host: '' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } },
    safety: { foh: {}, mon: {} },
    ai: { provider: 'groq', backup: 'none', models: { groq: '', gemini: '' }, keys: { groq: '', gemini: '' } }
  };
  const server = createServer({ config, dataDir: dir, clients: new Map(), history: new History({ dir }), applier: {}, takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), aiOptions: { fetchBase: api.base } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    assert.equal((await post('/api/ai/test', { pin: '1234', provider: 'groq' })).status, 409);
    assert.equal((await post('/api/setup', { currentPin: '1234', ai: { provider: 'groq', keys: { groq: 'short' } } })).status, 400);
    assert.equal((await post('/api/setup', { currentPin: '1234', ai: { provider: 'openai' } })).status, 400);
    assert.equal((await post('/api/setup', { currentPin: '1234', ai: { provider: 'groq', models: { groq: '' }, keys: { groq: 'gsk_live_secret_key_789' } } })).status, 200);
    const setup = await fetch(base + '/api/setup').then(r => r.text());
    assert.ok(!setup.includes('gsk_live_secret_key_789'));
    assert.deepEqual(JSON.parse(setup).ai.hasKey, { groq: true, gemini: false });
    assert.equal((await post('/api/ai/test', { pin: '0000' })).status, 403);
    const t = await post('/api/ai/test', { pin: '1234', provider: 'groq' });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.deepEqual([t.body.provider, t.body.reply], ['Groq', 'OK']);
    assert.equal(api.got[0].headers.authorization, 'Bearer gsk_live_secret_key_789');
    const saved = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
    assert.equal(fs.statSync(path.join(dir, 'config.json')).mode & 0o777, 0o600);
    assert.ok(saved.includes('gsk_live_secret_key_789'));
    // A blank key keeps the saved one; clearKeys removes it.
    await post('/api/setup', { currentPin: '1234', ai: { provider: 'groq', keys: { groq: '' } } });
    assert.equal(JSON.parse(await fetch(base + '/api/setup').then(r => r.text())).ai.hasKey.groq, true);
    await post('/api/setup', { currentPin: '1234', ai: { clearKeys: ['groq'] } });
    assert.equal(JSON.parse(await fetch(base + '/api/setup').then(r => r.text())).ai.hasKey.groq, false);
  } finally { server.close(); api.close(); }
});

test('over HTTP: Ask uses the main AI, then the backup, then the simple reader; follow-ups keep the conversation', async () => {
  // One stand-in serves both APIs: /models/... is Gemini, /chat/completions is Groq.
  let geminiDown = false;
  let groqDown = false;
  const api = await mockApi((n, req) => {
    if (req.url.startsWith('/models/')) {
      if (geminiDown) return [429, { error: { message: 'Resource exhausted.' } }];
      const last = req.body.contents.at(-1);
      if (last.parts[0].functionResponse) return [200, { candidates: [{ content: { parts: [{ text: "The plan turns the keys up 3 dB in Red's in-ear. Press Apply to make it." }] } }] }];
      if (/whose/i.test(JSON.stringify(req.body.contents)) && req.body.contents.length > 1) {
        // The follow-up: the earlier question and answer came along.
        return [200, { candidates: [{ content: { parts: [{ functionCall: { name: 'propose_changes', args: { title: 'Red: more keys', changes: [{ console: 'mon', target: 'ch/17', setting: 'send_level', bus: 5, change_db: 3, reason: 'Red wants more keys' }] } } }] } }] }];
      }
      return [200, { candidates: [{ content: { parts: [{ text: 'Whose in-ear do you mean?' }] } }] }];
    }
    if (groqDown) return [503, { error: { message: 'Over capacity.' } }];
    return [200, { choices: [{ message: { content: 'Groq here: everything looks fine.' } }] }];
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-ask-ai-'));
  const config = {
    port: 0,
    consoles: { foh: { label: 'FOH X32', host: 'x' }, mon: { label: 'Monitor X32', host: 'y' } },
    pins: { team: hashPin('1234') },
    companion: { url: 'http://127.0.0.1:1', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } },
    safety: { foh: {}, mon: {} },
    ai: { provider: 'gemini', backup: 'groq', models: { groq: '', gemini: '' }, keys: { groq: 'gsk_test_key_123', gemini: 'AIza_test_key_456' } }
  };
  const clients = new Map([['foh', church('foh')], ['mon', church('mon')]]);
  const server = createServer({ config, dataDir: dir, clients, history: new History({ dir }), applier: {}, takeSnapshot: () => ({}), restartClients: () => {}, events: new EventEmitter(), aiOptions: { fetchBase: api.base } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    assert.deepEqual((await fetch(base + '/api/ask').then(r => r.json())).ai, ['Gemini', 'Groq']);
    const q1 = await post('/api/ask', { pin: '1234', text: 'more keys in my ears' });
    assert.deepEqual([q1.body.kind, q1.body.by, q1.body.answer, q1.body.plan], ['answer', 'Gemini', 'Whose in-ear do you mean?', null]);
    assert.match(q1.body.conversation, /^[a-f0-9]{16}$/);

    const q2 = await post('/api/ask', { pin: '1234', text: "Red's", conversation: q1.body.conversation });
    assert.equal(q2.body.by, 'Gemini');
    assert.match(q2.body.answer, /Press Apply/);
    assert.equal(q2.body.plan.changes.length, 1);
    assert.match(q2.body.plan.title, /^Ask: /);
    const sent = api.got.filter(g => g.url.startsWith('/models/')).at(-2).body.contents;
    assert.deepEqual(sent.slice(0, 3).map(c => [c.role, c.parts[0].text]), [['user', 'more keys in my ears'], ['model', 'Whose in-ear do you mean?'], ['user', "Red's"]]);

    geminiDown = true;
    const q3 = await post('/api/ask', { pin: '1234', text: 'Is everything OK?' });
    assert.deepEqual([q3.body.by, q3.body.answer], ['Groq', 'Groq here: everything looks fine.']);
    assert.match(q3.body.notice, /Gemini: the free limit was reached.*Groq answered instead/);

    groqDown = true;
    const q4 = await post('/api/ask', { pin: '1234', text: 'mute channel 8' });
    assert.deepEqual([q4.body.by, q4.body.kind], ['parser', 'changes']);
    assert.match(q4.body.notice, /simple reader did/);
    assert.equal(q4.body.plan.changes[0].path, '/ch/08/mix/on');
    const q5 = await post('/api/ask', { pin: '1234', text: "What's in Yellow's mix?" });
    assert.deepEqual([q5.body.by, q5.body.kind], ['parser', 'answer']);
    assert.match(q5.body.answer, /^Yellow's in-ear is monitor mix 8/);

    // Asking for the simple reader skips the AI.
    const before = api.got.length;
    assert.equal((await post('/api/ask', { pin: '1234', text: 'mute channel 8', simple: true })).body.by, 'parser');
    assert.equal(api.got.length, before);
    assert.equal((await post('/api/ask', { text: 'hi' })).status, 403);
  } finally { server.close(); api.close(); }
});

test("Gemini: a thinking model's parts, thought signatures included, go back exactly as they came", async () => {
  const call = { functionCall: { id: 'fc-1', name: 'get_setup', args: {} }, thoughtSignature: 'c2lnbmF0dXJl' };
  const api = await mockApi(n => n === 1
    ? [200, { candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }, call] } }] }]
    : [200, { candidates: [{ content: { role: 'model', parts: [{ text: 'Yellow is channel 16.' }] } }] }]);
  try {
    const r = await runAgent({ question: 'Which channel is Yellow?', provider: gemini({ apiKey: 'AIza_test_key_456', baseUrl: api.base }), ctx: ctxFor() });
    assert.equal(r.answer, 'Yellow is channel 16.');
    const sent = api.got[1].body.contents;
    assert.deepEqual(sent[1].parts[1], call, 'the signature went back with the call');
    assert.equal(sent[2].parts[0].functionResponse.id, 'fc-1', "Gemini's own call id is echoed");
    assert.equal(sent[2].parts[0].functionResponse.name, 'get_setup');
  } finally { api.close(); }
});

test('a retired model is swapped for a current one from the provider’s list, once, and reported', async () => {
  const api = await mockApi((n, req) => {
    if (req.method === 'GET') return [200, { object: 'list', data: [{ id: 'whisper-large-v3' }, { id: 'llama-3.1-8b-instant' }, { id: 'openai/gpt-oss-120b' }, { id: 'openai/gpt-oss-20b' }] }];
    if (req.body.model === 'llama-3.3-70b-versatile') return [404, { error: { message: 'The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.', code: 'model_not_found' } }];
    return [200, { choices: [{ message: { content: 'OK' } }] }];
  });
  const saved = [];
  try {
    const p = groq({ apiKey: 'gsk_test_key_123', model: 'llama-3.3-70b-versatile', baseUrl: api.base, onModel: (to, from) => saved.push([from, to]) });
    const r = await p.chat({ system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [] });
    assert.equal(r.text, 'OK');
    assert.equal(p.model, 'openai/gpt-oss-120b');
    assert.deepEqual(saved, [['llama-3.3-70b-versatile', 'openai/gpt-oss-120b']]);
    assert.deepEqual(api.got.map(g => [g.method, g.url]), [['POST', '/chat/completions'], ['GET', '/models'], ['POST', '/chat/completions']]);
  } finally { api.close(); }
  // A refused key is not a retired model: no swap.
  assert.equal(modelGone(new ProviderError('Groq: the API key was refused.', { status: 401 })), false);
  const deprecated = new ProviderError('Gemini: error 400.', { status: 400 });
  deprecated.detail = 'models/gemini-2.5-flash is deprecated. Please update your code to use models/gemini-3.5-flash-lite.';
  assert.equal(modelGone(deprecated), true);
  // Gemini: the newest plain Flash, not lite, image or preview builds.
  assert.equal(pickModel('gemini', ['gemini-2.5-flash', 'gemini-3.6-flash', 'gemini-3.6-flash-lite', 'gemini-3.8-flash-image', 'gemini-flash-latest', 'gemini-3.8-flash-preview-05']), 'gemini-3.6-flash');
  assert.equal(pickModel('gemini', ['gemini-flash-latest', 'gemini-3.5-flash-lite'], 'gemini-3.5-flash-lite'), 'gemini-flash-latest');
  assert.equal(pickModel('gemini', ['gemini-3.5-flash-lite'], 'gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite', 'the suggested one when nothing better is there');
});

test('the simple reader answers "What\'s in Yellow\'s mix?" from the monitor X32', () => {
  const mon = church('mon', { '/ch/16/mix/08/on': 1, '/ch/16/mix/08/level': 0.75, '/ch/17/mix/08/on': 1, '/ch/17/mix/08/level': 0.5 });
  const ctx = { ...ctxFor(), consoles: { foh: church('foh'), mon } };
  const r = runTool('get_mix', { console: 'mon', bus: 8 }, ctx);
  assert.ok(r.ok);
  const text = describeMix(r.result, "Yellow's in-ear");
  assert.match(text, /^Yellow's in-ear is monitor mix 8/);
  assert.match(text, /In the mix:\n• Yellow \(ch 16\): 0 dB\n/);
  assert.match(text, /\n• Keys L \(ch 17\): -10 dB\n/);
});
