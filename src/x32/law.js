// Conversions between the X32's 0–1 values and the dB numbers people read.
// To verify against the real consoles in phase 1 (see docs/design.md).

/** Fader position (0–1) to dB. 0 is -Infinity (fully down). */
export function faderToDb(f) {
  if (!(f > 0)) return -Infinity;
  if (f >= 0.5) return f * 40 - 30;
  if (f >= 0.25) return f * 80 - 50;
  if (f >= 0.0625) return f * 160 - 70;
  return f * 480 - 90;
}

/** dB to fader position (0–1). */
export function dbToFader(db) {
  if (db === -Infinity || db <= -90) return 0;
  let f;
  if (db >= -10) f = (db + 30) / 40;
  else if (db >= -30) f = (db + 50) / 80;
  else if (db >= -60) f = (db + 70) / 160;
  else f = (db + 90) / 480;
  return Math.min(1, Math.max(0, f));
}

/** Preamp gain (0–1) to dB: -12 to +60 dB. */
export function gainToDb(f) {
  return Math.round((f * 72 - 12) * 2) / 2;
}

/** Format a dB value for people: "+0.9 dB", "-∞". */
export function formatDb(db) {
  if (db === -Infinity) return '-∞';
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? '+' : ''}${r.toFixed(1).replace(/\.0$/, '')} dB`;
}

/**
 * Round a level to a step the console can hold, so the value read back matches what was sent.
 * Channel and bus faders have 1024 steps; send levels have 161 (Maillot, Level Table appendix).
 */
export function quantize(path, value) {
  if (typeof value !== 'number') return value;
  if (/\/level$/.test(path)) return Math.round(value * 160) / 160;
  if (/\/fader$/.test(path)) return Math.round(value * 1023) / 1023;
  return value;
}
