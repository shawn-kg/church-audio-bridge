// Minimal OSC 1.0 encoder/decoder: just what the X32 speaks.
// Supported argument types: i (int32), f (float32), s (string), b (blob).

function pad4(n) {
  return (n + 3) & ~3;
}

function encodeString(str) {
  const raw = Buffer.from(str, 'utf8');
  const out = Buffer.alloc(pad4(raw.length + 1));
  raw.copy(out);
  return out;
}

function encodeBlob(buf) {
  const out = Buffer.alloc(4 + pad4(buf.length));
  out.writeInt32BE(buf.length, 0);
  buf.copy(out, 4);
  return out;
}

/**
 * Encode one OSC message.
 * @param {string} address  e.g. "/ch/01/mix/fader"
 * @param {Array<{type: 'i'|'f'|'s'|'b', value: any}>} args
 * @returns {Buffer}
 */
export function encode(address, args = []) {
  const parts = [encodeString(address)];
  parts.push(encodeString(',' + args.map(a => a.type).join('')));
  for (const a of args) {
    if (a.type === 'i') {
      const b = Buffer.alloc(4);
      b.writeInt32BE(a.value | 0, 0);
      parts.push(b);
    } else if (a.type === 'f') {
      const b = Buffer.alloc(4);
      b.writeFloatBE(Number(a.value), 0);
      parts.push(b);
    } else if (a.type === 's') {
      parts.push(encodeString(String(a.value)));
    } else if (a.type === 'b') {
      parts.push(encodeBlob(Buffer.from(a.value)));
    } else {
      throw new Error(`Unsupported OSC type: ${a.type}`);
    }
  }
  return Buffer.concat(parts);
}

function readString(buf, offset) {
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  if (end >= buf.length) throw new Error('Unterminated OSC string');
  return { value: buf.toString('utf8', offset, end), next: pad4(end + 1) };
}

/**
 * Decode one OSC message. Bundles are not used by the X32 and return null.
 * @param {Buffer} buf
 * @returns {{address: string, args: Array<{type: string, value: any}>} | null}
 */
export function decode(buf) {
  if (buf.length < 4 || buf[0] !== 0x2f) return null; // must start with "/"
  const addr = readString(buf, 0);
  let offset = addr.next;
  if (offset >= buf.length) return { address: addr.value, args: [] };
  const tags = readString(buf, offset);
  offset = tags.next;
  if (!tags.value.startsWith(',')) return { address: addr.value, args: [] };
  const args = [];
  for (const type of tags.value.slice(1)) {
    if (type === 'i') {
      args.push({ type, value: buf.readInt32BE(offset) });
      offset += 4;
    } else if (type === 'f') {
      args.push({ type, value: buf.readFloatBE(offset) });
      offset += 4;
    } else if (type === 's') {
      const s = readString(buf, offset);
      args.push({ type, value: s.value });
      offset = s.next;
    } else if (type === 'b') {
      const len = buf.readInt32BE(offset);
      args.push({ type, value: buf.subarray(offset + 4, offset + 4 + len) });
      offset += 4 + pad4(len);
    } else {
      // Unknown type: stop rather than misread the rest.
      break;
    }
  }
  return { address: addr.value, args };
}
