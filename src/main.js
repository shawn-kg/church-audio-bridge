// Church audio bridge: a live copy of both X32s with change history, snapshots, weekly
// summaries, guided troubleshooting and setups by buttons. Run with `npm start`.
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { X32Client } from './x32/client.js';
import { History } from './history.js';
import { createServiceSchedule } from './schedule.js';
import { createServer } from './server.js';
import { Applier } from './safety/apply.js';
import { sendEmail, summaryEmail } from './email.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.BRIDGE_DATA || path.join(ROOT, 'data');
const config = loadConfig(dataDir);
const history = new History({ dir: dataDir });
const events = new EventEmitter();
const clients = new Map();
const log = (...a) => console.log(new Date().toISOString(), ...a);

function lookupFor(id) {
  return p => clients.get(id)?.get(p);
}

function startClients() {
  for (const [id, c] of Object.entries(config.consoles)) {
    // The FOH console owns the stage preamps, so only it reports gain and 48V.
    const client = new X32Client({ id, label: c.label, host: c.host, headamps: id === 'foh' });
    client.on('status', s => log(`${c.label}: ${s}`));
    client.on('info', info => log(`${c.label}: ${info.name} (${info.model}, firmware ${info.version})`));
    client.on('change', ch => {
      history.record(ch, lookupFor(id));
      events.emit('change', ch);
    });
    client.on('synced', ({ missing }) => {
      log(`${c.label}: live copy ready${missing ? `, ${missing} settings did not answer` : ''}`);
    });
    client.on('filled', ({ missing }) => {
      log(`${c.label}: EQ and dynamics read${missing ? `, ${missing} settings did not answer` : ''}`);
      maybeStartupSnapshot();
    });
    client.on('error', err => log(`${c.label}: ${err.message}`));
    clients.set(id, client);
    client.start();
  }
}

function restartClients() {
  for (const c of clients.values()) c.stop();
  clients.clear();
  startupDone = false;
  startClients();
  armStartupFallback();
}

// Show every logged change on the page as it happens.
history.on('logged', line => events.emit('logged', line));

function takeSnapshot(reason) {
  const snap = history.snapshot(reason, [...clients.values()]);
  log(`Snapshot saved: ${snap.name}`);
  if (reason === 'after-service') {
    const summary = history.weeklySummary();
    if (summary.file) {
      log(`Weekly summary written: ${summary.file} (${summary.changes} changes)`);
      const e = config.email;
      if (e.user && e.pass && e.to.length) {
        sendEmail({ user: e.user, pass: e.pass, to: e.to, ...summaryEmail(summary) })
          .then(() => log(`Weekly summary emailed to ${e.to.length} recipient(s)`))
          .catch(err => log(`Weekly summary email failed: ${err.message}`));
      }
    }
  }
  return snap;
}

// Start-up snapshot: once both consoles are ready, or after 60 s with whichever answered.
let startupDone = false;
let firstStart = true;
let fallbackTimer = null;
function maybeStartupSnapshot(force = false) {
  if (startupDone) return;
  const all = [...clients.values()];
  if (!force && !all.every(c => c.synced && c.filled)) return;
  if (!all.some(c => c.synced)) return;
  startupDone = true;
  clearTimeout(fallbackTimer);
  const snap = takeSnapshot(firstStart ? 'startup' : 'reconnect');
  // Only compare with the last snapshot when the program itself has just started: after a
  // settings change the clients restart, but every change in between was already logged live.
  if (firstStart) {
    const offline = history.recordOfflineChanges(snap);
    if (offline.length) log(`${offline.length} settings changed while the bridge was off; added to the history`);
  }
  firstStart = false;
}
function armStartupFallback() {
  clearTimeout(fallbackTimer);
  fallbackTimer = setTimeout(() => maybeStartupSnapshot(true), 60000);
}

const schedule = createServiceSchedule({
  snapshots: () => history.snapshots(),
  take: () => takeSnapshot('after-service')
});
setInterval(() => schedule.tick(), 60000);

startClients();
armStartupFallback();

const applier = new Applier({ clients, dir: dataDir });
const server = createServer({ config, dataDir, clients, history, applier, takeSnapshot, restartClients, events, startedAt: new Date().toISOString() });
server.listen(config.port, '0.0.0.0', () => {
  log(`Bridge running: open http://localhost:${config.port} on this computer, or this computer's address on the church network.`);
});

function shutdown() {
  log('Shutting down');
  history.flush();
  for (const c of clients.values()) c.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
