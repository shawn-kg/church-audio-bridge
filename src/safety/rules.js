// The rules every console change is checked against before it can be applied.
// The setup builder, Troubleshoot, Levels (and later the phase 4 assistant) can only propose;
// these rules decide.
//
// A change: { console: 'foh'|'mon', path, value, reason }
//
// One PIN: the team PIN applies anything these rules allow, including DCAs, main L/R and
// matrices. During the Sunday live-service lock every plan also needs the "checked with whoever
// is at the desk" tick box (see serviceGate in server.js).
import { faderToDb, dbToFader } from '../x32/law.js';
import { limitsFor } from './limits.js';

const SILENT_DB = -60; // a level at or below this counts as off, so bringing it back isn't a "raise"

// Settings a change may touch, by address pattern. Anything else is refused: gain, EQ,
// routing and processing stay on the desk.
const ALLOWED = [
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/on$/, type: 'i', kind: 'on', what: 'channel mute' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/fader$/, type: 'f', kind: 'fader', what: 'channel fader' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/(0[1-9]|1[0-6])\/on$/, type: 'i', kind: 'sendOn', what: 'send on/off' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/(0[1-9]|1[0-6])\/level$/, type: 'f', kind: 'send', what: 'send level' },
  { re: /^\/auxin\/0[1-8]\/mix\/on$/, type: 'i', kind: 'on', what: 'aux in mute' },
  { re: /^\/auxin\/0[1-8]\/mix\/fader$/, type: 'f', kind: 'fader', what: 'aux in fader' },
  { re: /^\/bus\/(0[1-9]|1[0-6])\/mix\/on$/, type: 'i', kind: 'on', what: 'bus mute' },
  { re: /^\/bus\/(0[1-9]|1[0-6])\/mix\/fader$/, type: 'f', kind: 'fader', what: 'bus fader' },
  // Mute groups: only Troubleshoot proposes these (turning one off unmutes everything in it).
  { re: /^\/config\/mute\/[1-6]$/, type: 'i', kind: 'muteGroup', what: 'mute group' },
  // 48V on a preamp: local inputs 000–031 or a stage box (032–127). Only Troubleshoot proposes it,
  // for inputs listed as needing it, and never for a channel locked in the safety settings.
  { re: /^\/headamp\/(0\d\d|1[01]\d|12[0-7])\/phantom$/, type: 'i', kind: 'phantom', what: '48V phantom power' },
  { re: /^\/dca\/[1-8]\/(on|fader)$/, type: null, kind: 'dca', what: 'DCA' },
  { re: /^\/main\/st\/mix\/(on|fader)$/, type: null, kind: 'main', what: 'main L/R' },
  { re: /^\/mtx\/0[1-6]\/mix\/(on|fader)$/, type: null, kind: 'matrix', what: 'matrix' }
];

/** Which settings are small, everyday changes (allowed during a service with a second confirmation). */

/**
 * Check one change.
 * @param {{console: string, path: string, value: number}} change
 * @param {object} ctx
 * @param {number} [ctx.current]          current value on the console
 * @param {boolean} [ctx.serviceLock]     whether the live-service lock is on
 * @param {object} [ctx.limits]           the console's limits (safety/limits.js); built-in ceilings if left out
 * @param {(headamp: number) => number[]} [ctx.phantomChannels]  channels a preamp feeds, from the patch
 * @returns {{ok: boolean, type?: string, kind?: string, reason?: string, needsConfirm?: boolean}}
 */
export function check(change, { current, serviceLock = false, limits, phantomChannels } = {}) {
  if (change.console !== 'foh' && change.console !== 'mon') return { ok: false, reason: 'Unknown console.' };
  const lim = limits || limitsFor(undefined, change.console);
  // The monitor X32's channel 7 is the booth talkback: nothing in the bridge changes it.
  if (change.console === 'mon' && /^\/ch\/07\//.test(change.path)) return { ok: false, reason: "The monitor X32's channel 7 is the booth talkback; the bridge never changes it." };
  const rule = ALLOWED.find(r => r.re.test(change.path));
  if (!rule) return { ok: false, reason: `${change.path} isn't on the list of settings the bridge may change.` };
  const type = rule.type || (change.path.endsWith('/on') ? 'i' : 'f');
  const v = change.value;

  if (type === 'i') {
    if (v !== 0 && v !== 1) return { ok: false, reason: 'An on/off setting must be 0 or 1.' };
  } else {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return { ok: false, reason: 'A level must be between 0 and 1.' };
    const isMainOrMatrix = rule.kind === 'main' || rule.kind === 'matrix';
    const topDb = isMainOrMatrix ? lim.mainMaxDb : lim.faderMaxDb;
    if (v > dbToFader(topDb) + 1e-6) return { ok: false, reason: `Above ${topDb > 0 ? '+' : ''}${topDb} dB, the limit for a ${rule.what} on this console.` };
    if (current !== undefined && faderToDb(current) > SILENT_DB) {
      const rise = faderToDb(v) - faderToDb(current);
      if (rise > lim.stepMaxDb + 1e-6) return { ok: false, reason: `Raises the level by ${Math.round(rise)} dB at once; the limit is ${lim.stepMaxDb} dB.` };
    }
  }

  if (rule.kind === 'phantom' && lim.phantomLocked.length) {
    const headamp = Number(change.path.split('/')[2]);
    const chans = phantomChannels ? phantomChannels(headamp) : headamp < 32 ? [headamp + 1] : [];
    const locked = chans.filter(ch => lim.phantomLocked.includes(ch));
    if (locked.length) return { ok: false, reason: `48V is locked for channel ${locked.join(', ')} in the safety settings.` };
  }

  return {
    ok: true,
    type,
    kind: rule.kind,
    needsConfirm: lim.confirm.includes(rule.kind)
  };
}

/**
 * Check a whole plan. Changes that fail are moved to `refused` with the reason.
 * @param {Array} changes
 * @param {(console: string, path: string) => number|undefined} currentOf
 * @param {{serviceLock?: boolean, limitsOf?: (console: string) => object, phantomChannelsOf?: (console: string, headamp: number) => number[]}} opts
 */
export function checkPlan(changes, currentOf, { serviceLock = false, limitsOf, phantomChannelsOf } = {}) {
  const allowed = [];
  const refused = [];
  for (const c of changes) {
    const r = check(c, {
      current: currentOf(c.console, c.path),
      serviceLock,
      limits: limitsOf?.(c.console),
      phantomChannels: phantomChannelsOf ? h => phantomChannelsOf(c.console, h) : undefined
    });
    if (r.ok) allowed.push({ ...c, type: r.type, kind: r.kind, needsConfirm: r.needsConfirm });
    else refused.push({ ...c, reason: r.reason });
  }
  return { allowed, refused, needsConfirm: allowed.some(c => c.needsConfirm) };
}
