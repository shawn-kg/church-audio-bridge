// One read-only connection to one X32 over OSC/UDP.
//
// Phase 1 is read-only by construction: this client can only send
//   - "/xinfo"   (who are you?)
//   - "/xremote" (tell me about changes for the next 10 seconds)
//   - a bare address with no arguments (what is this setting's value?)
// There is no method that sends a value to the console.
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { encode, decode } from '../osc.js';
import { mirroredParams } from './params.js';

const X32_PORT = 10023;

/** Parse "192.168.1.20" or "192.168.1.20:10024". */
export function parseHost(host) {
  const m = String(host || '').trim().match(/^([^:\s]+)(?::(\d+))?$/);
  if (!m) return null;
  return { address: m[1], port: m[2] ? Number(m[2]) : X32_PORT };
}

export class X32Client extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string} opts.id         "foh" or "mon"
   * @param {string} opts.label      "FOH X32"
   * @param {string} opts.host       console address, optionally with :port
   * @param {boolean} [opts.headamps] mirror preamp gain and 48V
   * @param {object} [opts.timing]   overrides for tests
   */
  constructor({ id, label, host, headamps = false, timing = {} }) {
    super();
    this.id = id;
    this.label = label;
    this.host = host;
    this.target = parseHost(host);
    this.params = new Map(mirroredParams({ headamps }).map(p => [p.path, p]));
    this.values = new Map(); // path -> value
    this.status = 'stopped'; // stopped | connecting | syncing | online | offline
    this.info = null; // { ip, name, model, version }
    this.lastHeard = 0;
    this.synced = false;
    this.everSynced = false;
    this.timing = {
      ping: 3000, // /xinfo heartbeat
      xremote: 8000, // renew change reports (they last 10 s)
      offlineAfter: 9000, // no reply for this long = offline
      pace: 2, // ms between sync queries
      passes: 3, // sync passes to fill in dropped replies
      ...timing
    };
    this._timers = [];
    this._syncing = false;
  }

  start() {
    if (!this.target) {
      this.status = 'offline';
      this.emit('status', this.status);
      return;
    }
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', msg => this._onMessage(msg));
    this.socket.on('error', err => this.emit('error', err));
    this.socket.bind(0, () => {
      this._setStatus('connecting');
      this._send('/xinfo');
      this._timers.push(setInterval(() => this._send('/xinfo'), this.timing.ping));
      this._timers.push(setInterval(() => this._send('/xremote'), this.timing.xremote));
      this._timers.push(setInterval(() => this._checkAlive(), 1000));
    });
  }

  stop() {
    this._timers.forEach(clearInterval);
    this._timers = [];
    if (this.socket) {
      try { this.socket.close(); } catch { /* already closed */ }
      this.socket = null;
    }
    this._setStatus('stopped');
  }

  /** The mirrored value of one setting, or undefined. */
  get(path) {
    return this.values.get(path);
  }

  /** All mirrored values as a plain object (for snapshots). */
  snapshot() {
    return Object.fromEntries(this.values);
  }

  _send(address) {
    if (!this.socket) return;
    const buf = encode(address);
    this.socket.send(buf, this.target.port, this.target.address, () => {});
  }

  _setStatus(s) {
    if (this.status !== s) {
      this.status = s;
      this.emit('status', s);
    }
  }

  _checkAlive() {
    if (!this.lastHeard) return;
    if (Date.now() - this.lastHeard > this.timing.offlineAfter && this.status !== 'offline') {
      this.synced = false;
      this._setStatus('offline');
    }
  }

  _onMessage(buf) {
    let msg;
    try { msg = decode(buf); } catch { return; }
    if (!msg) return;
    const wasOffline = this.status === 'offline' || this.status === 'connecting';
    this.lastHeard = Date.now();

    if (msg.address === '/xinfo' || msg.address === '/info') {
      const s = msg.args.map(a => a.value);
      // /xinfo replies: ip, name, model, version
      const info = msg.address === '/xinfo'
        ? { ip: s[0], name: s[1], model: s[2], version: s[3] }
        : { version: s[0], name: s[1], model: s[2], ip: null };
      const changed = JSON.stringify(info) !== JSON.stringify(this.info);
      this.info = info;
      if (changed) this.emit('info', info);
      if (wasOffline) this._sync();
      return;
    }

    const param = this.params.get(msg.address);
    if (!param || msg.args.length === 0) return;
    const value = msg.args[0].value;
    const had = this.values.has(msg.address);
    const old = this.values.get(msg.address);
    this.values.set(msg.address, value);
    // Changes are only reported once the first full read is done, so the initial load
    // doesn't flood the history, and only when the value really moved.
    if (had && old !== value) {
      if (this.synced) {
        this.emit('change', { console: this.id, path: msg.address, kind: param.kind, from: old, to: value, at: Date.now() });
      } else if (this.everSynced) {
        // Re-reading after the console was unreachable: report what changed meanwhile.
        this.emit('change', { console: this.id, path: msg.address, kind: param.kind, from: old, to: value, at: Date.now(), source: 'changed while the console was not answering' });
      }
    }
  }

  async _sync() {
    if (this._syncing) return;
    this._syncing = true;
    this.synced = false;
    this._setStatus('syncing');
    this._send('/xremote');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    for (let pass = 0; pass < this.timing.passes; pass++) {
      const missing = [...this.params.keys()].filter(p => !this.values.has(p) || pass === 0);
      if (pass > 0 && missing.length === 0) break;
      for (const path of missing) {
        if (!this.socket) { this._syncing = false; return; }
        this._send(path);
        await wait(this.timing.pace);
      }
      await wait(300);
    }
    this._syncing = false;
    this.synced = true;
    this.everSynced = true;
    this._setStatus('online');
    this.emit('synced', { missing: [...this.params.keys()].filter(p => !this.values.has(p)).length });
  }
}
