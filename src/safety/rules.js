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
import { checkLink, linkPath } from '../link.js';
import { PROCESSING, processingAt, dbMove, LOUDER, MAX_DB, SERVICE_GAIN_DB } from '../x32/processing.js';
import { routingAt, linkFault, linkCarriesOutput } from '../x32/routing.js';
import { CATALOGUE } from '../x32/catalogue.js';
import { BUTTONS } from '../companion.js';

const SILENT_DB = -60; // a level at or below this counts as off, so bringing it back isn't a "raise"

// Everyday settings a change may touch, by address pattern. Gain, EQ, gate and compressor have
// their own check (checkProcessing), and so does the patch (checkRouting). Anything else is refused.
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
  { re: /^\/mtx\/0[1-6]\/mix\/(on|fader)$/, type: null, kind: 'matrix', what: 'matrix' },
  // Names (12 characters at most) and scribble-strip colours (0–15). A name lives in the scene:
  // it lasts until another scene is recalled, unless the scene is saved again.
  { re: /^\/(ch\/(0[1-9]|[12]\d|3[0-2])|auxin\/0[1-8]|bus\/(0[1-9]|1[0-6])|mtx\/0[1-6]|main\/st|dca\/[1-8])\/config\/name$/, type: 's', kind: 'name', what: 'name' },
  { re: /^\/(ch\/(0[1-9]|[12]\d|3[0-2])|auxin\/0[1-8]|bus\/(0[1-9]|1[0-6])|mtx\/0[1-6]|main\/st|dca\/[1-8])\/config\/color$/, type: 'i', kind: 'color', what: 'colour' }
];

/** A name the X32 can show: 12 characters at most, plain letters, digits, spaces and punctuation. */
export const NAME_OK = /^[\x20-\x7e]{0,12}$/;
/** Scene names and notes on the X32 (kept short so they fit the desk's scene list). */
export const SCENE_NAME_OK = /^[\x20-\x7e]{1,24}$/;
export const SCENE_NOTE_OK = /^[\x20-\x7e]{0,48}$/;

/**
 * Scene commands: recall (load), save the console's current state into a slot, and copy a slot
 * to another (the backup before an overwrite). Nothing in the bridge deletes a scene.
 *   { console, action: 'sceneLoad', slot }
 *   { console, action: 'sceneSave', slot, name, note }
 *   { console, action: 'sceneCopy', slot, to }
 * `sceneHas(slot)` says whether a slot holds a scene; `backedUp` lists slots copied earlier in the plan.
 */
function checkScene(c, { sceneHas, backedUp = new Set(), limits }) {
  const slotOk = n => Number.isInteger(n) && n >= 0 && n <= 99;
  if (!slotOk(c.slot)) return { ok: false, reason: 'Scene slots are 0 to 99.' };
  const has = sceneHas ? sceneHas(c.slot) : undefined;
  if (has === undefined) return { ok: false, reason: "The console's scene list hasn't been read yet." };
  if (c.action === 'sceneLoad') {
    if (!has) return { ok: false, reason: `Scene ${c.slot} is empty.` };
    // Recalling replaces most of the console at once, and Undo can only put back part of it:
    // it always needs the tick box, inside or outside the service.
    return { ok: true, kind: 'sceneLoad', needsConfirm: true, confirmText: 'recalls a whole scene' };
  }
  if (c.action === 'sceneCopy') {
    if (!slotOk(c.to)) return { ok: false, reason: 'Scene slots are 0 to 99.' };
    if (!has) return { ok: false, reason: `Scene ${c.slot} is empty, so there is nothing to back up.` };
    if (sceneHas(c.to) !== 0 && sceneHas(c.to) !== false) return { ok: false, reason: `Scene ${c.to} isn't empty; a backup only goes into an empty slot.` };
    return { ok: true, kind: 'sceneCopy', needsConfirm: limits.confirm.includes('sceneSave') };
  }
  if (c.action === 'sceneSave') {
    if (!SCENE_NAME_OK.test(String(c.name ?? ''))) return { ok: false, reason: 'A scene needs a name of 1 to 24 plain characters.' };
    if (!SCENE_NOTE_OK.test(String(c.note ?? ''))) return { ok: false, reason: 'Scene notes are at most 48 plain characters.' };
    // Overwriting a scene is only allowed when the same plan copied it to a backup slot first.
    if (has && !backedUp.has(c.slot)) return { ok: false, reason: `Scene ${c.slot} already holds a scene, and it wasn't backed up first.` };
    return { ok: true, kind: 'sceneSave', needsConfirm: !!has || limits.confirm.includes('sceneSave'), confirmText: has ? 'overwrites a scene (a backup is made first)' : undefined };
  }
  return { ok: false, reason: 'Unknown scene action.' };
}

