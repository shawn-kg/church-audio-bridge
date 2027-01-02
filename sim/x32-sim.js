// A small X32 simulator for development and tests.
// It answers /xinfo, replies to value queries, accepts set messages and reports
// changes to clients that sent /xremote in the last 10 seconds, like the real console.
// It also keeps scenes: /save, /load and /copy work on snapshots of its values.
//
//   node sim/x32-sim.js --port 10023 --name FOH-X32 [--wiggle]
//
// --wiggle moves a random fader every few seconds, as if someone were mixing.
import dgram from 'node:dgram';
import { fileURLToPath } from 'node:url';
import { encode, decode } from '../src/osc.js';
import { mirroredParams, channelSettings } from '../src/x32/params.js';
import { CATALOGUE } from '../src/x32/catalogue.js';
import { encodeMeterBlob } from '../src/x32/meters.js';

export class X32Sim {
  constructor({ port = 10023, name = 'X32-SIM', host = '127.0.0.1' } = {}) {
    this.port = port;
    this.host = host;
    this.name = name;
    this.values = new Map();
    this.types = new Map();
    this.subscribers = new Map(); // "addr:port" -> expiry time
    this.received = []; // every message received, for tests
    // Linear levels; 0.1 = -20 dBFS. Bank 1: 32 channels + gain reductions; bank 2: buses, matrices, main.
    this.meterLevels = new Array(96).fill(0.1);
    this.mixLevels = new Array(49).fill(0.1);
    this.meterSubs = new Map(); // "addr:port" -> expiry
    this.scenes = new Map(); // slot -> Map of values (everything outside /-show)
    for (const p of mirroredParams({ headamps: true })) {
      this.types.set(p.path, p.type);
      this.values.set(p.path, defaultValue(p));
    }
    for (let ch = 1; ch <= 32; ch++) for (const s of channelSettings(ch)) {
      if (this.types.has(s.path)) continue;
      this.types.set(s.path, s.type);
      this.values.set(s.path, s.type === 'f' ? 0.5 : 0);
    }
    for (const e of CATALOGUE.values()) {
      if (this.types.has(e.path)) continue;
      this.types.set(e.path, e.type);
      this.values.set(e.path, e.type === 's' ? '' : e.kind === 'on' || e.kind === 'main' ? (e.type === 'i' ? 1 : 0) : e.type === 'i' || e.def.level ? 0 : 0.5);
    }
    this.copyOnLink = true; // tests turn this off
  }

  start() {
    return new Promise(resolve => {
      this.socket = dgram.createSocket('udp4');
      this.socket.on('message', (msg, rinfo) => this._onMessage(msg, rinfo));
      this.socket.bind(this.port, this.host, () => {
        this.port = this.socket.address().port;
        resolve(this);
      });
    });
  }

  stop() {
    clearInterval(this._wiggle);
    clearInterval(this._meterTimer);
    return new Promise(resolve => this.socket ? this.socket.close(() => resolve()) : resolve());
  }

  /** Change a value as if someone moved it on the desk; reports it to subscribers. */
  set(path, value, from = null) {
    if (!this.types.has(path)) return;
    const before = this.values.get(path);
    this.values.set(path, value);
    this._report(path, from);
    this._followLink(path, value, before);
  }

