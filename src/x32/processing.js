// One channel's processing: low cut, EQ, gate and compressor, and the preamp gain behind it.
// Each setting has its address, its range in the units people use, and how the X32 steps it.
// Ranges and steps are from the Unofficial X32/M32 OSC Remote Protocol (P.-G. Maillot, v4.02);
// they haven't been checked against the church's desks yet.
const two = n => String(n).padStart(2, '0');

const lin = (min, max, step, unit) => ({ type: 'f', min, max, unit, steps: Math.round((max - min) / step), dec: v => min + v * (max - min), enc: x => (x - min) / (max - min) });
const log = (min, max, count, unit) => ({ type: 'f', min, max, unit, steps: count - 1, dec: v => min * (max / min) ** v, enc: x => Math.log(x / min) / Math.log(max / min) });
const list = (...choices) => ({ type: 'i', choices });
const ONOFF = { type: 'i', choices: ['off', 'on'] };

/** setting id → its address under /ch/NN, its words, its scale, and the limit group it falls in. `band` settings take 1–4. */
export const PROCESSING = {
  trim: { path: 'preamp/trim', what: 'trim', group: 'gain', ...lin(-18, 18, 0.25, 'dB') },
  low_cut: { path: 'preamp/hpon', what: 'low cut', group: 'eq', ...ONOFF },
  low_cut_hz: { path: 'preamp/hpf', what: 'low cut frequency', group: 'eq', ...log(20, 400, 101, 'Hz') },
  low_cut_slope: { path: 'preamp/hpslope', what: 'low cut slope', group: 'eq', ...list('12 dB/oct', '18 dB/oct', '24 dB/oct') },
  eq: { path: 'eq/on', what: 'EQ', group: 'eq', ...ONOFF },
  eq_type: { path: 'eq/#/type', what: 'EQ band # type', band: true, group: 'eq', ...list('low cut', 'low shelf', 'bell', 'vintage bell', 'high shelf', 'high cut') },
  eq_hz: { path: 'eq/#/f', what: 'EQ band # frequency', band: true, group: 'eq', ...log(20, 20000, 201, 'Hz') },
  eq_gain: { path: 'eq/#/g', what: 'EQ band # gain', band: true, group: 'eq', ...lin(-15, 15, 0.25, 'dB') },
  eq_q: { path: 'eq/#/q', what: 'EQ band # width (Q)', band: true, group: 'eq', ...log(10, 0.3, 72, 'Q') },
  gate: { path: 'gate/on', what: 'gate', group: 'dynamics', ...ONOFF },
  gate_mode: { path: 'gate/mode', what: 'gate mode', group: 'dynamics', ...list('expander 2:1', 'expander 3:1', 'expander 4:1', 'gate', 'ducker') },
  gate_threshold: { path: 'gate/thr', what: 'gate threshold', group: 'dynamics', ...lin(-80, 0, 0.5, 'dB') },
  gate_range: { path: 'gate/range', what: 'gate range', group: 'dynamics', ...lin(3, 60, 1, 'dB') },
  gate_attack: { path: 'gate/attack', what: 'gate attack', group: 'dynamics', ...lin(0, 120, 1, 'ms') },
  gate_hold: { path: 'gate/hold', what: 'gate hold', group: 'dynamics', ...log(0.02, 2000, 101, 'ms') },
  gate_release: { path: 'gate/release', what: 'gate release', group: 'dynamics', ...log(5, 4000, 101, 'ms') },
  comp: { path: 'dyn/on', what: 'compressor', group: 'dynamics', ...ONOFF },
  comp_threshold: { path: 'dyn/thr', what: 'compressor threshold', group: 'dynamics', ...lin(-60, 0, 0.5, 'dB') },
  comp_ratio: { path: 'dyn/ratio', what: 'compressor ratio', group: 'dynamics', ...list('1.1', '1.3', '1.5', '2', '2.5', '3', '4', '5', '7', '10', '20', '100') },
  comp_knee: { path: 'dyn/knee', what: 'compressor knee', group: 'dynamics', ...lin(0, 5, 1, '') },
  comp_makeup: { path: 'dyn/mgain', what: 'compressor make-up gain', group: 'dynamics', ...lin(0, 24, 0.5, 'dB') },
  comp_attack: { path: 'dyn/attack', what: 'compressor attack', group: 'dynamics', ...lin(0, 120, 1, 'ms') },
  comp_hold: { path: 'dyn/hold', what: 'compressor hold', group: 'dynamics', ...log(0.02, 2000, 101, 'ms') },
  comp_release: { path: 'dyn/release', what: 'compressor release', group: 'dynamics', ...log(5, 4000, 101, 'ms') },
  comp_mix: { path: 'dyn/mix', what: 'compressor mix', group: 'dynamics', ...lin(0, 100, 5, '%') }
};
/** The preamp itself. It belongs to the FOH desk, and its address follows the patch, not the channel number. */
export const GAIN = { what: 'preamp gain', group: 'gain', ...lin(-12, 60, 0.5, 'dB') };