/**
 * Settings Undo may put back after a scene recall: the same everyday settings a plan may change
 * (mutes, faders, sends, DCAs, main, matrices, mute groups, names, colours), never 48V and
 * never the monitor X32's channel 7. Returns the OSC type, or null.
 */
export function recallUndoType(cid, path) {
  if (cid === 'mon' && /^\/ch\/07\//.test(path)) return null;
  const rule = ALLOWED.find(r => r.re.test(path));
  if (!rule || rule.kind === 'phantom') return null;
  return rule.type || (/\/fader$/.test(path) ? 'f' : 'i');
}

/**
 * Preamp gain, trim, low cut, EQ, gate and compressor. Nothing moves more than 6 dB in one plan;
 * gain and trim always need the tick, and move at most 3 dB while the service lock is on.
 */
function checkProcessing(change, s, { current, serviceLock, lim }) {
  const no = reason => ({ ok: false, reason });
  const { def, id } = s;
  const v = change.value;
  if (s.headamp !== undefined && change.console !== 'foh') return no('Preamp gain belongs to the FOH X32: change it there.');
  if (current === undefined) return no("Its value now hasn't been read from the desk yet.");
  if (def.choices ? !Number.isInteger(v) || v < 0 || v >= def.choices.length : typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return no(`That isn't a value the X32 has for ${def.what.replace('#', s.band)}.`);
  const gain = def.group === 'gain';
  const move = dbMove(def, current, v);
  const most = Math.min(lim.stepMaxDb, gain && serviceLock ? SERVICE_GAIN_DB : MAX_DB);
  if (move !== null && Math.abs(move) > most + 1e-4) return no(`Moves it ${Math.round(Math.abs(move) * 10) / 10} dB; the most in one plan is ${most} dB${gain && serviceLock && most === SERVICE_GAIN_DB ? ' while the service is on' : ''}.`);
  return {
    ok: true,
    type: def.type,
    kind: def.group,
    needsConfirm: gain || lim.confirm.includes(def.group),
    ...(gain ? { confirmText: id === 'gain' ? 'changes a preamp, which the room, the livestream and the in-ears all share' : "changes a channel's trim, which everything after it hears" } : {})
  };
}

/** Why a fader or send level is too high, or goes up too far at once; null when it's fine. */
function levelFault(v, current, topDb, lim, what) {
  if (v > dbToFader(topDb) + 1e-6) return `Above ${topDb > 0 ? '+' : ''}${topDb} dB, the limit for a ${what} on this console.`;
  if (current === undefined || faderToDb(current) <= SILENT_DB) return null;
  const rise = faderToDb(v) - faderToDb(current);
  return rise > lim.stepMaxDb + 1e-6 ? `Raises the level by ${Math.round(rise)} dB at once; the limit is ${lim.stepMaxDb} dB.` : null;
}

/** Anything else in the catalogue (src/x32/catalogue.js), by its scale and risk level. */
function checkListed(change, e, { current, serviceLock, lim, get }) {
  const no = reason => ({ ok: false, reason });
  const { def } = e;
  const v = change.value;
  const gain = def.group === 'gain';
  if (e.level === 'confirm' && serviceLock) return no("This isn't changed while the service is on.");
  if (current === undefined) return no("Its value now hasn't been read from the desk yet.");
  const top = def.choices ? def.choices.length : def.mask ? 1 << def.mask : def.count;
  if (def.type === 's') { if (typeof v !== 'string' || !NAME_OK.test(v)) return no('A name is at most 12 plain characters (letters, digits, spaces, punctuation).'); }
  else if (top ? !Number.isInteger(v) || v < 0 || v >= top : typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return no(`That isn't a value the X32 has for ${def.what}.`);
  if (def.level) {
    const fault = levelFault(v, current, e.kind === 'main' ? lim.mainMaxDb : lim.faderMaxDb, lim, def.what);
    if (fault) return no(fault);
  }
  const move = def.dec ? dbMove(def, current, v) : null;
  const most = Math.min(lim.stepMaxDb, gain && serviceLock ? SERVICE_GAIN_DB : MAX_DB);
  if (move !== null && Math.abs(move) > most + 1e-4) return no(`Moves it ${Math.round(Math.abs(move) * 10) / 10} dB; the most in one plan is ${most} dB${gain && serviceLock && most === SERVICE_GAIN_DB ? ' while the service is on' : ''}.`);
  // An output's delay also reaches the other desk when the output travels on the link.
  if (e.strip === 'out' && change.console === 'foh') {
    const fault = linkCarriesOutput(get || (() => undefined), e.n);
    if (fault) return no(fault);
  }
  // Make-up gain on a whole mix makes everything in it louder.
  const loud = e.setting === 'comp_makeup' && move > 0;
  const tick = e.level === 'confirm' || gain || loud;
  return {
    ok: true,
    type: def.type,
    kind: def.group ?? (e.kind.startsWith('c:') ? 'other' : e.kind),
    needsConfirm: tick || lim.confirm.includes(def.group ?? e.kind),
    ...(tick ? { confirmText: loud ? 'makes a whole mix louder' : gain ? "changes an aux in's trim, which everything after it hears" : `changes ${e.strip === 'out' ? 'an output' : 'what controls or feeds a strip'}${e.note ? `: ${e.note}` : ''}` } : {})
  };
}

/**
 * The patch: inputs, outputs, tap points and what goes to main L/R. Always with the tick, never while
 * the service lock is on, and never the link between the desks (linkFault).
 */
function checkRouting(change, r, { current, serviceLock, get }) {
  const no = reason => ({ ok: false, reason });
  if (serviceLock) return no("Routing isn't changed while the service is on.");
  if (current === undefined) return no("Its value now hasn't been read from the desk yet.");
  if (!Number.isInteger(change.value) || change.value < 0 || change.value >= r.values.length) return no("That isn't a value the X32 has for this patch point.");
  const fault = linkFault(change.console, get || (() => undefined), change.path, change.value);
  if (fault) return no(fault);
  return { ok: true, type: 'i', kind: 'routing', needsConfirm: true, confirmText: 'changes the routing, which can silence or swap channels and outputs: turn the speakers down first' };
}

/**
 * Check one change.
 * @param {{console: string, path: string, value: number}} change
 * @param {object} ctx
 * @param {number} [ctx.current]          current value on the console
 * @param {boolean} [ctx.serviceLock]     whether the live-service lock is on
 * @param {object} [ctx.limits]           the console's limits (safety/limits.js); built-in ceilings if left out
 * @param {(headamp: number) => number[]} [ctx.phantomChannels]  channels a preamp feeds, from the patch
 * @param {(path: string) => any} [ctx.planned]  reads the console as it will be after the plan's earlier changes
 * @returns {{ok: boolean, type?: string, kind?: string, reason?: string, needsConfirm?: boolean}}
 */
export function check(change, { current, serviceLock = false, limits, phantomChannels, sceneHas, backedUp, get, planned } = {}) {
  if (change.console !== 'foh' && change.console !== 'mon') return { ok: false, reason: 'Unknown console.' };
  const lim = limits || limitsFor(undefined, change.console);
  if (change.action === 'chLink') return checkLink(change, get || (() => undefined));
  // A Stream Deck button does whatever Companion has on it: no read-back, no undo, so always the tick.
  if (change.action === 'deckPress') {
    if (!Object.hasOwn(BUTTONS, String(change.button)) || change.console !== BUTTONS[change.button].consoles[0]) return { ok: false, reason: 'Unknown Stream Deck button.' };
    return { ok: true, kind: 'deckPress', needsConfirm: true, confirmText: `presses "${BUTTONS[change.button].label}" on the Stream Deck, which the bridge can't undo` };
  }
  if (change.action) return checkScene(change, { sceneHas, backedUp, limits: lim });
  // The monitor X32's channel 7 is the booth talkback: nothing in the bridge changes it.
  if (change.console === 'mon' && /^\/ch\/07\//.test(change.path)) return { ok: false, reason: "The monitor X32's channel 7 is the booth talkback; the bridge never changes it." };
  if (change.console === 'mon' && /^\/ch\/08\//.test(change.path) && get?.(linkPath(7)) === 1) return { ok: false, reason: "On the monitor X32, channel 8 is linked with channel 7, the booth talkback, so changing it would move both. Unlink them at the desk first." };
  const proc = processingAt(change.path);
  if (proc) return checkProcessing(change, proc, { current, serviceLock, lim });
  const route = routingAt(change.path);
  if (route) return checkRouting(change, route, { current, serviceLock, get: planned || get });
  const listed = CATALOGUE.get(change.path);
  if (listed) return checkListed(change, listed, { current, serviceLock, lim, get: planned || get });
  const rule = ALLOWED.find(r => r.re.test(change.path));
  if (!rule) return { ok: false, reason: `${change.path} isn't on the list of settings the bridge may change.` };
  const type = rule.type || (change.path.endsWith('/on') ? 'i' : 'f');
  const v = change.value;

  if (rule.kind === 'name') {
    if (typeof v !== 'string' || !NAME_OK.test(v)) return { ok: false, reason: 'A name is at most 12 plain characters (letters, digits, spaces, punctuation).' };
  } else if (rule.kind === 'color') {
    if (!Number.isInteger(v) || v < 0 || v > 15) return { ok: false, reason: 'A colour is one of the X32\'s 16 (0 to 15).' };
  } else if (type === 'i') {
    if (v !== 0 && v !== 1) return { ok: false, reason: 'An on/off setting must be 0 or 1.' };
  } else {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return { ok: false, reason: 'A level must be between 0 and 1.' };
    const fault = levelFault(v, current, rule.kind === 'main' || rule.kind === 'matrix' ? lim.mainMaxDb : lim.faderMaxDb, lim, rule.what);
    if (fault) return { ok: false, reason: fault };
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
 * How much louder one change makes its channel or mix, in dB, with what it counts towards. Gain, trim and
 * make-up gain count as they move; switching a compressor on brings in all the make-up gain it has stored.
 * Null when the change isn't one of those; db is null when it can't be known.
 */
function louderBy(c, current, planned, phantomChannelsOf) {
  const proc = processingAt(c.path);
  const e = proc ? null : CATALOGUE.get(c.path);
  const id = proc?.id ?? e?.setting;
  const def = proc?.def ?? e?.def;
  if (!LOUDER.has(id) && id !== 'comp') return null;
  const keys = e ? [e.target] : proc.ch ? [proc.ch] : phantomChannelsOf?.(c.console, proc.headamp) ?? [proc.headamp + 1];
  const on = c.path.replace(/\/dyn\/\w+$/, '/dyn/on');
  if (id === 'comp') {
    if (c.value !== 1 || current(c.path) === 1) return null;
    const stored = planned(c.path.replace(/on$/, 'mgain'));
    return { keys, mix: !!e, stored: true, db: stored === undefined ? null : PROCESSING.comp_makeup.dec(stored) };
  }
  // Make-up gain on a compressor that is off isn't heard until it's switched on, and is counted then.
  if (id === 'comp_makeup' && planned(on) === 0) return null;
  return { keys, mix: !!e, db: Math.max(0, dbMove(def, current(c.path), c.value)) };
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
  // Scene slots as the plan goes along: a backup fills its slot, a save fills its slot.
  const filled = new Map();
  const backedUp = { foh: new Set(), mon: new Set() };
  const sceneHas = cid => n => filled.has(`${cid}|${n}`) ? 1 : currentOf(cid, `/-show/showfile/scene/${String(n).padStart(3, '0')}/hasdata`);
  const louder = new Map(); // "foh|13" -> dB added so far by gain, trim and make-up gain together
  const noPatch = new Set(); // consoles with a refused patch change: no scene is saved there
  const edits = new Map(); // "foh|/path" -> value set earlier in the plan
  for (const c of changes) {
    // The desk copies settings by itself when it links, so a link can't share a plan with changes it might overwrite.
    if (c.action === 'chLink' && changes.length > 1) { refused.push({ ...c, reason: 'Linking channels has to be a plan on its own.' }); continue; }
    if (c.action === 'deckPress' && changes.length > 1) { refused.push({ ...c, reason: 'A Stream Deck button has to be a plan on its own.' }); continue; }
    if (['sceneSave', 'sceneCopy'].includes(c.action) && noPatch.has(c.console)) { refused.push({ ...c, reason: "Some of the routing was refused, so the scene isn't saved." }); continue; }
    const r = check(c, {
      get: p => currentOf(c.console, p),
      planned: p => (edits.has(`${c.console}|${p}`) ? edits.get(`${c.console}|${p}`) : currentOf(c.console, p)),
      current: c.path ? currentOf(c.console, c.path) : undefined,
      serviceLock,
      limits: limitsOf?.(c.console),
      phantomChannels: phantomChannelsOf ? h => phantomChannelsOf(c.console, h) : undefined,
      sceneHas: c.action ? sceneHas(c.console) : undefined,
      backedUp: backedUp[c.console]
    });
    const up = r.ok && c.path ? louderBy(c, p => currentOf(c.console, p), p => (edits.has(`${c.console}|${p}`) ? edits.get(`${c.console}|${p}`) : currentOf(c.console, p)), phantomChannelsOf) : null;
    if (up) {
      const most = MAX_DB;
      const together = serviceLock ? SERVICE_GAIN_DB : MAX_DB;
      const sofar = key => louder.get(`${c.console}|${key}`) ?? 0;
      if (up.db === null) { refused.push({ ...c, reason: "Its make-up gain hasn't been read from the desk yet, so switching it on could be much louder." }); continue; }
      if (up.db > most + 1e-4 && up.stored) { refused.push({ ...c, reason: `It has ${Math.round(up.db * 10) / 10} dB of make-up gain stored, so switching it on could raise the level by that much; the most in one plan is ${most} dB. Turn the make-up gain down first.` }); continue; }
      if (up.db > 0 && up.keys.some(k => sofar(k) > 0 && sofar(k) + up.db > together + 1e-4)) { refused.push({ ...c, reason: `With the other gain changes in this plan, the ${up.mix ? 'mix' : 'channel'} would go up more than ${together} dB.` }); continue; }
      for (const k of up.keys) louder.set(`${c.console}|${k}`, sofar(k) + up.db);
      if (up.db > 0 && up.stored) { r.needsConfirm = true; r.confirmText = `switches on a compressor that adds ${Math.round(up.db * 10) / 10} dB of make-up gain`; }
    }
    if (r.ok) {
      if (c.path) edits.set(`${c.console}|${c.path}`, c.value);
      allowed.push({ ...c, type: r.type, kind: r.kind, needsConfirm: r.needsConfirm, ...(r.confirmText ? { confirmText: r.confirmText } : {}) });
      if (c.action === 'sceneCopy') { filled.set(`${c.console}|${c.to}`, true); backedUp[c.console].add(c.slot); }
      if (c.action === 'sceneSave') filled.set(`${c.console}|${c.slot}`, true);
    } else {
      if (c.path && routingAt(c.path)) noPatch.add(c.console);
      refused.push({ ...c, reason: r.reason });
    }
  }
  // Settings that only make sense together (a gate and its threshold) go in together or not at all.
  const unitOf = c => (c.unit ? `${c.console}|${c.unit}` : null);
  const broken = new Set(refused.map(unitOf).filter(Boolean));
  if (broken.size && allowed.some(c => broken.has(unitOf(c)))) {
    const again = checkPlan(changes.filter(c => !broken.has(unitOf(c))), currentOf, { serviceLock, limitsOf, phantomChannelsOf });
    const left = allowed.filter(c => broken.has(unitOf(c))).map(c => ({ ...c, reason: `Left out with the rest of ${c.unit}: part of it was refused, and half of it could silence the channel or make it jump.` }));
    return { ...again, refused: [...refused.filter(c => broken.has(unitOf(c))), ...left, ...again.refused] };
  }
  return { allowed, refused, needsConfirm: allowed.some(c => c.needsConfirm) };
}
