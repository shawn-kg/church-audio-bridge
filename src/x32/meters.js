// Reading the X32's level meters.
//
// From the Unofficial X32/M32 OSC Remote Protocol (P.-G. Maillot, v4.02), "Meter requests":
//   Subscribe: "/meters" with a string argument naming the bank. The console replies about every
//   50 ms for about 10 seconds; renew before then.
//   Each reply is an OSC blob: a little-endian 32-bit count, then that many little-endian 32-bit
//   floats. Values are linear, 1.0 = full scale (0 dBFS), up to 8.0 (+18 dBFS).
//   "/meters/1": 32 input channels, then 32 gate and 32 dynamics gain reductions (96 values).
//   "/meters/2": 16 bus masters, 6 matrices, main L, main R, mono, then gain reductions.
// Still to check on the real consoles at church.

export const BANKS = ['/meters/1', '/meters/2'];
export const LAYOUT = {
  '/meters/1': { channel: 0 },
  '/meters/2': { bus: 0, matrix: 16, mainL: 22, mainR: 23 }
};
export const CHANNEL_COUNT = 32;

/** Below this a meter counts as silent. */
export const SIGNAL_THRESHOLD_DB = -60;

/** Decode a meter blob into an array of linear levels. */
export function decodeMeterBlob(buf) {
  if (!buf || buf.length < 4) return [];
  const count = buf.readInt32LE(0);
  const n = Math.max(0, Math.min(count, Math.floor((buf.length - 4) / 4)));
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(4 + i * 4);
  return out;
}

/** Encode levels the way the console does (used by the simulator and tests). */
export function encodeMeterBlob(levels) {
  const buf = Buffer.alloc(4 + levels.length * 4);
  buf.writeInt32LE(levels.length, 0);
  levels.forEach((v, i) => buf.writeFloatLE(v, 4 + i * 4));
  return buf;
}

/** Linear level to dBFS. */
export function levelToDb(v) {
  return v > 0 ? 20 * Math.log10(v) : -Infinity;
}