/** What a setting belongs with: "channel 13's gate". Copies and restores change a unit whole or not at all. */
export const unitOf = (ch, id) => `channel ${ch}'s ${id.startsWith('comp') ? 'compressor' : id.startsWith('gate') ? 'gate' : id.startsWith('eq') ? 'EQ' : 'low cut'}`;

/** What "copy channel 3's EQ to 4" copies. Gain and trim suit the mic, so they never come along. */
export const PARTS = {
  low_cut: ['low_cut', 'low_cut_hz', 'low_cut_slope'],
  eq: ['eq', 'eq_type', 'eq_hz', 'eq_gain', 'eq_q'],
  gate: Object.keys(PROCESSING).filter(k => k.startsWith('gate')),
  compressor: Object.keys(PROCESSING).filter(k => k.startsWith('comp'))
};

export const processingPath = (ch, id, band) => `/ch/${two(ch)}/${PROCESSING[id].path.replace('#', band)}`;
/** Every processing address of a channel: [id, band or undefined]. */
export const channelProcessing = () => Object.entries(PROCESSING).flatMap(([id, d]) => (d.band ? [1, 2, 3, 4].map(b => [id, b]) : [[id, undefined]]));

const BY_PATH = new Map(channelProcessing().map(([id, b]) => [PROCESSING[id].path.replace('#', b), { id, band: b, def: PROCESSING[id] }]));
/** "/ch/13/eq/2/g" → { ch: 13, id: 'eq_gain', band: 2, def }; "/headamp/012/gain" → { headamp: 12, id: 'gain', def }; else null. */
export function processingAt(path) {
  let m = path.match(/^\/ch\/(0[1-9]|[12]\d|3[0-2])\/(.+)$/);
  if (m) { const s = BY_PATH.get(m[2]); return s ? { ch: Number(m[1]), ...s } : null; }
  m = path.match(/^\/headamp\/(0[0-2]\d|03[01])\/gain$/);
  return m ? { headamp: Number(m[1]), id: 'gain', def: GAIN } : null;
}

/** What people read → the nearest step the desk holds, or undefined when it isn't one of its values. */
export function encodeSetting(def, x) {
  if (def.choices) {
    const i = typeof x === 'number' && def.choices === ONOFF.choices ? x : def.choices.indexOf(String(x));
    return i >= 0 && i < def.choices.length ? i : undefined;
  }
  const [lo, hi] = [Math.min(def.min, def.max), Math.max(def.min, def.max)];
  if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) return undefined;
  return Math.round(def.enc(x) * def.steps) / def.steps;
}
export const decodeSetting = (def, v) => (v === undefined ? undefined : def.choices ? def.choices[v] : def.dec(v));

export function formatSetting(def, v) {
  const x = decodeSetting(def, v);
  if (x === undefined) return '?';
  if (def.choices) return def.what === 'compressor ratio' ? `${x}:1` : x;
  const n = Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * (Math.abs(x) < 10 ? 100 : 10)) / (Math.abs(x) < 10 ? 100 : 10);
  return `${def.unit === 'dB' && n > 0 ? '+' : ''}${n}${def.unit === 'Q' || !def.unit ? '' : def.unit === '%' ? '%' : ` ${def.unit}`}`;
}

/* ---------- limits (owner, 2027-01-02) ---------- */
export const MAX_DB = 6; // the most an EQ gain, a gain or a threshold may move in one plan
export const SERVICE_GAIN_DB = 3; // gain and trim while the service lock is on: "a little"

/** How far one change moves, in dB, or null when it isn't a dB setting. */
export const dbMove = (def, from, to) => (def.unit === 'dB' ? def.dec(to) - def.dec(from) : null);
/** What makes a channel louder on its own: these add up, so together they stay inside the limit too. */
export const LOUDER = new Set(['gain', 'trim', 'comp_makeup']);
