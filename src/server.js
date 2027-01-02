// The bridge's web server: serves the status page and a small JSON API.
// Phase 1 is read-only toward the consoles; the only writes are the bridge's own
// settings (setup page) and snapshots on the Mac mini.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { faderToDb, gainToDb } from './x32/law.js';
import { hashPin, checkPin, saveConfig, needsSetup } from './config.js';
import { discover } from './x32/discover.js';
import { parseHost } from './x32/client.js';
import { channelInput, channelsOnHeadamp } from './x32/patch.js';
import { diagnose, PROBLEMS, p16Choices, traceChoices } from './troubleshoot.js';
import { parse } from './ai/parse.js';
import { PROVIDERS, providerFor, providersFrom } from './ai/providers.js';
import { runAgent, isProviderTrouble } from './ai/agent.js';
import { runTool, runToolLive, refreshListed, toolSpecs, describeMix, deskNames } from './ai/tools.js';
import { Flows, PANELS, NAME_RE, questionsFor, choicesFor, withAnswers, stepWords } from './flows.js';
import { buildRestore, PARTS as RESTORE_PARTS } from './restore.js';
import { selfTest } from './selftest.js';
import { CHANNELS, IN_EARS, WEDGES } from './knowledge/setup.js';
import { GROUPS, buildSetup } from './setups.js';
import { listMixes, strips, buildLevels } from './levels.js';
import { checkPlan } from './safety/rules.js';
import { limitsFor, cleanSafety, CONFIRM_KINDS } from './safety/limits.js';
import { macChecks, openSuperRack } from './mac.js';
import { sendEmail, parseRecipients, EMAIL_OK, summaryEmail } from './email.js';
import { sceneList, sceneChanges, findScenes } from './scenes.js';
import { press, check as checkCompanion, BUTTONS, pressQuestion } from './companion.js';
import crypto from 'node:crypto';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const two = n => String(n).padStart(2, '0');
const three = n => String(n).padStart(3, '0');

function send(res, code, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); }
    });
  });
}

