// Putting a console back to a snapshot, as a plan: only what differs, only the parts asked for,
// and through the same rules as any other change. What the rules refuse (a fader up more than the
// limit at once, an EQ move over 6 dB) is listed, to be done at the desk.
// Never restored: 48V, preamp gain and trim (the microphones may have moved), mute groups, inserts.
import { recallUndoType } from './safety/rules.js';
import { mirroredParams, describe, formatValue } from './x32/params.js';
import { processingAt, unitOf } from './x32/processing.js';
import { linkPath, prefPath, oddOf } from './link.js';
import { routingAt } from './x32/routing.js';

export const PARTS = {
  levels: 'Mutes, faders and sends',
  names: 'Names and colours',
  processing: 'EQ, gates and compressors',
  routing: 'Routing'
};
export const MAX_CHANGES = 300;
const LABEL = { foh: 'FOH X32', mon: 'Monitor X32' };
const KINDS = new Map(mirroredParams({ headamps: true }).map(p => [p.path, p.kind]));

/** Which part a setting belongs to, or null when a restore leaves it alone. */
export function partOf(cid, path) {
  const proc = processingAt(path);
  if (proc) return proc.def.group === 'gain' ? null : 'processing';
  if (routingAt(path)) return 'routing';
  if (!recallUndoType(cid, path) || path.startsWith('/config/mute/')) return null;
  return /\/config\/(name|color)$/.test(path) ? 'names' : 'levels';
}

const differs = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) > 1e-4 : typeof a === 'string' && typeof b === 'string' ? a.trim() !== b.trim() : a !== b);
// Mutes first and unmutes last, with levels going down before others go up: nothing is loud on the way.
// An EQ, gate or compressor is switched on only once its settings are in place.
const order = (c, now) => {
  if (processingAt(c.path)) return /\/(on|hpon)$/.test(c.path) ? (c.value ? 8 : 0) : 1;
  return /\/on$/.test(c.path) ? (c.value ? 9 : 0) : typeof c.value === 'number' && c.value < now ? 1 : 2;
};

const two = n => String(n).padStart(2, '0');
/** When a strip is linked with its neighbour now and this setting moves with it: { twin: the neighbour's address, pair, what }. */
function linkedTwin(get, path) {
  const m = /^\/(ch|bus)\/(\d\d)\/(.+)$/.exec(path);
  if (!m) return null;
  const n = Number(m[2]);
  const odd = oddOf(n);
  const proc = m[1] === 'ch' ? processingAt(path) : null;
  const pref = proc ? (proc.id.startsWith('low_cut') ? 'hadly' : proc.id.startsWith('eq') ? 'eq' : 'dyn') : /^mix\/(\d\d\/)?(on|fader|level)$/.test(m[3]) ? 'fdrmute' : null;
  if (!pref || get(prefPath(pref)) !== 1 || get(m[1] === 'ch' ? linkPath(odd) : `/config/buslink/${odd}-${odd + 1}`) !== 1) return null;
  return { twin: `/${m[1]}/${two(n === odd ? odd + 1 : odd)}/${m[3]}`, pair: `${m[1] === 'ch' ? 'Channels' : 'Buses'} ${odd} and ${odd + 1}`, what: { fdrmute: 'mutes, faders and sends', eq: 'EQ', dyn: 'gate and compressor', hadly: 'low cut' }[pref] };
}

/**
 * @param {object} snap  a loaded snapshot
 * @param {'foh'|'mon'} cid
 * @param {string[]} parts
 * @param {{get: Function}} client
 * @returns {{title: string, steps: Array, changes: Array, refused: Array} | {error: string}}
 */
export function buildRestore(snap, cid, parts, client) {
  const values = snap.consoles?.[cid]?.values;
  if (!values) return { error: `That snapshot doesn't have the ${LABEL[cid]} in it: it wasn't connected then.` };
  const get = p => client.get(p);
  const rows = [];
  const had = new Set();
  const halves = new Set(); // EQ, gates and compressors that can't be put back whole
  const split = new Map(); // linked now, but different from each other in the snapshot
  for (const [path, value] of Object.entries(values)) {
    // The booth talkback is never touched, so it isn't worth a line for each of its settings.
    if (cid === 'mon' && path.startsWith('/ch/07/')) continue;
    const part = partOf(cid, path);
    if (!part || !parts.includes(part)) continue;
    had.add(part);
    const now = get(path);
    if (now === undefined || !differs(now, value)) continue;
    // Writing one of a linked pair moves both, so two different values can't be put back.
    const link = linkedTwin(get, path);
    if (link && differs(values[link.twin], value)) {
      split.set(`${link.pair}: ${link.what}`, { what: `${LABEL[cid]}: ${link.pair}, ${link.what}`, reason: `${link.pair} are linked now and weren't the same in the snapshot, so setting one would move the other. Unlink them first, then build this again.` });
      const p = processingAt(path);
      if (p) for (const ch of [oddOf(p.ch), oddOf(p.ch) + 1]) halves.add(unitOf(ch, p.id));
      continue;
    }
    // A linked bus pair takes its sends from the odd bus.
    const send = /^\/ch\/\d\d\/mix\/(\d\d)\//.exec(path);
    if (send && send[1] % 2 === 0 && get(`/config/buslink/${send[1] - 1}-${Number(send[1])}`) === 1) continue;
    const kind = KINDS.get(path);
    const proc = processingAt(path);
    rows.push({ sort: order({ path, value }, now), change: { console: cid, path, value, what: `${LABEL[cid]}: ${describe(path, get)}, ${formatValue(kind, now)} → ${formatValue(kind, value)}`, reason: 'As it was in the snapshot', ...(proc ? { unit: unitOf(proc.ch, proc.id) } : {}) } });
  }
  rows.splice(0, rows.length, ...rows.filter(r => !halves.has(r.change.unit)));
  if (rows.length > MAX_CHANGES) return { error: `${rows.length} settings differ, which is too many for one plan (${MAX_CHANGES} at most). Recall the nearest scene first, or restore fewer parts.` };
  const when = new Date(snap.time).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const steps = [];
  const missing = parts.filter(p => !had.has(p));
  if (missing.length) steps.push({ detail: `This snapshot is from before the bridge kept: ${missing.map(p => PARTS[p]).join(', ')}.` });
  steps.push({ detail: 'Not restored: preamp gain, trim, 48V, mute groups, inserts and effects.' });
  return { title: `Restore the ${LABEL[cid]} to ${when}`, steps, changes: rows.sort((a, b) => a.sort - b.sort).map(r => r.change), refused: [...split.values()] };
}
