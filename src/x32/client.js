// One read-only connection to one X32 over OSC/UDP.
//
// To read, this client sends
//   - "/xinfo"   (who are you?)
//   - "/xremote" (tell me about changes for the next 10 seconds)
//   - a bare address with no arguments (what is this setting's value?)
//   - "/meters" with the name of a meter bank (send me levels for the next 10 seconds)
// It can also write a setting (write()), but only src/safety/apply.js calls that, and only
// for changes the rules in src/safety/rules.js allowed and a person approved with a PIN.
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { encode, decode } from '../osc.js';
import { mirroredParams, channelSettings } from './params.js';
import { CATALOGUE } from './catalogue.js';
import { BANKS, LAYOUT, CHANNEL_COUNT, decodeMeterBlob, levelToDb } from './meters.js';

const X32_PORT = 10023;
const isProcessing = p => p.kind.startsWith('p:');

/** Parse "192.168.1.20" or "192.168.1.20:10024". */
export function parseHost(host) {
  const m = String(host || '').trim().match(/^([^:\s]+)(?::(\d+))?$/);
  if (!m) return null;
  return { address: m[1], port: m[2] ? Number(m[2]) : X32_PORT };
}

/** Channel settings that aren't mirrored but can be put back when a link is undone. */
const LINK_WRITES = new Set(Array.from({ length: 32 }, (_, i) => channelSettings(i + 1)).flat().filter(s => !s.watch).map(s => s.path));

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
    this.extra = new Map(); // settings read only when asked for (catalogue.js), kept up to date by the desk's change reports
    this.status = 'stopped'; // stopped | connecting | syncing | online | offline
    this.info = null; // { ip, name, model, version }
    this.lastHeard = 0;
    this.synced = false;
    this.everSynced = false;
    this._stale = new Set(); // read before the last dropout, and not again since
    this.filled = false; // EQ, gate and compressor settings read too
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
    this.meters = {}; // bank -> { levels, at }
    this._own = new Map(); // path -> { value, until }: changes the bridge itself just made
    this._waiters = new Map(); // path -> [resolve]
    this._meterUntil = 0;
    this._meterTimer = null;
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
    clearInterval(this._meterTimer);
    this._meterTimer = null;
    clearTimeout(this._haTimer);
    if (this.socket) {
      try { this.socket.close(); } catch { /* already closed */ }
      this.socket = null;
    }
    this._setStatus('stopped');
  }

  /** The mirrored value of one setting, or undefined. */
  get(path) {
    // EQ, gate and compressor settings are read again after the desk is back online: until then the old value isn't known to hold.
    if (this._stale.has(path) && isProcessing(this.params.get(path))) return undefined;
    return this.values.has(path) ? this.values.get(path) : this.extra.get(path);
  }

  /**
   * Ask for meter levels for the next `forMs` milliseconds (renewed while asked again).
   * Meters are only requested while someone is troubleshooting.
   */
  watchMeters(forMs = 30000) {
    this._meterUntil = Math.max(this._meterUntil, Date.now() + forMs);
    if (this._meterTimer || !this.socket) return;
    const renew = () => {
      if (Date.now() > this._meterUntil || !this.socket) {
        clearInterval(this._meterTimer);
        this._meterTimer = null;
        return;
      }
      for (const bank of BANKS) this._sendWithArgs('/meters', [{ type: 's', value: bank }]);
    };
    renew();
    this._meterTimer = setInterval(renew, this.timing.meters ?? 8000);
  }

  _meter(bank, index) {
    const m = this.meters[bank];
    if (!m || Date.now() - m.at > 2000) return null;
    const v = m.levels[index];
    return v === undefined ? null : levelToDb(v);
  }

  /** An input channel's latest level in dBFS, or null if meters aren't fresh. */
  channelLevelDb(ch) {
    if (ch < 1 || ch > CHANNEL_COUNT) return null;
    return this._meter('/meters/1', LAYOUT['/meters/1'].channel + ch - 1);
  }

  /** A bus master's level (1–16) in dBFS, or null. */
  busLevelDb(b) {
    return b >= 1 && b <= 16 ? this._meter('/meters/2', LAYOUT['/meters/2'].bus + b - 1) : null;
  }

  /** A matrix's level (1–6) in dBFS, or null. */
  matrixLevelDb(m) {
    return m >= 1 && m <= 6 ? this._meter('/meters/2', LAYOUT['/meters/2'].matrix + m - 1) : null;
  }

  /** The louder side of main L/R in dBFS, or null. */
  mainLevelDb() {
    const l = this._meter('/meters/2', LAYOUT['/meters/2'].mainL);
    const r = this._meter('/meters/2', LAYOUT['/meters/2'].mainR);
    return l === null || r === null ? null : Math.max(l, r);
  }

  /**
   * Send a new value for one setting. Only the applier calls this, after the rules.
   * The change is tagged as the bridge's own when the console reports it back.
   */
  write(path, type, value) {
    if (!this.socket || !(this.params.has(path) || LINK_WRITES.has(path) || CATALOGUE.has(path))) throw new Error(`Can't write ${path}`);
    this._own.set(path, { value, until: Date.now() + 5000 });
    this._sendWithArgs(path, [{ type, value }]);
  }

  /**
   * Send a scene command (/save, /load or /copy) and wait for the console's
   * "/<cmd> ,si scene 1|0" answer. Resolves true, false, or undefined on timeout.
   * While a recall runs, the changes the console reports are tagged with `tag`.
   */
  command(address, args, { tag, timeoutMs = 3000 } = {}) {
    if (!this.socket || !['/save', '/load', '/copy'].includes(address)) return Promise.reject(new Error(`Can't send ${address}`));
    if (tag) this._tag = { source: tag, until: Date.now() + 8000 };
    return new Promise(resolve => {
      const key = `cmd:${address}`;
      const list = this._waiters.get(key) || [];
      const done = v => { clearTimeout(timer); resolve(v); };
      const timer = setTimeout(() => {
        this._waiters.set(key, (this._waiters.get(key) || []).filter(f => f !== done));
        resolve(undefined);
      }, timeoutMs);
      list.push(done);
      this._waiters.set(key, list);
      this._sendWithArgs(address, args);
    });
  }

  /**
   * Read every mirrored setting again (after a scene recall, which changes far more than
   * the console reports one by one). Changes found are tagged with `tag`.
   */
  async resync(tag) {
    if (!this.socket) return;
    this._tag = { source: tag, until: Date.now() + 60000 };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    for (const path of this.params.keys()) {
      this._send(path);
      await wait(this.timing.pace);
    }
    await wait(400);
    this._tag = null;
  }

  /** Ask the console for one setting and wait for its answer (undefined on timeout). */
  readBack(path, timeoutMs = 1500) {
    return new Promise(resolve => {
      const list = this._waiters.get(path) || [];
      const done = v => { clearTimeout(timer); resolve(v); };
      const timer = setTimeout(() => {
        const l = this._waiters.get(path) || [];
        this._waiters.set(path, l.filter(f => f !== done));
        resolve(undefined);
      }, timeoutMs);
      list.push(done);
      this._waiters.set(path, list);
      this._send(path);
    });
  }

  /** Read catalogue settings that aren't mirrored, straight from the desk. Ones that don't answer are forgotten, so nothing is planned on an old value. */
  async readExtra(paths) {
    const want = [...new Set(paths)].filter(p => CATALOGUE.has(p) && !this.params.has(p));
    for (let i = 0; i < want.length; i += 16) {
      await Promise.all(want.slice(i, i + 16).map(async p => {
        const v = await this.readBack(p, this.timing.extra ?? 800) ?? await this.readBack(p, this.timing.extra ?? 800);
        if (v === undefined) this.extra.delete(p); else this.extra.set(p, v);
      }));
    }
  }

  /** Tag the changes the console reports in the next few seconds (a link copies settings by itself). */
  tagChanges(source, forMs) {
    this._tag = { source, until: Date.now() + forMs };
  }

  /** Take a tag back when what it was for didn't happen. */
  untag(source) {
    if (this._tag?.source === source) this._tag = null;
  }

  _requeryPreamps() {
    clearTimeout(this._haTimer);
    this._haTimer = setTimeout(() => {
      for (const p of this.params.keys()) if (p.startsWith('/-ha/')) this._send(p);
    }, 300);
  }

  /** All mirrored values as a plain object (for snapshots). */
  snapshot() {
    return Object.fromEntries([...this.values].filter(([p]) => !(this._stale.has(p) && isProcessing(this.params.get(p)))));
  }

  _send(address) {
    if (!this.socket) return;
    const buf = encode(address);
    this.socket.send(buf, this.target.port, this.target.address, () => {});
  }

  _sendWithArgs(address, args) {
    if (!this.socket) return;
    this.socket.send(encode(address, args), this.target.port, this.target.address, () => {});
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

    if (BANKS.includes(msg.address)) {
      if (msg.args[0]?.type === 'b') this.meters[msg.address] = { levels: decodeMeterBlob(msg.args[0].value), at: Date.now() };
      return;
    }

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

    if (['/save', '/load', '/copy'].includes(msg.address) && msg.args[0]?.value === 'scene') {
      const key = `cmd:${msg.address}`;
      const waiting = this._waiters.get(key);
      if (waiting && waiting.length) {
        this._waiters.delete(key);
        waiting.forEach(f => f(msg.args[1]?.value === 1));
      }
      return;
    }

    if (msg.args.length === 0) return;
    const value = msg.args[0].value;
    const listed = this.extra.has(msg.address);
    const param = this.params.get(msg.address) ?? (listed ? CATALOGUE.get(msg.address) : undefined);
    if (!param) {
      // Not mirrored: only an answer to a readBack() is of interest.
      const asked = this._waiters.get(msg.address);
      if (asked) { this._waiters.delete(msg.address); asked.forEach(f => f(value)); }
      return;
    }
    const held = listed ? this.extra : this.values;
    const had = held.has(msg.address);
    const old = held.get(msg.address);
    held.set(msg.address, value);
    this._stale.delete(msg.address);
    // Changes are only reported once the first full read is done, so the initial load
    // doesn't flood the history, and only when the value really moved.
    const waiting = this._waiters.get(msg.address);
    if (waiting && waiting.length) {
      this._waiters.delete(msg.address);
      waiting.forEach(f => f(value));
    }
    // The preamp feeding each channel is read only and follows the patch: when the patch or a
    // channel's source changes, ask again. It isn't a change anyone made, so it isn't reported.
    if (had && old !== value && (param.kind === 'routeIn' || param.kind === 'routeSwitch' || param.kind === 'source')) this._requeryPreamps();
    if (param.kind === 'haIndex') return;
    if (had && old !== value) {
      if (this.synced) {
        const own = this._own.get(msg.address);
        const mine = own && own.until > Date.now() && (typeof value === 'number' ? Math.abs(value - own.value) < 0.002 : value === own.value);
        if (mine) this._own.delete(msg.address);
        const tag = !mine && this._tag && this._tag.until > Date.now() ? this._tag.source : null;
        const late = !mine && !tag && this._fillingAgain && isProcessing(param);
        this.emit('change', { console: this.id, path: msg.address, kind: param.kind, from: old, to: value, at: Date.now(), ...(mine ? { source: 'bridge (approved change)' } : tag ? { source: tag } : late ? { source: 'changed while the console was not answering' } : {}) });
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
    this.filled = false;
    this.extra.clear();
    this._stale = new Set(this.values.keys());
    this._setStatus('syncing');
    this._send('/xremote');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const read = async paths => {
      for (let pass = 0; pass < this.timing.passes; pass++) {
        const missing = paths.filter(p => !this.values.has(p) || this._stale.has(p) || pass === 0);
        if (pass > 0 && missing.length === 0) break;
        for (const path of missing) {
          if (!this.socket) return false;
          this._send(path);
          await wait(this.timing.pace);
        }
        await wait(300);
      }
      return true;
    };
    // EQ, gate and compressor settings are a quarter of everything mirrored, and nothing urgent needs
    // them: the desk comes online without them, and they fill in behind. Until one is read, a plan
    // that changes it is refused.
    const later = [...this.params.values()].filter(isProcessing).map(p => p.path);
    const first = [...this.params.values()].filter(p => !isProcessing(p)).map(p => p.path);
    if (!await read(first)) { this._syncing = false; return; }
    const again = this.everSynced;
    this.synced = true;
    this.everSynced = true;
    this._setStatus('online');
    this.emit('synced', { missing: first.filter(p => !this.values.has(p)).length });
    this._fillingAgain = again;
    const done = await read(later);
    this._fillingAgain = false;
    this._syncing = false;
    // (If it dropped out meanwhile, the next /xinfo answer starts a new read.)
    if (!done) return;
    this.filled = true;
    this.emit('filled', { missing: later.filter(p => !this.values.has(p)).length });
  }
}