const finite = n => (Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

/** One console's channel strips, as the status page shows them. */
export function channelRows(client) {
  const rows = [];
  for (let c = 1; c <= 32; c++) {
    const p = `/ch/${two(c)}`;
    rows.push({
      n: c,
      name: client.get(`${p}/config/name`) || '',
      on: client.get(`${p}/mix/on`),
      faderDb: client.get(`${p}/mix/fader`) === undefined ? null : finite(faderToDb(client.get(`${p}/mix/fader`))),
      // Gain and 48V belong to the preamp the patch actually feeds this channel from (none for card or USB).
      ...(() => {
        const input = channelInput(client, c);
        const ha = input.headamp === null ? null : three(input.headamp);
        const gain = ha === null ? undefined : client.get(`/headamp/${ha}/gain`);
        return { source: input.known ? input.source + (input.block ? ` · ${input.block}` : '') : null, gainDb: gain === undefined ? null : gainToDb(gain), phantom: ha === null ? undefined : client.get(`/headamp/${ha}/phantom`) };
      })()
    });
  }
  return rows;
}

/**
 * What a checked plan needs before it can be applied, beyond the team PIN: the "I've checked
 * this" tick box, during the live-service lock or for a kind of change the safety settings
 * always want a second look at.
 * @returns {{confirm: boolean, confirmText: string}}
 */
export function serviceGate(checked, lock) {
  const n = checked.allowed.length;
  const confirm = !!lock || !!checked.needsConfirm;
  // Scene commands say what they do in the tick box itself.
  const scene = [...new Set(checked.allowed.map(c => c.confirmText).filter(Boolean))];
  const recall = checked.allowed.some(c => c.action === 'sceneLoad');
  const sceneText = scene.length
    ? `I know this plan ${scene.join(' and ')}${recall ? ': Undo only puts back mutes, faders, sends, names and colours' : ''}`
    : '';
  const confirmText = lock
    ? `The service is on: I've checked ${n === 1 ? 'this change' : `these ${n} changes`} with whoever is at the desk${sceneText ? `, and ${sceneText[0].toLowerCase()}${sceneText.slice(1)}` : ''}`
    : sceneText || "I've checked these changes (the safety settings ask for a second look at some of them)";
  return { confirm, confirmText };
}

function consoleStatus(c) {
  return {
    id: c.id,
    label: c.label,
    host: c.host,
    status: c.status,
    synced: c.synced,
    info: c.info,
    lastHeard: c.lastHeard || null,
    mirrored: c.values.size,
    total: c.params.size
  };
}

/**
 * @param {object} ctx
 * @param {object} ctx.config        loaded config (mutated by setup)
 * @param {string} ctx.dataDir
 * @param {Map<string, import('./x32/client.js').X32Client>} ctx.clients
 * @param {import('./history.js').History} ctx.history
 * @param {(reason: string) => object} ctx.takeSnapshot
 * @param {() => void} ctx.restartClients
 * @param {import('node:events').EventEmitter} ctx.events   emits 'change' and 'logged'
 */
/** How long one entry of the team PIN keeps a browser unlocked. */
export const SESSION_MS = 5 * 60 * 60 * 1000;
const COOKIE = 'bridge_session';

export function createServer(ctx) {
  // Settings saved before the email feature have no email section.
  ctx.config.email ??= { user: '', pass: '', to: [] };
  const streams = new Set();
  const nowMs = () => (ctx.clock ? ctx.clock() : Date.now());

  // The team PIN is entered once per browser: it unlocks that browser for 5 hours (a fixed time,
  // not extended by use). Sessions live in memory, so restarting the bridge locks everyone.
  const sessions = new Map(); // token -> expires (ms)
  const conversations = new Map(); // Ask: id -> { messages, at }
  const tokenOf = req => {
    const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{48})`));
    return m ? m[1] : null;
  };
  const sessionOf = req => {
    const t = tokenOf(req);
    const exp = t && sessions.get(t);
    if (!exp) return null;
    if (exp <= nowMs()) { sessions.delete(t); return null; }
    return { token: t, until: exp };
  };
  // Wrong PINs: at most 5 a minute, so a 4-digit PIN can't be tried one by one.
  let wrong = [];
  const tooManyWrong = () => { const n = nowMs(); wrong = wrong.filter(t => n - t < 60000); return wrong.length >= 5; };
  /** The team PIN in the body, or a browser unlocked with it in the last 5 hours. */
  const authorized = (req, body, field = 'pin') => {
    if (sessionOf(req)) return true;
    if (tooManyWrong()) return false;
    if (body?.[field] != null && checkPin(String(body[field]), ctx.config.pins.team)) return true;
    if (body?.[field] != null) wrong.push(nowMs());
    return false;
  };
  const denied = res => send(res, 403, { error: tooManyWrong() ? 'Too many wrong PINs; wait a minute.' : 'Enter the team PIN', needPin: true });
  const plans = new Map(); // id -> proposed plan, kept 15 minutes
  const flows = ctx.flows ?? new Flows(ctx.dataDir);
  const sources = new Map(); // plan id -> the request it came from, kept an hour so an applied plan can still be saved as a flow
  /** What the page needs to offer a plan as a flow. */
  const flowDraft = (id, src) => ({ plan: id, name: String(src.input.title || (src.tool === 'propose_button' ? (src.input.button === 'waves' ? 'Turn on Waves' : BUTTONS[src.input.button].label) : 'New button')).slice(0, 40), steps: stepWords(src), questions: questionsFor(src) });
  const troubleOpts = { lastLevel: (cid, p) => ctx.history?.lastLevel?.(cid, p) };
  // Each console's safety limits from the settings, and which channels a preamp feeds (for the 48V lock).
  const safetyOpts = consoles => ({
    limitsOf: cid => limitsFor(ctx.config, cid),
    phantomChannelsOf: (cid, headamp) => (consoles[cid] ? channelsOnHeadamp(consoles[cid], headamp) : [])
  });

  /**
   * Check a set of proposed changes against the rules and keep it as a plan for 15 minutes.
   * Start up, Levels, Troubleshoot and the assistant's propose_changes all come through here.
   */
  function makePlan(setup, consoles) {
    const checked = checkPlan(setup.changes, (cid, p) => consoles[cid]?.get(p), { serviceLock: lockState().on, ...safetyOpts(consoles) });
    checked.refused.unshift(...(setup.refused || []));
    const id = crypto.randomBytes(6).toString('hex');
    plans.set(id, { id, title: setup.title, changes: checked.allowed, createdAt: Date.now() });
    for (const [k, v] of sources) if (Date.now() - v.at > 3600000) sources.delete(k);
    if (setup.source && !setup.flow) sources.set(id, { ...setup.source, at: Date.now() });
    for (const [k, v] of plans) if (Date.now() - v.createdAt > 15 * 60000) plans.delete(k);
    const gate = serviceGate(checked, lockState().on);
    return { id, title: setup.title, steps: (typeof setup.steps === 'function' ? setup.steps(checked.allowed) : setup.steps) || [], changes: checked.allowed, refused: checked.refused, confirmLive: gate.confirm, confirmText: gate.confirmText, ...(sources.has(id) ? { flow: flowDraft(id, sources.get(id)) } : {}) };
  }

  /**
   * Options for the AI providers. When a provider retires the saved model and the bridge
   * switches to a current one, the new name is saved, so Settings shows it and the next
   * question goes straight there.
   */
  const aiOpts = () => ({
    ...ctx.aiOptions,
    onModel: (id, to) => {
      ctx.config.ai.models[id] = to;
      try { saveConfig(ctx.dataDir, ctx.config); } catch { /* still works for this run */ }
    }
  });
  const switchedNote = p => (p.switched ? `${p.name} no longer offers ${p.switched.from}, so the bridge switched to ${p.switched.to} and saved it in Settings.` : '');

  /** What the assistant's tools run with: the live consoles, the lock, limits, history, and makePlan. */
  const toolCtx = () => {
    const consoles = { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') };
    return {
      consoles,
      lockState,
      limitsOf: cid => limitsFor(ctx.config, cid),
      history: ctx.history,
      buttons: ctx.config.companion.buttons,
      lastLevel: troubleOpts.lastLevel,
      propose: setup => makePlan(setup, consoles)
    };
  };
  // At most 60 tool calls a minute: the Ask box will sit behind this too.
  let toolCalls = [];
  const toolLimiter = () => {
    const now = Date.now();
    toolCalls = toolCalls.filter(t => now - t < 60000);
    if (toolCalls.length >= 60) return false;
    toolCalls.push(now);
    return true;
  };

  // The live-service lock: on automatically on Sundays from 9 am to 1 pm (Mac mini time),
  // or turned on or off by hand for the rest of the day.
  let lockManual = null; // { on, until }
  const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); };
  const lockState = () => {
    const now = ctx.now ? ctx.now() : new Date();
    if (lockManual && Date.now() < lockManual.until) return { on: lockManual.on, why: lockManual.on ? 'Turned on by hand' : 'Turned off by hand' };
    const auto = now.getDay() === 0 && now.getHours() >= 9 && now.getHours() < 13;
    return { on: auto, why: auto ? 'Sunday service hours (9 am to 1 pm)' : 'Outside service hours' };
  };

  /** Press a Stream Deck button and log it. What the desk reports next is put down to this press, not to "desk, iPad or Stream Deck". */
  async function pressLogged(action) {
    const { label, consoles: desks } = BUTTONS[action];
    const source = `right after "${label}" was pressed on the bridge`;
    for (const cid of desks) ctx.clients.get(cid)?.tagChanges?.(source, 10000);
    try {
      await press(ctx.config.companion.url, ctx.config.companion.buttons[action]);
    } catch (e) {
      // It may have been pressed: keep putting what the desk reports down to it, and say so in History.
      if (e.maybe) ctx.history.note({ console: desks[0], what: `Stream Deck button "${label}" sent, but Companion didn't answer: it may have been pressed`, source: 'the bridge page, with the team PIN' });
      else for (const cid of desks) ctx.clients.get(cid)?.untag?.(source);
      throw e;
    }
    ctx.history.note({ console: desks[0], what: `Stream Deck button "${label}" pressed`, source: 'the bridge page, with the team PIN' });
  }

  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(msg);
  };
  ctx.events.on('logged', line => broadcast('logged', line));
  const statusTimer = setInterval(() => {
    if (streams.size) broadcast('status', status());
  }, 2000);

  /**
   * Waves sends the vocals through SuperRack and the button doesn't open it, so with the Mac not ready they'd
   * go silent. Returns why not, or null. When SuperRack is closed the bridge opens it, but never presses in the
   * same go: it can't see whether the right session loaded, so a person looks and applies again.
   */
  async function wavesNotReady() {
    const bad = (await (ctx.macChecks ?? macChecks)()).filter(c => c.status === 'problem');
    if (bad.some(c => c.closed) && await (ctx.openSuperRack ?? openSuperRack)()) {
      const rest = bad.filter(c => !c.closed).map(c => ` ${c.detail}`).join('');
      return `SuperRack was closed, so the bridge is opening it on the Mac mini. Waves hasn't been pressed yet. When SuperRack has loaded, check it has the Sunday session, then apply again.${rest}`;
    }
    return bad.length ? `Waves wasn't pressed: channels 8–16 would go silent. ${bad.map(c => c.detail).join(' ')} Then try again. If the Mac really is ready, press Waves on the Stream Deck.` : null;
  }

  function status() {
    return {
      needsSetup: needsSetup(ctx.config),
      lock: lockState(),
      consoles: [...ctx.clients.values()].map(consoleStatus),
      startedAt: ctx.startedAt
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://bridge');
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === 'GET /api/status') return send(res, 200, status());

      if (route === 'GET /api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`);
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return;
      }

      const levelConsoles = () => ({ foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') });
      if (route === 'GET /api/levels') {
        return send(res, 200, { mixes: listMixes(levelConsoles()).map(({ id, label, group }) => ({ id, label, group })) });
      }

      let m = url.pathname.match(/^\/api\/levels\/([\w-]+)$/);
      if (req.method === 'GET' && m) {
        const mix = listMixes(levelConsoles()).find(x => x.id === m[1]);
        if (!mix) return send(res, 404, { error: "That mix isn't available: is its console connected?" });
        // The faders stop at this console's limits from the safety settings.
        const lim = limitsFor(ctx.config, mix.console);
        const rows = strips(mix, ctx.clients.get(mix.console)).map(r => ({ ...r, maxDb: Math.min(r.maxDb, r.maxDb === 0 ? lim.mainMaxDb : lim.faderMaxDb) }));
        return send(res, 200, { mix: { id: mix.id, label: mix.label, console: mix.console }, strips: rows, lock: lockState(), stepMaxDb: lim.stepMaxDb });
      }

      m = url.pathname.match(/^\/api\/consoles\/(foh|mon)\/channels$/);
      if (req.method === 'GET' && m) {
        const c = ctx.clients.get(m[1]);
        return send(res, 200, { console: consoleStatus(c), channels: channelRows(c) });
      }

      if (route === 'GET /api/history') {
        const limit = Math.min(1000, Number(url.searchParams.get('limit')) || 200);
        return send(res, 200, { changes: ctx.history.recent(limit) });
      }

      if (route === 'GET /api/snapshots') return send(res, 200, { snapshots: ctx.history.snapshots().reverse(), parts: RESTORE_PARTS });

      // Put a console back to a snapshot: a plan like any other.
      if (route === 'POST /api/snapshots/plan') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        const name = String(body.name ?? '');
        if (!ctx.history.snapshots().includes(name)) return send(res, 404, { error: 'That snapshot is not there any more.' });
        if (body.console !== 'foh' && body.console !== 'mon') return send(res, 400, { error: 'Pick which console.' });
        const parts = (Array.isArray(body.parts) ? body.parts : []).filter(p => Object.hasOwn(RESTORE_PARTS, p));
        if (!parts.length) return send(res, 400, { error: 'Pick what to restore.' });
        const c = ctx.clients.get(body.console);
        if (c?.status !== 'online' || !c.synced || (parts.includes('processing') && !c.filled)) return send(res, 409, { error: `${c?.label ?? 'That console'} isn't connected and read yet.` });
        let snap;
        try { snap = ctx.history.load(name); } catch { return send(res, 500, { error: "That snapshot's file can't be read." }); }
        const setup = buildRestore(snap, body.console, parts, c);
        if (setup.error) return send(res, 409, { error: setup.error });
        return send(res, 200, makePlan(setup, { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') }));
      }

      // Settings → Check everything.
      if (route === 'POST /api/selftest') {
        const body = await readJson(req);
        if (ctx.config.pins.team && !authorized(req, body)) return denied(res);
        if (!toolLimiter()) return send(res, 429, { error: 'Too many requests; wait a minute.' });
        const providers = () => Object.keys(PROVIDERS).map(id => ({ id, label: PROVIDERS[id].label, p: providerFor(ctx.config.ai, id, aiOpts()) })).filter(x => x.p)
          .map(({ id, label, p }) => ({ id, label, test: async () => { const t = Date.now(); await p.chat({ system: 'Reply with the single word OK.', messages: [{ role: 'user', text: 'Are you there?' }], tools: [], signal: AbortSignal.timeout(20000) }); return { model: p.model, ms: Date.now() - t }; } }));
        return send(res, 200, await selfTest({ clients: ctx.clients, config: ctx.config, dataDir: ctx.dataDir, providers, lock: lockState(), now: ctx.now ? ctx.now() : new Date() }));
      }

      if (route === 'POST /api/snapshots') {
        const body = await readJson(req);
        if (ctx.config.pins.team && !authorized(req, body)) return denied(res);
        const snap = ctx.takeSnapshot(body.afterService ? 'after-service' : 'manual');
        return send(res, 200, { name: snap.name });
      }

      if (route === 'GET /api/summary') return send(res, 200, ctx.history.weeklySummary());

      // Email: a test message, or this week's summary now (it also goes out by itself after Sunday's snapshot).
      if (route === 'POST /api/email/test' || route === 'POST /api/email/summary') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        if (!toolLimiter()) return send(res, 429, { error: 'Too many requests; wait a minute.' });
        const e = ctx.config.email;
        let mail;
        if (route === 'POST /api/email/test') {
          mail = { subject: 'Sound desk bridge: test email', text: 'This is a test from the sound desk bridge on the Mac mini. The weekly summary of desk changes will come from this address after each Sunday service.\n' };
        } else {
          const summary = ctx.history.weeklySummary();
          if (!summary.file) return send(res, 409, { error: summary.text });
          mail = summaryEmail(summary);
        }
        try {
          await (ctx.sendEmail || sendEmail)({ user: e.user, pass: e.pass, to: e.to, ...mail });
          return send(res, 200, { ok: true, to: e.to });
        } catch (err) {
          return send(res, 502, { error: err.message });
        }
      }

      if (route === 'GET /api/troubleshoot') {
        return send(res, 200, {
          problems: PROBLEMS,
          channels: Object.entries(CHANNELS).map(([n, c]) => ({ n: Number(n), name: c.name })),
          people: Object.entries(IN_EARS).map(([id, p]) => ({ id, label: p.label })),
          wedges: Object.entries(WEDGES).map(([id, w]) => ({ id, label: w.label })),
          p16: p16Choices({ foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') }),
          trace: traceChoices({ foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') })
        });
      }

      // Things muted or turned down that nobody would notice (DCAs, mute groups, masters), for the banner on every tab.
      if (route === 'GET /api/alerts') {
        const r = diagnose({ problem: 'scan' }, { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') }, troubleOpts);
        // "FOH X32: DCA 3 (Keys) is muted."
        return send(res, 200, { alerts: r.steps.filter(s => s.status === 'problem').map(s => `${s.title.split(' · ')[0]}: ${s.detail.split('. ')[0].replace(/\.$/, '')}`) });
      }

      if (route === 'POST /api/troubleshoot') {
        const body = await readJson(req);
        // Meters are only requested while someone is troubleshooting.
        for (const c of ctx.clients.values()) c.watchMeters(30000);
        return send(res, 200, diagnose(body, { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') }, troubleOpts));
      }

      if (route === 'GET /api/discover') return send(res, 200, { found: await discover() });

      if (route === 'GET /api/setup') {
        return send(res, 200, {
          needsSetup: needsSetup(ctx.config),
          hasTeamPin: !!ctx.config.pins.team,
          consoles: ctx.config.consoles,
          companion: ctx.config.companion,
          safety: { foh: limitsFor(ctx.config, 'foh'), mon: limitsFor(ctx.config, 'mon') },
          // The AI keys themselves never go back to the page.
          ai: {
            provider: ctx.config.ai.provider,
            backup: ctx.config.ai.backup,
            models: ctx.config.ai.models,
            hasKey: Object.fromEntries(Object.keys(PROVIDERS).map(k => [k, !!ctx.config.ai.keys[k]])),
            providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, defaultModel: p.defaultModel, keyUrl: p.keyUrl }))
          },
          confirmKinds: CONFIRM_KINDS,
          // The app password never goes back to the page.
          email: { user: ctx.config.email.user, to: ctx.config.email.to, hasPassword: !!ctx.config.email.pass }
        });
      }

      if (route === 'POST /api/setup') {
        const body = await readJson(req);
        // Once a team PIN exists, changing settings needs it.
        if (ctx.config.pins.team && !authorized(req, body, 'currentPin')) return denied(res);
        let hostsChanged = false;
        for (const id of ['foh', 'mon']) {
          const host = body.consoles?.[id]?.host;
          if (host !== undefined) {
            if (host && !parseHost(host)) return send(res, 400, { error: `Address for ${id} isn't valid` });
            if (ctx.config.consoles[id].host !== String(host).trim()) hostsChanged = true;
            ctx.config.consoles[id].host = String(host).trim();
          }
        }
        if (body.companion) {
          if (body.companion.url !== undefined) ctx.config.companion.url = String(body.companion.url).trim();
          for (const [k, v] of Object.entries(body.companion.buttons || {})) {
            if (!(k in ctx.config.companion.buttons)) continue;
            if (v && !/^\d+\/\d+\/\d+$/.test(String(v).trim())) return send(res, 400, { error: 'Button locations look like 1/0/2 (page/row/column)' });
            ctx.config.companion.buttons[k] = String(v || '').trim();
          }
        }
        if (body.safety) ctx.config.safety = cleanSafety(body.safety);
        if (body.email) {
          const e = body.email;
          const next = { ...ctx.config.email };
          if (e.user !== undefined) {
            const u = String(e.user).trim();
            if (u && !EMAIL_OK.test(u)) return send(res, 400, { error: "The Gmail address doesn't look right" });
            next.user = u;
          }
          // A blank password keeps the saved one; clearPassword removes it.
          if (e.pass) {
            const pw = String(e.pass).replace(/\s+/g, '');
            if (!/^[\x21-\x7e]{8,64}$/.test(pw)) return send(res, 400, { error: "That app password doesn't look right (Google shows 16 letters)" });
            next.pass = pw;
          }
          if (e.clearPassword) next.pass = '';
          if (e.to !== undefined) {
            try { next.to = parseRecipients(e.to); } catch (err) { return send(res, 400, { error: err.message }); }
          }
          ctx.config.email = next;
        }
        if (body.ai) {
          // Checked in full before anything is kept.
          const a = body.ai;
          const next = structuredClone(ctx.config.ai);
          for (const which of ['provider', 'backup']) {
            if (a[which] === undefined) continue;
            if (a[which] !== 'none' && !PROVIDERS[a[which]]) return send(res, 400, { error: 'Unknown AI provider' });
            next[which] = a[which];
          }
          for (const [k, v] of Object.entries(a.models || {})) {
            if (!(k in PROVIDERS)) continue;
            const m = String(v ?? '').trim();
            if (m && !/^[A-Za-z0-9._:\/-]{1,80}$/.test(m)) return send(res, 400, { error: "That model name doesn't look right" });
            next.models[k] = m;
          }
          for (const [k, v] of Object.entries(a.keys || {})) {
            if (!(k in PROVIDERS)) continue;
            // A blank key keeps the saved one; clearKeys removes it.
            if (v && !/^[\x21-\x7e]{10,200}$/.test(String(v).trim())) return send(res, 400, { error: "That API key doesn't look right" });
            if (v) next.keys[k] = String(v).trim();
          }
          for (const k of a.clearKeys || []) if (k in PROVIDERS) next.keys[k] = '';
          ctx.config.ai = next;
        }
        for (const which of ['team']) {
          const pin = body.pins?.[which];
          if (pin) {
            if (!/^\d{4,8}$/.test(String(pin))) return send(res, 400, { error: 'PINs are 4 to 8 digits' });
            ctx.config.pins[which] = hashPin(pin);
            // A new PIN locks every other browser; this one stays unlocked.
            const keep = sessionOf(req)?.token;
            for (const t of [...sessions.keys()]) if (t !== keep) sessions.delete(t);
          }
        }
        saveConfig(ctx.dataDir, ctx.config);
        if (hostsChanged) ctx.restartClients();
        return send(res, 200, { ok: true, needsSetup: needsSetup(ctx.config) });
      }

      /* ---------- phase 3: setups by buttons ---------- */

      /* ---------- scenes (4.6) ---------- */
      if (route === 'GET /api/scenes') {
        const out = {};
        for (const id of ['foh', 'mon']) {
          const c = ctx.clients.get(id);
          out[id] = { label: c?.label || id, online: c?.status === 'online', ...sceneList(c) };
        }
        return send(res, 200, out);
      }

      if (route === 'POST /api/scenes/plan') {
        const body = await readJson(req);
        if (!['foh', 'mon'].includes(body.console)) return send(res, 400, { error: 'Pick a console' });
        if (!['recall', 'save'].includes(body.action)) return send(res, 400, { error: 'Recall or save' });
        const slot = body.slot === undefined || body.slot === null || body.slot === '' ? undefined : Number(body.slot);
        const consoles = { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') };
        const sc = sceneChanges(consoles[body.console], body.console, {
          action: body.action,
          slot,
          name: typeof body.name === 'string' ? body.name : undefined,
          note: typeof body.note === 'string' ? body.note : undefined,
          reason: body.action === 'recall' ? 'Recall asked for in Scenes' : 'Save asked for in Scenes'
        });
        const title = body.action === 'recall' ? `Recall scene ${slot}` : 'Save a scene';
        return send(res, 200, makePlan({ title, changes: sc.changes, refused: sc.refused }, consoles));
      }

      if (route === 'GET /api/startup') {
        return send(res, 200, { groups: GROUPS.map(({ id, label }) => ({ id, label })), buttons: ctx.config.companion.buttons, lock: lockState() });
      }

      if (route === 'GET /api/mac') return send(res, 200, { checks: await (ctx.macChecks ?? macChecks)() });

      if (route === 'POST /api/companion/press') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        const loc = ctx.config.companion.buttons[body.action];
        if (!Object.hasOwn(BUTTONS, String(body.action)) || loc === undefined) return send(res, 400, { error: 'Unknown button' });
        const lock = lockState().on;
        // One tap is never enough: during the service the page also has to say it was checked at the desk.
        if (body.confirm !== true || (lock && body.confirmLive !== true)) return send(res, 409, { error: pressQuestion(body.action, lock), confirmPress: true, live: lock });
        const why = body.action === 'waves' ? await wavesNotReady() : null;
        if (why) return send(res, 409, { error: why });
        try { await pressLogged(body.action); } catch (e) { return send(res, 502, { error: e.message }); }
        return send(res, 200, { ok: true });
      }

      // Settings → Companion → Test: reachable, HTTP API on, locations well formed. Presses nothing.
      if (route === 'POST /api/companion/test') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        const url = typeof body.url === 'string' && body.url.trim() ? body.url.trim() : ctx.config.companion.url;
        if (!/^https?:\/\/[^\s/]+(?::\d+)?\/?$/i.test(url)) return send(res, 400, { error: 'Write the address like http://127.0.0.1:8000' });
        return send(res, 200, await checkCompanion(url, ctx.config.companion.buttons));
      }

      if (route === 'GET /api/waves-check') {
        // After Waves is on, channels 8–16 come back from SuperRack: signal on them proves the round trip.
        const foh = ctx.clients.get('foh');
        foh.watchMeters(30000);
        const rows = [];
        for (let ch = 8; ch <= 16; ch++) {
          const db = foh.channelLevelDb(ch);
          rows.push({ ch, name: foh.get(`/ch/${String(ch).padStart(2, '0')}/config/name`)?.trim() || CHANNELS[ch]?.name, db: db === null ? null : Number.isFinite(db) ? Math.round(db) : null, signal: db !== null && db > -60 });
        }
        return send(res, 200, { rows });
      }

      if (route === 'POST /api/plans') {
        const body = await readJson(req);
        const consoles = { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') };
        // Turn on Waves (Start up): the same plan as typing it in Ask.
        if (body.button !== undefined) {
          let plan = null;
          const tc = toolCtx();
          const r = runTool('propose_button', { button: body.button }, { ...tc, propose: setup => (plan = tc.propose(setup)) });
          return r.ok ? send(res, 200, plan) : send(res, 409, { error: r.error });
        }
        // A troubleshooting fix only touches the console it was found on; the other may be off.
        for (const [id, c] of Object.entries(consoles)) {
          if (body.troubleshoot) continue;
          if (!c?.synced) return send(res, 409, { error: `${c ? c.label : id} isn't connected and read yet, so a plan can't be built.` });
        }
        let setup;
        if (body.troubleshoot) {
          // The fixes are worked out again here from the consoles as they are now, never taken from the page.
          const r = diagnose(body.troubleshoot, consoles, troubleOpts);
          // The page may untick fixes (a DCA muted on purpose); it can only narrow the list, never add to it.
          if (Array.isArray(body.only)) r.fixes = r.fixes.filter(f => body.only.includes(`${f.console}|${f.path}`));
          if (!r.fixes.length) return send(res, 409, { error: body.only ? 'Tick at least one fix.' : 'Nothing on the consoles needs fixing for this any more.' });
          setup = {
            title: `Fix: ${r.title}`,
            steps: [],
            refused: [],
            changes: r.fixes.map(f => ({ console: f.console, path: f.path, value: f.value, what: f.what, reason: 'Found by Troubleshoot' }))
          };
        } else if (Array.isArray(body.levels)) setup = { steps: [], ...buildLevels(body.levels, consoles) };
        else setup = { refused: [], ...buildSetup({ groups: body.groups || [], service: body.service, waves: !!body.waves }, consoles) };
        return send(res, 200, makePlan(setup, consoles));
      }

      /* ---------- phase 4: the assistant's tools ---------- */

      if (route === 'GET /api/tools') return send(res, 200, { tools: toolSpecs() });

      m = url.pathname.match(/^\/api\/tools\/([a-z_]+)$/);
      if (req.method === 'POST' && m) {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        if (!toolLimiter()) return send(res, 429, { error: 'Too many requests; wait a minute.' });
        const r = await runToolLive(m[1], body.input || {}, toolCtx());
        return send(res, r.ok ? 200 : 400, r.ok ? r.result : { error: r.error });
      }

      // Who answers on the Ask tab.
      if (route === 'GET /api/ask') {
        const list = providersFrom(ctx.config.ai);
        return send(res, 200, { ai: list.map(p => p.name) });
      }

      // The Ask box: the hosted AI (main, then backup) with the tools, and the simple reader when
      // neither can answer. Whatever either makes goes through propose_changes and makePlan.
      if (route === 'POST /api/ask') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        if (!toolLimiter()) return send(res, 429, { error: 'Too many requests; wait a minute.' });
        const text = String(body.text || '').trim();
        if (!text) return send(res, 400, { error: 'Type what you want.' });
        if (text.length > 500) return send(res, 400, { error: 'Keep it under 500 characters.' });

        const failed = [];
        const list = body.simple ? [] : providersFrom(ctx.config.ai, aiOpts());
        if (list.length) {
          // A short conversation, so the AI can ask "whose mix?" and get the answer. Only the
          // questions and answers are kept (15 minutes, in memory), not the tool results.
          for (const [k, v] of conversations) if (nowMs() - v.at > 15 * 60000) conversations.delete(k);
          let convId = /^[a-f0-9]{16}$/.test(String(body.conversation || '')) && conversations.has(body.conversation) ? body.conversation : null;
          const conv = convId ? conversations.get(convId) : { messages: [] };
          for (const provider of list) {
            try {
              const r = await runAgent({ question: text, provider, ctx: toolCtx(), history: conv.messages, limits: ctx.agentLimits });
              const answer = r.answer || 'No answer came back.';
              conv.messages = [...conv.messages, { role: 'user', text }, { role: 'assistant', text: answer, toolCalls: [] }].slice(-8);
              conv.at = nowMs();
              if (!convId) { convId = crypto.randomBytes(8).toString('hex'); conversations.set(convId, conv); }
              return send(res, 200, {
                kind: 'answer',
                by: provider.name,
                answer,
                // The page shows one plan: the last one the AI made.
                plan: r.plans.at(-1) || null,
                replacedPlans: Math.max(0, r.plans.length - 1),
                looked: r.calls.filter(c => !c.name.startsWith('propose_')).length,
                stopped: r.stopped,
                notice: [failed.length ? `${failed.join(' ')} ${provider.name} answered instead.` : '', switchedNote(provider)].filter(Boolean).join(' ') || null,
                conversation: convId
              });
            } catch (e) {
              if (!isProviderTrouble(e)) throw e;
              failed.push(e.message);
            }
          }
        }

        // The simple reader.
        const p = parse(text, { names: deskNames(ctx.clients.get('foh')) });
        const out = { kind: p.kind, understood: p.understood, notUnderstood: p.notUnderstood, by: 'parser', notice: failed.length ? `The AI couldn't answer (${failed.join(' ')}), so the simple reader did.` : null };
        if (p.kind === 'troubleshoot') return send(res, 200, { ...out, query: p.query });
        if (p.kind === 'mix') {
          // A question, so an answer: what the get_mix tool sees, in plain words.
          const parts = [];
          for (const bus of p.buses) {
            const r = runTool('get_mix', { console: p.console, bus }, toolCtx());
            if (!r.ok) return send(res, 200, { ...out, kind: 'unknown', notUnderstood: [r.error] });
            parts.push(describeMix(r.result, p.buses.length > 1 ? `${p.label} (mix ${bus})` : p.label));
          }
          return send(res, 200, { ...out, kind: 'answer', answer: parts.join('\n\n') });
        }
        if (p.kind === 'scene') {
          const consoles = { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') };
          const ask = why => send(res, 200, { ...out, kind: 'unknown', notUnderstood: [why] });
          const conLabel = id => (id === 'mon' ? 'monitor X32' : 'FOH X32');
          const steps = [];
          const understood = [];
          for (const sc of p.scenes) {
            const which = sc.console === 'both' ? ['foh', 'mon'] : sc.console ? [sc.console] : null;
            if (sc.action === 'save') {
              for (const cid of which) steps.push({ console: cid, action: 'save', slot: sc.slot, name: sc.name });
              understood.push(...p.understood);
              continue;
            }
            const what = sc.slot !== undefined ? `scene ${sc.slot}` : `"${sc.name}"`;
            if (which) {
              // On both, the same name is looked up on each desk: their numbers can differ.
              for (const cid of which) {
                const found = findScenes(consoles, { console: cid, slot: sc.slot, name: sc.name });
                if (!found.length) return ask(`No scene ${what} on the ${conLabel(cid)}. Start up on Ask lists the scenes.`);
                if (found.length > 1) return ask(`Which ${what} on the ${conLabel(cid)}? ${found.slice(0, 6).map(f => `scene ${f.slot} "${f.name}"`).join('; ')}. Say the number or the whole name.`);
                steps.push({ console: cid, action: 'recall', slot: found[0].slot });
                understood.push(`Recall ${conLabel(cid)} scene ${found[0].slot} "${found[0].name}"`);
              }
            } else {
              const found = findScenes(consoles, { slot: sc.slot, name: sc.name });
              if (!found.length) return ask(`No scene ${what}. Start up on Ask lists the scenes.`);
              if (found.length > 1) return ask(`Which ${what}? ${found.slice(0, 6).map(f => `${conLabel(f.console)} scene ${f.slot} "${f.name}"`).join('; ')}. Say the console (or "on both") and the number or whole name.`);
              steps.push({ console: found[0].console, action: 'recall', slot: found[0].slot });
              understood.push(`Recall ${conLabel(found[0].console)} scene ${found[0].slot} "${found[0].name}"`);
            }
          }
          out.understood = [...new Set(understood)];
          let plan = null;
          const tc = toolCtx();
          const r = runTool('propose_scene', JSON.parse(JSON.stringify({ title: text.slice(0, 80), scenes: steps.slice(0, 4), reason: text.slice(0, 160) })), { ...tc, propose: setup => (plan = tc.propose(setup)) });
          if (!r.ok) return ask(r.error);
          return send(res, 200, { ...out, kind: 'changes', plan, refused: plan ? [] : r.result.refused });
        }
        if (p.kind !== 'changes' && p.kind !== 'link' && p.kind !== 'button') return send(res, 200, out);
        let plan = null;
        const tc = toolCtx();
        const [tool, input] = p.kind === 'link'
          ? ['propose_link', { console: p.console, channels: p.channels, action: p.on ? 'link' : 'unlink' }]
          : p.kind === 'button' ? ['propose_button', { button: p.button }]
            : ['propose_changes', p.input];
        out.kind = 'changes';
        const r = await runToolLive(tool, input, { ...tc, propose: setup => (plan = tc.propose(setup)) });
        if (!r.ok) return send(res, 200, { ...out, kind: 'unknown', notUnderstood: [...out.notUnderstood, r.error] });
        return send(res, 200, { ...out, plan, refused: plan ? [] : r.result.refused || [], alreadySo: r.result.already_so });
      }

      m = url.pathname.match(/^\/api\/plans\/([a-f0-9]+)\/apply$/);
      if (req.method === 'POST' && m) {
        const plan = plans.get(m[1]);
        if (!plan) return send(res, 404, { error: 'That plan has expired. Build it again.' });
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        const consoles = { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') };
        // Check again against the consoles as they are now, and drop changes already made.
        const lock = lockState().on;
        await refreshListed(plan.changes, consoles);
        const fresh = plan.changes.filter(c => c.action || consoles[c.console]?.get(c.path) !== c.value);
        const checked = checkPlan(fresh, (cid, p) => consoles[cid]?.get(p), { serviceLock: lock, ...safetyOpts(consoles) });
        const gate = serviceGate(checked, lock);
        if (gate.confirm && body.confirmLive !== true) return send(res, 403, { error: lock ? 'The service is on: tick the box to confirm you checked with whoever is at the desk.' : 'Tick the box to confirm you have checked these changes.' });
        if (checked.refused.length) return send(res, 409, { error: 'Something changed on the console since the plan was built. Build it again.', refused: checked.refused });
        plans.delete(plan.id); // before anything slow, so a second Apply can't press twice
        if (checked.allowed.some(c => c.action === 'deckPress' && c.button === 'waves')) {
          const why = await wavesNotReady();
          if (why) { plans.set(plan.id, plan); return send(res, 409, { error: why }); } // kept, to apply once the Mac is ready
        }
        const result = await ctx.applier.apply(checked.allowed, { title: plan.title, by: 'team PIN', press: pressLogged });
        // The same kind of request, applied for the third time: offer it as a button.
        const src = sources.get(plan.id);
        const times = src && result.landed ? flows.applied(src) : 0;
        return send(res, 200, times ? { ...result, suggest: { times, ...flowDraft(plan.id, src) } } : result);
      }

      /* ---------- flows: saved requests, as buttons ---------- */
      if (route === 'GET /api/flows') {
        const foh = ctx.clients.get('foh');
        const nameOf = ch => foh?.get?.(`/ch/${String(ch).padStart(2, '0')}/config/name`)?.trim();
        return send(res, 200, { panels: PANELS, flows: flows.list().map(f => ({ id: f.id, name: f.name, panel: f.panel, steps: stepWords(f), ask: f.ask.map(q => ({ kind: q.kind, label: q.label, was: q.was, choices: choicesFor(q.kind, nameOf) })) })) });
      }
      if (route === 'POST /api/flows') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        const source = sources.get(String(body.plan));
        if (!source) return send(res, 404, { error: 'That request is too old to save. Ask for it again, then save it.' });
        const name = String(body.name ?? '').trim();
        if (!NAME_RE.test(name)) return send(res, 400, { error: 'Give the button a name of 1 to 40 characters.' });
        if (flows.taken(name)) return send(res, 409, { error: `There is already a button called "${name}".` });
        if (!Object.hasOwn(PANELS, String(body.panel))) return send(res, 400, { error: 'Pick where the button goes.' });
        const f = flows.add({ name, panel: body.panel, source, ask: Array.isArray(body.ask) ? body.ask : [] });
        return send(res, 200, { id: f.id, name: f.name, panel: f.panel });
      }
      m = url.pathname.match(/^\/api\/flows\/([a-f0-9]{12})\/(run|rename|retire)$/);
      if (req.method === 'POST' && m) {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        const flow = flows.get(m[1]);
        if (!flow) return send(res, 404, { error: "That button isn't there any more." });
        if (m[2] === 'retire') { flows.change(flow.id, { retired: new Date().toISOString() }); return send(res, 200, { ok: true }); }
        if (m[2] === 'rename') {
          const name = String(body.name ?? '').trim();
          if (!NAME_RE.test(name)) return send(res, 400, { error: 'Give the button a name of 1 to 40 characters.' });
          if (flows.taken(name, flow.id)) return send(res, 409, { error: `There is already a button called "${name}".` });
          flows.change(flow.id, { name });
          return send(res, 200, { ok: true });
        }
        const a = withAnswers(flow, body.answers);
        if (a.error) return send(res, 400, { error: `Pick an answer first: ${a.error}` });
        let plan = null;
        const tc = toolCtx();
        const r = await runToolLive(flow.tool, a.input, { ...tc, propose: setup => (plan = tc.propose({ ...setup, title: a.title, flow: true })) });
        if (!r.ok) return send(res, 409, { error: r.error });
        return send(res, 200, { title: a.title, plan, refused: plan ? [] : r.result.refused || [], alreadySo: r.result.already_so || [] });
      }

      if (route === 'GET /api/applied') return send(res, 200, { applied: ctx.applier.recent() });

      m = url.pathname.match(/^\/api\/applied\/([\w-]+)\/undo$/);
      if (req.method === 'POST' && m) {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        if (lockState().on && body.confirmLive !== true) return send(res, 403, { error: 'The service is on: confirm you checked with whoever is at the desk before undoing.' });
        const needs = ctx.applier.undoNeeds(m[1]);
        if (needs && body.confirmLink !== true) return send(res, 409, { error: needs, confirmLink: true });
        return send(res, 200, await ctx.applier.undo(m[1], 'team PIN'));
      }

      /* ---------- the hosted AI (4.3) ---------- */
      if (route === 'POST /api/ai/test') {
        const body = await readJson(req);
        if (!authorized(req, body)) return denied(res);
        if (!toolLimiter()) return send(res, 429, { error: 'Too many requests; wait a minute.' });
        const id = body.provider || ctx.config.ai.provider;
        if (!PROVIDERS[id]) return send(res, 400, { error: 'Pick a provider to test' });
        const provider = providerFor(ctx.config.ai, id, aiOpts());
        if (!provider) return send(res, 409, { error: `Save the ${PROVIDERS[id].label} API key first.` });
        const started = Date.now();
        try {
          const r = await provider.chat({ system: 'Reply with the single word OK.', messages: [{ role: 'user', text: 'Are you there?' }], tools: [], signal: AbortSignal.timeout(20000) });
          return send(res, 200, { ok: true, provider: provider.name, model: provider.model, reply: String(r.text || '').slice(0, 80), ms: Date.now() - started, ...(provider.switched ? { switched: switchedNote(provider) } : {}) });
        } catch (e) {
          return send(res, 502, { error: e.message });
        }
      }

      /* ---------- unlocking with the team PIN ---------- */
      if (route === 'GET /api/session') {
        const sn = sessionOf(req);
        return send(res, 200, { unlocked: !!sn, until: sn ? sn.until : null, hasPin: !!ctx.config.pins.team, hours: SESSION_MS / 3600000 });
      }
      if (route === 'POST /api/unlock') {
        const body = await readJson(req);
        if (!ctx.config.pins.team) return send(res, 409, { error: 'Set a team PIN in Settings first.' });
        if (tooManyWrong()) return send(res, 429, { error: 'Too many wrong PINs; wait a minute.' });
        if (!checkPin(String(body.pin ?? ''), ctx.config.pins.team)) { wrong.push(nowMs()); return send(res, 403, { error: 'Wrong team PIN' }); }
        const token = crypto.randomBytes(24).toString('hex');
        const until = nowMs() + SESSION_MS;
        sessions.set(token, until);
        for (const [t, e] of sessions) if (e <= nowMs()) sessions.delete(t);
        return send(res, 200, { unlocked: true, until }, undefined, { 'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}` });
      }
      if (route === 'POST /api/signout') {
        const t = tokenOf(req);
        if (t) sessions.delete(t);
        return send(res, 200, { unlocked: false }, undefined, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
      }

      if (route === 'GET /api/lock') return send(res, 200, lockState());
      if (route === 'POST /api/lock') {
        const body = await readJson(req);
        // Turning the lock on or off for the rest of the day needs the team PIN.
        if (!authorized(req, body)) return denied(res);
        lockManual = { on: !!body.on, until: endOfToday() };
        return send(res, 200, lockState());
      }

      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const file = path.normalize(path.join(WEB, rel));
        if (!file.startsWith(WEB)) return send(res, 404, 'Not found', 'text/plain');
        try {
          const body = fs.readFileSync(file);
          return send(res, 200, body, TYPES[path.extname(file)] || 'application/octet-stream');
        } catch {
          return send(res, 404, 'Not found', 'text/plain');
        }
      }

      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  });

  server.on('close', () => clearInterval(statusTimer));
  return server;
}
