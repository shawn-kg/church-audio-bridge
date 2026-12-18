// The rules every console change is checked against before it can be applied.
// The setup builder (and later any AI model) can only propose; these rules decide.
//
// A change: { console: 'foh'|'mon', path, value, reason }
import { faderToDb, dbToFader } from '../x32/law.js';

const FADER_MAX_DB = 5; // channel and bus faders, and sends
const STEP_MAX_DB = 10; // raising a level more than this in one go is refused
const SILENT_DB = -60; // a level at or below this counts as off, so bringing it back isn't a "raise"

// Settings a change may touch, by address pattern. Anything else is refused.
const ALLOWED = [
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/on$/, type: 'i', kind: 'on', what: 'channel mute' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/fader$/, type: 'f', kind: 'fader', what: 'channel fader' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/(0[1-9]|1[0-6])\/on$/, type: 'i', kind: 'sendOn', what: 'send on/off' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/(0[1-9]|1[0-6])\/level$/, type: 'f', kind: 'send', what: 'send level' },
  { re: /^\/auxin\/0[1-8]\/mix\/on$/, type: 'i', kind: 'on', what: 'aux in mute' },
  { re: /^\/auxin\/0[1-8]\/mix\/fader$/, type: 'f', kind: 'fader', what: 'aux in fader' },
  { re: /^\/bus\/(0[1-9]|1[0-6])\/mix\/on$/, type: 'i', kind: 'on', what: 'bus mute' },
  { re: /^\/bus\/(0[1-9]|1[0-6])\/mix\/fader$/, type: 'f', kind: 'fader', what: 'bus fader' },
  // 48V on the FOH X32's local inputs. Only Troubleshoot proposes it, for inputs listed as needing it.
  // Mute groups: only Troubleshoot proposes these (turning one off unmutes everything in it).
  { re: /^\/config\/mute\/[1-6]$/, type: 'i', kind: 'muteGroup', what: 'mute group' },
  { re: /^\/headamp\/0([0-2]\d|3[01])\/phantom$/, type: 'i', kind: 'phantom', what: '48V phantom power' },
  // These need the audio-team override PIN.
  { re: /^\/dca\/[1-8]\/(on|fader)$/, type: null, kind: 'dca', what: 'DCA', override: true },
  { re: /^\/main\/st\/mix\/(on|fader)$/, type: null, kind: 'main', what: 'main L/R', override: true },
  { re: /^\/mtx\/0[1-6]\/mix\/(on|fader)$/, type: null, kind: 'matrix', what: 'matrix', override: true }
];

/** Which settings are small, everyday changes (allowed during a service with a second confirmation). */
const SMALL = new Set(['on', 'fader', 'sendOn', 'send']);

/**
 * Check one change.
 * @param {{console: string, path: string, value: number}} change
 * @param {{current?: number, serviceLock?: boolean}} ctx  current value on the console; whether the live-service lock is on
 * @returns {{ok: boolean, type?: string, reason?: string, needsOverride?: boolean}}
 */
export function check(change, { current, serviceLock = false } = {}) {
  if (change.console !== 'foh' && change.console !== 'mon') return { ok: false, reason: 'Unknown console.' };
  const rule = ALLOWED.find(r => r.re.test(change.path));
  if (!rule) return { ok: false, reason: `${change.path} isn't on the list of settings the bridge may change.` };
  const type = rule.type || (change.path.endsWith('/on') ? 'i' : 'f');
  const v = change.value;

  if (type === 'i') {
    if (v !== 0 && v !== 1) return { ok: false, reason: 'An on/off setting must be 0 or 1.' };
  } else {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return { ok: false, reason: 'A level must be between 0 and 1.' };
    const isMainOrMatrix = rule.kind === 'main' || rule.kind === 'matrix';
    const max = isMainOrMatrix ? dbToFader(0) : dbToFader(FADER_MAX_DB);
    if (v > max + 1e-6) return { ok: false, reason: `Above ${isMainOrMatrix ? '0' : `+${FADER_MAX_DB}`} dB, the limit for a ${rule.what}.` };
    if (current !== undefined && faderToDb(current) > SILENT_DB) {
      const rise = faderToDb(v) - faderToDb(current);
      if (rise > STEP_MAX_DB) return { ok: false, reason: `Raises the level by ${Math.round(rise)} dB at once; the limit is ${STEP_MAX_DB} dB.` };
    }
  }

  const needsOverride = !!rule.override || (serviceLock && !SMALL.has(rule.kind));
  return { ok: true, type, needsOverride };
}

/**
 * Check a whole plan. Changes that fail are moved to `refused` with the reason.
 * @param {Array} changes
 * @param {(console: string, path: string) => number|undefined} currentOf
 * @param {{serviceLock?: boolean}} opts
 */
export function checkPlan(changes, currentOf, { serviceLock = false } = {}) {
  const allowed = [];
  const refused = [];
  for (const c of changes) {
    const r = check(c, { current: currentOf(c.console, c.path), serviceLock });
    if (r.ok) allowed.push({ ...c, type: r.type, needsOverride: r.needsOverride });
    else refused.push({ ...c, reason: r.reason });
  }
  return { allowed, refused, needsOverride: allowed.some(c => c.needsOverride) };
}
