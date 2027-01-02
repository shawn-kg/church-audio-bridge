// The rest of what Ask may change, beyond the everyday settings, channel processing and routing:
// every address is listed here with its words, scale and risk level, and an address that isn't
// listed is refused. These settings aren't mirrored; they're read from the desk when asked for.
//
// Levels (owner, 2027-01-02: "everything except Never"):
//   free     applied with the PIN
//   warn     the plan says in a sentence what it affects
//   confirm  also needs the tick, and is refused while the service lock is on
//   never    not listed: 48V, network and console preferences, the link between the desks, the
//            monitor X32's channel 7, inserts
// Not listed yet either, for want of a reliable list of what they do: the effects racks' own
// settings, stage-box preamps, bus and matrix links, the automixer, talkback, oscillator, solo,
// the recorder, cues and snippets.
//
// Addresses and scales are from the Unofficial X32/M32 OSC Remote Protocol (P.-G. Maillot, v4.02);
// they haven't been checked against the church's desks yet.
import { PROCESSING, formatSetting } from './processing.js';
import { formatDb, faderToDb } from './law.js';

const two = n => String(n).padStart(2, '0');
const lin = (min, max, step, unit) => ({ type: 'f', min, max, unit, steps: Math.round((max - min) / step), dec: v => min + v * (max - min), enc: x => (x - min) / (max - min) });
const log = (min, max, count, unit) => ({ type: 'f', min, max, unit, steps: count - 1, dec: v => min * (max / min) ** v, enc: x => Math.log(x / min) / Math.log(max / min) });
const pick = (...choices) => ({ type: 'i', choices });
const ONOFF = PROCESSING.eq;
const onoff = { type: 'i', choices: ONOFF.choices };

/** target kind → [how many, its address, its words]. A single strip has no number. */
const STRIPS = {
  ch: [32, n => `/ch/${two(n)}`, n => `Ch ${n}`],
  auxin: [8, n => `/auxin/${two(n)}`, n => `Aux in ${n}`],
  fxrtn: [8, n => `/fxrtn/${two(n)}`, n => `FX return ${n}`],
  bus: [16, n => `/bus/${two(n)}`, n => `Bus ${n}`],
  mtx: [6, n => `/mtx/${two(n)}`, n => `Matrix ${n}`],
  main: [0, () => '/main/st', () => 'Main L/R'],
  mono: [0, () => '/main/m', () => 'Mono/centre'],
  out: [16, n => `/outputs/main/${two(n)}`, n => `Output ${n}`]
};
const EQ_BANDS = { auxin: 4, fxrtn: 4, bus: 6, mtx: 6, main: 6, mono: 6 };
const HEARD = { bus: 'everyone hearing this mix hears it', mtx: 'everything fed by this matrix hears it', main: 'the whole room hears it', mono: 'everything fed by the mono bus hears it' };

/** Extra settings on top of the channel ones: the words, scale, group and risk level. */
const PAN = { what: 'pan (-100 left, 100 right)', ...lin(-100, 100, 2, '') };
const MORE = {
  comp_mode: { path: 'dyn/mode', what: 'compressor mode', group: 'dynamics', ...pick('compressor', 'expander') },
  comp_detector: { path: 'dyn/det', what: 'compressor detector', group: 'dynamics', ...pick('peak', 'rms') },
  comp_envelope: { path: 'dyn/env', what: 'compressor envelope', group: 'dynamics', ...pick('linear', 'log') },
  comp_auto: { path: 'dyn/auto', what: 'compressor auto time', group: 'dynamics', ...onoff },
  comp_filter: { path: 'dyn/filter/on', what: 'compressor key filter', group: 'dynamics', ...onoff },
  comp_filter_hz: { path: 'dyn/filter/f', what: 'compressor key filter frequency', group: 'dynamics', ...log(20, 20000, 201, 'Hz') },
  gate_filter: { path: 'gate/filter/on', what: 'gate key filter', group: 'dynamics', ...onoff },
  gate_filter_hz: { path: 'gate/filter/f', what: 'gate key filter frequency', group: 'dynamics', ...log(20, 20000, 201, 'Hz') },
  polarity: { path: 'preamp/invert', what: 'polarity', ...pick('normal', 'inverted') },
  pan: { path: 'mix/pan', ...PAN },
  to_mono: { path: 'mix/mono', what: 'to the mono/centre bus', ...onoff },
  delay: { path: 'delay/on', what: 'delay', ...onoff },
  delay_ms: { path: 'delay/time', what: 'delay time', ...lin(0.3, 500, 0.1, 'ms') },
  dcas: { path: 'grp/dca', what: 'DCAs', type: 'i', mask: 8 },
  mute_groups: { path: 'grp/mute', what: 'mute groups', type: 'i', mask: 6 }
};
const LEVEL = { type: 'f', level: true };
const COMP = Object.keys(PROCESSING).filter(k => k.startsWith('comp'));

