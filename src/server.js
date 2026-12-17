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
import { diagnose, PROBLEMS } from './troubleshoot.js';
import { CHANNELS, IN_EARS, WEDGES } from './knowledge/setup.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const two = n => String(n).padStart(2, '0');
const three = n => String(n).padStart(3, '0');

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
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
      gainDb: client.get(`/headamp/${three(c - 1)}/gain`) === undefined ? null : gainToDb(client.get(`/headamp/${three(c - 1)}/gain`)),
      phantom: client.get(`/headamp/${three(c - 1)}/phantom`)
    });
  }
  return rows;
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
export function createServer(ctx) {
  const streams = new Set();

  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(msg);
  };
  ctx.events.on('logged', line => broadcast('logged', line));
  const statusTimer = setInterval(() => {
    if (streams.size) broadcast('status', status());
  }, 2000);

  function status() {
    return {
      needsSetup: needsSetup(ctx.config),
      readOnly: true,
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

      let m = url.pathname.match(/^\/api\/consoles\/(foh|mon)\/channels$/);
      if (req.method === 'GET' && m) {
        const c = ctx.clients.get(m[1]);
        return send(res, 200, { console: consoleStatus(c), channels: channelRows(c) });
      }

      if (route === 'GET /api/history') {
        const limit = Math.min(1000, Number(url.searchParams.get('limit')) || 200);
        return send(res, 200, { changes: ctx.history.recent(limit) });
      }

      if (route === 'GET /api/snapshots') return send(res, 200, { snapshots: ctx.history.snapshots().reverse() });

      if (route === 'POST /api/snapshots') {
        const body = await readJson(req);
        if (ctx.config.pins.team && !checkPin(body.pin, ctx.config.pins.team)) return send(res, 403, { error: 'Wrong PIN' });
        const snap = ctx.takeSnapshot(body.afterService ? 'after-service' : 'manual');
        return send(res, 200, { name: snap.name });
      }

      if (route === 'GET /api/summary') return send(res, 200, ctx.history.weeklySummary());

      if (route === 'GET /api/troubleshoot') {
        return send(res, 200, {
          problems: PROBLEMS,
          channels: Object.entries(CHANNELS).map(([n, c]) => ({ n: Number(n), name: c.name })),
          people: Object.entries(IN_EARS).map(([id, p]) => ({ id, label: p.label })),
          wedges: Object.entries(WEDGES).map(([id, w]) => ({ id, label: w.label }))
        });
      }

      if (route === 'POST /api/troubleshoot') {
        const body = await readJson(req);
        // Meters are only requested while someone is troubleshooting.
        for (const c of ctx.clients.values()) c.watchMeters(30000);
        return send(res, 200, diagnose(body, { foh: ctx.clients.get('foh'), mon: ctx.clients.get('mon') }));
      }

      if (route === 'GET /api/discover') return send(res, 200, { found: await discover() });

      if (route === 'GET /api/setup') {
        return send(res, 200, {
          needsSetup: needsSetup(ctx.config),
          hasTeamPin: !!ctx.config.pins.team,
          hasOverridePin: !!ctx.config.pins.override,
          consoles: ctx.config.consoles
        });
      }

      if (route === 'POST /api/setup') {
        const body = await readJson(req);
        // Once a team PIN exists, changing settings needs it.
        if (ctx.config.pins.team && !checkPin(body.currentPin, ctx.config.pins.team)) return send(res, 403, { error: 'Wrong PIN' });
        for (const id of ['foh', 'mon']) {
          const host = body.consoles?.[id]?.host;
          if (host !== undefined) {
            if (host && !parseHost(host)) return send(res, 400, { error: `Address for ${id} isn't valid` });
            ctx.config.consoles[id].host = String(host).trim();
          }
        }
        for (const which of ['team', 'override']) {
          const pin = body.pins?.[which];
          if (pin) {
            if (!/^\d{4,8}$/.test(String(pin))) return send(res, 400, { error: 'PINs are 4 to 8 digits' });
            ctx.config.pins[which] = hashPin(pin);
          }
        }
        saveConfig(ctx.dataDir, ctx.config);
        ctx.restartClients();
        return send(res, 200, { ok: true, needsSetup: needsSetup(ctx.config) });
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