  /**
   * Linked channels: linking copies the odd channel onto the even one, then either side moves both.
   * What is copied follows the link preferences. This is how we expect a real desk to behave; it
   * hasn't been checked against one.
   */
  _followLink(path, value, before) {
    const put = (p, v) => { if (this.values.get(p) !== v) { this.values.set(p, v); this._report(p); } };
    const follows = group => this.values.get(`/config/linkcfg/${group}`) === 1;
    const link = path.match(/^\/config\/chlink\/(\d+)-/);
    if (link) {
      if (value !== 1 || before === 1 || !this.copyOnLink) return;
      const odd = Number(link[1]);
      const even = channelSettings(odd + 1);
      channelSettings(odd).forEach((s, i) => { if (s.group !== 'other' && follows(s.group)) put(even[i].path, this.values.get(s.path)); });
      if (follows('hadly')) put(this._gainPath(odd + 1), this.values.get(this._gainPath(odd)));
      return;
    }
    const ch = path.match(/^\/ch\/(\d+)\//);
    if (!ch) return;
    const n = Number(ch[1]);
    const odd = n % 2 ? n : n - 1;
    if (this.values.get(`/config/chlink/${odd}-${odd + 1}`) !== 1) return;
    const i = channelSettings(n).findIndex(s => s.path === path);
    if (i < 0) return;
    const s = channelSettings(n)[i];
    if (s.group !== 'other' && follows(s.group)) put(channelSettings(n % 2 ? n + 1 : n - 1)[i].path, value);
  }

  /** The gain of the local preamp with the channel's number (the plain patch). */
  _gainPath(ch) {
    return `/headamp/${String(ch - 1).padStart(3, '0')}/gain`;
  }

  /** Report a value to everyone subscribed, except whoever set it. */
  _report(path, from = null) {
    const now = Date.now();
    for (const [key, expiry] of this.subscribers) {
      if (expiry < now) { this.subscribers.delete(key); continue; }
      if (from && key === `${from.address}:${from.port}`) continue;
      const [address, port] = key.split(':');
      this._reply(path, { address, port: Number(port) });
    }
  }

  startWiggle(everyMs = 4000) {
    const faders = [...this.types.keys()].filter(p => p.endsWith('/fader'));
    this._wiggle = setInterval(() => {
      const p = faders[Math.floor(Math.random() * faders.length)];
      this.set(p, Math.round(Math.random() * 1000) / 1000);
    }, everyMs);
  }

  _onMessage(buf, rinfo) {
    const msg = decode(buf);
    if (!msg) return;
    this.received.push({ address: msg.address, args: msg.args.length });
    if (msg.address === '/xinfo') {
      const out = encode('/xinfo', [
        { type: 's', value: this.host },
        { type: 's', value: this.name },
        { type: 's', value: 'X32' },
        { type: 's', value: '4.06' }
      ]);
      this.socket.send(out, rinfo.port, rinfo.address);
      return;
    }
    if (msg.address === '/meters') {
      if (msg.args[0]?.value === '/meters/1' || msg.args[0]?.value === '/meters/2') {
        this.meterSubs.set(`${rinfo.address}:${rinfo.port}|${msg.args[0].value}`, Date.now() + 10000);
        this._startMeters();
      }
      return;
    }
    if (['/save', '/load', '/copy'].includes(msg.address) && msg.args[0]?.value === 'scene') {
      const a = msg.args.map(x => x.value);
      let ok = false;
      if (msg.address === '/save') ok = this.saveScene(a[1], a[2], a[3] ?? '', rinfo);
      if (msg.address === '/load') ok = this.loadScene(a[1], rinfo);
      if (msg.address === '/copy') ok = this.copyScene(a[1], a[2], rinfo);
      this.socket.send(encode(msg.address, [{ type: 's', value: 'scene' }, { type: 'i', value: ok ? 1 : 0 }]), rinfo.port, rinfo.address);
      return;
    }
    if (msg.address === '/xremote') {
      this.subscribers.set(`${rinfo.address}:${rinfo.port}`, Date.now() + 10000);
      return;
    }
    if (!this.types.has(msg.address)) return;
    if (msg.args.length === 0) this._reply(msg.address, rinfo);
    // A real X32 holds send levels in 161 steps, so a value sent between steps reads back rounded.
    else this.set(msg.address, /\/level$/.test(msg.address) && typeof msg.args[0].value === 'number' ? Math.round(msg.args[0].value * 160) / 160 : msg.args[0].value, rinfo);
  }

  /** Save the desk as it is now into a scene slot (0-99). */
  saveScene(slot, name, note = '', from = null) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 99 || typeof name !== 'string') return false;
    const snap = new Map();
    for (const [path, v] of this.values) if (!path.startsWith('/-show/')) snap.set(path, v);
    this.scenes.set(slot, snap);
    const base = `/-show/showfile/scene/${String(slot).padStart(3, '0')}`;
    this.set(`${base}/name`, name.slice(0, 24), from);
    this.set(`${base}/notes`, String(note).slice(0, 48), from);
    this.set(`${base}/hasdata`, 1, from);
    return true;
  }

  /** Recall a scene: every value it holds that differs is set, and reported, as on the desk. */
  loadScene(slot) {
    const snap = this.scenes.get(slot);
    if (!snap) return false;
    for (const [path, v] of snap) if (this.values.get(path) !== v) this.set(path, v);
    this.set('/-show/prepos/current', slot);
    return true;
  }

  copyScene(from, to) {
    const snap = this.scenes.get(from);
    if (!snap || !Number.isInteger(to) || to < 0 || to > 99) return false;
    this.scenes.set(to, new Map(snap));
    const b = n => `/-show/showfile/scene/${String(n).padStart(3, '0')}`;
    for (const f of ['name', 'notes', 'hasdata']) this.set(`${b(to)}/${f}`, this.values.get(`${b(from)}/${f}`));
    return true;
  }

  /** Set a bus master's meter level (linear). */
  setBusLevel(b, level) {
    this.mixLevels[b - 1] = level;
  }

  /** Set one input channel's meter level (linear, 0 = silent). */
  setChannelLevel(ch, level) {
    this.meterLevels[ch - 1] = level;
  }

  _startMeters() {
    if (this._meterTimer) return;
    this._meterTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, expiry] of this.meterSubs) {
        if (expiry < now) { this.meterSubs.delete(key); continue; }
        const [who, bank] = key.split('|');
        const [address, port] = who.split(':');
        const blob = encodeMeterBlob(bank === '/meters/1' ? this.meterLevels : this.mixLevels);
        this.socket.send(encode(bank, [{ type: 'b', value: blob }]), Number(port), address);
      }
      if (!this.meterSubs.size) { clearInterval(this._meterTimer); this._meterTimer = null; }
    }, 100);
  }

  _reply(path, to) {
    const out = encode(path, [{ type: this.types.get(path), value: this.values.get(path) }]);
    this.socket.send(out, to.port, to.address);
  }
}

