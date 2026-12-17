// A small X32 simulator for development and tests.
// It answers /xinfo, replies to value queries, accepts set messages and reports
// changes to clients that sent /xremote in the last 10 seconds, like the real console.
//
//   node sim/x32-sim.js --port 10023 --name FOH-X32 [--wiggle]
//
// --wiggle moves a random fader every few seconds, as if someone were mixing.
import dgram from 'node:dgram';
import { fileURLToPath } from 'node:url';
import { encode, decode } from '../src/osc.js';
import { mirroredParams } from '../src/x32/params.js';

export class X32Sim {
  constructor({ port = 10023, name = 'X32-SIM', host = '127.0.0.1' } = {}) {
    this.port = port;
    this.host = host;
    this.name = name;
    this.values = new Map();
    this.types = new Map();
    this.subscribers = new Map(); // "addr:port" -> expiry time
    this.received = []; // every message received, for tests
    for (const p of mirroredParams({ headamps: true })) {
      this.types.set(p.path, p.type);
      this.values.set(p.path, defaultValue(p));
    }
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
    return new Promise(resolve => this.socket ? this.socket.close(() => resolve()) : resolve());
  }

  /** Change a value as if someone moved it on the desk; reports it to subscribers. */
  set(path, value, from = null) {
    if (!this.types.has(path)) return;
    this.values.set(path, value);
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
    if (msg.address === '/xremote') {
      this.subscribers.set(`${rinfo.address}:${rinfo.port}`, Date.now() + 10000);
      return;
    }
    if (!this.types.has(msg.address)) return;
    if (msg.args.length === 0) this._reply(msg.address, rinfo);
    else this.set(msg.address, msg.args[0].value, rinfo);
  }

  _reply(path, to) {
    const out = encode(path, [{ type: this.types.get(path), value: this.values.get(path) }]);
    this.socket.send(out, to.port, to.address);
  }
}

function defaultValue(p) {
  const m = p.path.match(/\/(\d+)\//);
  const n = m ? Number(m[1]) : 0;
  switch (p.kind) {
    case 'name': return p.path.startsWith('/ch/') ? `Ch ${n}` : '';
    case 'color': return 0;
    case 'on': return 1;
    case 'fader': return 0.75; // 0 dB
    case 'sendOn': return 1;
    case 'send': return 0; // -inf
    case 'gain': return 0.5; // +24 dB
    case 'phantom': return 0;
    default: return 0;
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