const list = [];
/** @param {string} key what tells two of the same setting apart: a band, a bus or a matrix */
function add(strip, n, setting, path, def, { key = '', level = 'free', kind, note } = {}) {
  const base = STRIPS[strip];
  const full = `${base[1](n)}/${path}`;
  list.push({ path: full, strip, n, target: base[0] ? `${strip}/${n}` : strip, setting, key, def, level, note, type: def.type, kind: kind ?? `c:${full}`, group: def.group });
}

for (const [strip, [count]] of Object.entries(STRIPS)) for (let n = count ? 1 : 0; n <= count; n++) {
  const one = (id, def, o) => add(strip, n, id, def.path, def, o);
  const warn = { level: 'warn', note: HEARD[strip] };
  const mix = !['ch', 'out'].includes(strip);
  if (strip === 'out') {
    for (const id of ['delay', 'delay_ms']) one(id, MORE[id], { level: 'confirm', note: 'what plays there shifts against the other speakers' });
    continue;
  }
  for (const id of ['eq', 'eq_type', 'eq_hz', 'eq_gain', 'eq_q']) {
    const d = PROCESSING[id];
    if (!EQ_BANDS[strip]) break;
    if (!d.band) one(id, d, warn);
    else for (let b = 1; b <= EQ_BANDS[strip]; b++) add(strip, n, id, d.path.replace('#', b), { ...d, what: d.what.replace('#', b) }, { ...warn, key: b });
  }
  if (['bus', 'mtx', 'main', 'mono'].includes(strip)) for (const id of COMP) one(id, PROCESSING[id], warn);
  if (['ch', 'bus', 'mtx', 'main', 'mono'].includes(strip)) for (const id of Object.keys(MORE).filter(k => k.startsWith('comp_'))) one(id, MORE[id], { level: 'warn', note: HEARD[strip] });
  if (strip === 'ch') {
    for (const id of ['gate_filter', 'gate_filter_hz']) one(id, MORE[id], { level: 'warn' });
    for (const id of ['delay', 'delay_ms']) one(id, MORE[id], { level: 'warn', note: 'it shifts against the other microphones' });
  }
  if (strip === 'auxin') one('trim', PROCESSING.trim);
  if (strip === 'ch' || strip === 'auxin') one('polarity', MORE.polarity, { level: 'warn', note: 'it can thin out the sound when two microphones hear the same thing' });
  if (['ch', 'auxin', 'fxrtn', 'bus', 'main'].includes(strip)) one('pan', MORE.pan);
  if (['ch', 'auxin', 'fxrtn', 'bus'].includes(strip)) {
    one('to_mono', MORE.to_mono, { level: 'confirm' });
    one('dcas', MORE.dcas, { level: 'confirm', kind: 'dca', note: 'that DCA then mutes and turns it down' });
    one('mute_groups', MORE.mute_groups, { level: 'confirm', kind: 'muteGrp', note: 'that mute group then mutes it' });
  }
  // Sends from aux ins and effects returns, and pan on every stereo pair of buses.
  for (let b = 1; b <= 16; b++) {
    if (strip === 'auxin' || strip === 'fxrtn') {
      add(strip, n, 'send', `mix/${two(b)}/on`, { what: `send to bus ${b}`, type: 'i', choices: ['off', 'on'] }, { key: b, kind: 'sendOn' });
      add(strip, n, 'send_level', `mix/${two(b)}/level`, { what: `send to bus ${b} level`, ...LEVEL }, { key: b, kind: 'send' });
    }
    if (b % 2 && ['ch', 'auxin', 'fxrtn'].includes(strip)) add(strip, n, 'send_pan', `mix/${two(b)}/pan`, { ...PAN, what: `pan in buses ${b}–${b + 1} (-100 left, 100 right)` }, { key: b });
  }
  if (strip === 'bus' || strip === 'main' || strip === 'mono') for (let m = 1; m <= 6; m++) {
    add(strip, n, 'matrix_send', `mix/${two(m)}/on`, { what: `send to matrix ${m}`, type: 'i', choices: ['off', 'on'] }, { key: m, kind: 'sendOn', level: 'warn', note: 'matrices feed the speakers and the livestream' });
    add(strip, n, 'matrix_send_level', `mix/${two(m)}/level`, { what: `send to matrix ${m} level`, ...LEVEL }, { key: m, kind: 'send', level: 'warn', note: 'matrices feed the speakers and the livestream' });
  }
  if (mix && (strip === 'fxrtn' || strip === 'mono')) {
    add(strip, n, 'mute', 'mix/on', { what: 'mute', type: 'i', choices: ['muted', 'unmuted'] }, { kind: strip === 'mono' ? 'main' : 'on' });
    add(strip, n, 'fader', 'mix/fader', { what: 'fader', ...LEVEL }, { kind: strip === 'mono' ? 'main' : 'fader' });
    add(strip, n, 'name', 'config/name', { what: 'name', type: 's' }, { kind: 'name' });
    add(strip, n, 'color', 'config/color', { what: 'colour', type: 'i', count: 16 }, { kind: 'color' });
  }
}