export function defaultValue(p) {
  const m = p.path.match(/\/(\d+)\//);
  const n = m ? Number(m[1]) : 0;
  switch (p.kind) {
    case 'name': return p.path.startsWith('/ch/') ? `Ch ${n}` : '';
    case 'color': return 0;
    case 'sceneName': case 'sceneNotes': return '';
    case 'sceneHas': case 'sceneCurrent': return 0;
    case 'on': return 1;
    case 'fader': return 0.75; // 0 dB
    case 'linkPref': return 1;
    case 'sendOn': return 1;
    case 'send': return 0.5; // -10 dB
    case 'gain': return 0.5; // +24 dB
    case 'phantom': return 0;
    case 'toMain': return 1;
    case 'dca': return 0;
    // The patch as a plain X32 has it: channel N from local input N, sends pre-fader.
    case 'source': return n;
    case 'routeIn': return { '1-8': 0, '9-16': 1, '17-24': 2, '25-32': 3 }[p.path.split('/').pop()] ?? 0;
    case 'haIndex': return n < 32 ? n : -1;
    case 'tap': return 3;
    case 'trim': return 0.5;
    case 'dynThr': return 1;
    case 'outSrc': return p.path.startsWith('/outputs/main/') ? 3 + n : 0; // output N plays bus N
    case 'outPos': return 8; // post-fader
    case 'userIn': return n; // user in N = local input N
    case 'userOut': return n;
    // AES50 and card outputs send the local inputs; the XLR outputs play the console's own outputs.
    case 'routeOut': return p.path.includes('/OUT/') ? 0 : { '1-8': 0, '9-16': 1, '17-24': 2, '25-32': 3, '33-40': 4, '41-48': 5 }[p.path.split('/').pop()] ?? 0;
    case 'routeLocalA': return p.path.endsWith('/1-4') ? 20 : 21;
    case 'routeLocalB': return p.path.endsWith('/5-8') ? 20 : 21;
    // Processing: the middle of every range, and everything switched off.
    default: return p.kind.startsWith('p:') && p.type === 'f' ? 0.5 : 0;
  }
}

// Run from the command line.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, def) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : def;
  };
  const sim = new X32Sim({ port: Number(arg('port', 10023)), name: arg('name', 'X32-SIM'), host: arg('host', '127.0.0.1') });
  await sim.start();
  if (process.argv.includes('--wiggle')) sim.startWiggle();
  console.log(`X32 simulator "${sim.name}" listening on ${sim.host}:${sim.port}`);
}
