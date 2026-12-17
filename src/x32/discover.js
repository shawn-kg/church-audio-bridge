// Find X32 consoles on the Mac mini's networks by broadcasting "/xinfo".
// Each console answers with its address, name, model and firmware.
import dgram from 'node:dgram';
import os from 'node:os';
import { encode, decode } from '../osc.js';

function broadcastAddresses() {
  const out = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      const bcast = ip.map((v, i) => (v | (~mask[i] & 255))).join('.');
      out.push({ iface, address: a.address, broadcast: bcast });
    }
  }
  return out;
}

/**
 * @param {number} [waitMs]
 * @returns {Promise<Array<{ip: string, name: string, model: string, version: string, via: string}>>}
 */
export function discover(waitMs = 1500) {
  return new Promise(resolve => {
    const found = new Map();
    const socket = dgram.createSocket('udp4');
    socket.on('message', (msg, rinfo) => {
      let m;
      try { m = decode(msg); } catch { return; }
      if (!m || m.address !== '/xinfo') return;
      const [ip, name, model, version] = m.args.map(a => a.value);
      found.set(rinfo.address, { ip: rinfo.address || ip, name, model, version, via: rinfo.address });
    });
    socket.on('error', () => {});
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const probe = encode('/xinfo');
      for (const b of broadcastAddresses()) socket.send(probe, 10023, b.broadcast, () => {});
      setTimeout(() => {
        socket.close();
        resolve([...found.values()]);
      }, waitMs);
    });
  });
}