/** address → its entry. Anything not in here (or in the other lists the rules use) is refused. */
export const CATALOGUE = new Map(list.map(e => [e.path, e]));
const BY_NAME = new Map(list.map(e => [`${e.target}|${e.setting}|${e.key}`, e]));
const ON_OFF = { unmute: 'mute', send_on: 'send', send_off: 'send', matrix_send_on: 'matrix_send', matrix_send_off: 'matrix_send' };

/** The settings a target has here, for the AI's read_strip. */
export const entriesOf = target => list.filter(e => e.target === target);

/** The entry for a requested change ({ target, setting, band, bus, matrix }), or null. */
export function entryFor({ target, setting, band, bus, matrix }) {
  const id = ON_OFF[setting] ?? setting;
  const key = id.startsWith('matrix_') ? matrix : id === 'send_pan' && bus ? (bus % 2 ? bus : bus - 1) : id.startsWith('send') ? bus : id.startsWith('eq_') ? band : '';
  return BY_NAME.get(`${target}|${id}|${key ?? ''}`) ?? null;
}
/** What an on/off word means, for the settings above that carry it in their name. */
export const ON_WORDS = { mute: 0, unmute: 1, send_on: 1, send_off: 0, matrix_send_on: 1, matrix_send_off: 0 };
/** The names of the settings only this list has, for the tool's schema. */
export const EXTRA_SETTINGS = [...Object.keys(MORE), 'send_pan', 'matrix_send_on', 'matrix_send_off', 'matrix_send_level'];
export const EXTRA_CHOICES = [...new Set(Object.values(MORE).flatMap(d => d.choices || []))];

/** "Bus 5 (Joji) EQ band 2 gain". */
export function entryWords(e, lookup = () => undefined) {
  const name = e.strip === 'out' || !STRIPS[e.strip][0] ? '' : String(lookup(`${STRIPS[e.strip][1](e.n)}/config/name`) ?? '').trim();
  const words = STRIPS[e.strip][2](e.n);
  return `${words}${name && name.replace(/\s+/g, '').toLowerCase() !== words.replace(/\s+/g, '').toLowerCase() ? ` (${name})` : ''} ${e.def.what}`;
}

/** A value in words. */
export function entryValue(e, v) {
  if (v === undefined) return '?';
  const d = e.def;
  if (d.mask) { const on = Array.from({ length: d.mask }, (_, i) => i + 1).filter(i => v & (1 << (i - 1))); return on.length ? on.join(', ') : 'none'; }
  if (d.level) return formatDb(faderToDb(v));
  if (d.choices || d.dec) return formatSetting(d, v);
  return String(v);
}
