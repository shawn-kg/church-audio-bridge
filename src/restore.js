// Putting a console back to a snapshot, as a plan: only what differs, only the parts asked for,
// and through the same rules as any other change. What the rules refuse (a fader up more than the
// limit at once, an EQ move over 6 dB) is listed, to be done at the desk.
// Never restored: 48V, preamp gain and trim (the microphones may have moved), mute groups, inserts.
import { recallUndoType } from './safety/rules.js';
import { mirroredParams, describe, formatValue } from './x32/params.js';
import { processingAt } from './x32/processing.js';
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
const order = (c, now) => (/\/on$/.test(c.path) && !processingAt(c.path) ? (c.value ? 9 : 0) : typeof c.value === 'number' && c.value < now ? 1 : 2);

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
  for (const [path, value] of Object.entries(values)) {
    // The booth talkback is never touched, so it isn't worth a line for each of its settings.
    if (cid === 'mon' && path.startsWith('/ch/07/')) continue;
    const part = partOf(cid, path);
    if (!part || !parts.includes(part)) continue;
    had.add(part);
    const now = get(path);
    if (now === undefined || !differs(now, value)) continue;
    const kind = KINDS.get(path);
    rows.push({ sort: order({ path, value }, now), change: { console: cid, path, value, what: `${LABEL[cid]}: ${describe(path, get)}, ${formatValue(kind, now)} → ${formatValue(kind, value)}`, reason: 'As it was in the snapshot' } });
  }
  if (rows.length > MAX_CHANGES) return { error: `${rows.length} settings differ, which is too many for one plan (${MAX_CHANGES} at most). Recall the nearest scene first, or restore fewer parts.` };
  const when = new Date(snap.time).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const steps = [];
  const missing = parts.filter(p => !had.has(p));
  if (missing.length) steps.push({ detail: `This snapshot is from before the bridge kept: ${missing.map(p => PARTS[p]).join(', ')}.` });
  steps.push({ detail: 'Not restored: preamp gain, trim, 48V, mute groups, inserts and effects.' });
  return { title: `Restore the ${LABEL[cid]} to ${when}`, steps, changes: rows.sort((a, b) => a.sort - b.sort).map(r => r.change), refused: [] };
}
