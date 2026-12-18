// Scenes on each X32 (phase 4.6): listing them, and building the console commands to recall a
// scene or save the console's current state into one. They go into a plan like any other change,
// through the rules (src/safety/rules.js), the team PIN and read-back.
//
// - Recall (/load): replaces most of the console at once, so it always needs the tick box.
//   Undo puts back what the bridge mirrors and may change (mutes, faders, sends, names, colours),
//   not EQ, gain, dynamics or routing.
// - Save (/save) into an empty slot: a new scene.
// - Save over a scene: the plan first copies it (/copy) to an empty slot as a backup, then saves.
//   Undo copies the backup back.
// - Nothing in the bridge deletes a scene.
import { CONSOLE_LABEL } from './diagnose/path.js';

const three = n => String(n).padStart(3, '0');
const base = n => `/-show/showfile/scene/${three(n)}`;

/** The used scene slots on one console: [{slot, name, notes}], and which one the desk has selected. */
export function sceneList(c) {
  if (!c?.get) return { scenes: [], current: null, read: false };
  const scenes = [];
  let read = false;
  for (let n = 0; n < 100; n++) {
    const has = c.get(`${base(n)}/hasdata`);
    if (has !== undefined) read = true;
    if (has) scenes.push({ slot: n, name: c.get(`${base(n)}/name`) || `Scene ${n}`, notes: c.get(`${base(n)}/notes`) || '' });
  }
  const cur = c.get('/-show/prepos/current');
  return { scenes, current: Number.isInteger(cur) && cur >= 0 ? cur : null, read };
}

/** The highest empty slot not in `taken` (backups go at the top, out of the way of the team's own numbering). */
export function freeSlot(c, taken = new Set(), { from = 99, to = 0 } = {}) {
  for (let n = from; n >= to; n--) if (!taken.has(n) && c.get(`${base(n)}/hasdata`) === 0) return n;
  return null;
}

/** The lowest empty slot, for a new scene the team will see in their list. */
export function firstFreeSlot(c, taken = new Set()) {
  for (let n = 0; n < 100; n++) if (!taken.has(n) && c.get(`${base(n)}/hasdata`) === 0) return n;
  return null;
}

/**
 * Find scenes by slot number or by (part of) their name, on one console or both.
 * An exact name wins over names that only contain the words ("Sunday" over "Sunday Malayalam").
 */
export function findScenes(consoles, { console: only, slot, name } = {}) {
  const all = findAll(consoles, { console: only, slot, name });
  if (!name) return all;
  const q = String(name).toLowerCase().replace(/\bscenes?\b/g, ' ').replace(/\s+/g, ' ').trim();
  const exact = all.filter(s => s.name.toLowerCase().trim() === q);
  return exact.length ? exact : all;
}

function findAll(consoles, { console: only, slot, name } = {}) {
  const out = [];
  for (const cid of only ? [only] : ['foh', 'mon']) {
    const { scenes } = sceneList(consoles[cid]);
    for (const s of scenes) {
      if (slot !== undefined && s.slot !== slot) continue;
      if (name) {
        const words = String(name).toLowerCase().replace(/\bscene\b/g, '').split(/\s+/).filter(Boolean);
        const hay = `${s.name} ${s.notes}`.toLowerCase();
        if (!words.length || !words.every(w => hay.includes(w))) continue;
      }
      out.push({ console: cid, ...s });
    }
  }
  return out;
}

const shortDate = d => d.toISOString().slice(0, 10);

/**
 * Build the plan items for a scene request.
 * @param {object} c  the console client
 * @param {'foh'|'mon'} cid
 * @param {{action: 'recall'|'save', slot?: number, name?: string, note?: string, reason?: string}} rq
 * @param {{now?: Date, taken?: Set<number>}} [opts]  slots already used earlier in the same plan
 * @returns {{changes: Array, refused: Array, note?: string}}
 */
export function sceneChanges(c, cid, rq, { now = new Date(), taken = new Set() } = {}) {
  const label = CONSOLE_LABEL[cid];
  const Label = label[0].toUpperCase() + label.slice(1);
  const reason = rq.reason || 'Asked for';
  const no = why => ({ changes: [], refused: [{ console: cid, what: `${Label}: scene${rq.slot !== undefined ? ` ${rq.slot}` : ''}`, reason: why }] });
  if (!c?.get || c.get(`${base(0)}/hasdata`) === undefined) return no(`The ${label}'s scene list hasn't been read yet.`);
  const nameOf = n => c.get(`${base(n)}/name`) || `Scene ${n}`;

  if (rq.action === 'recall') {
    if (!Number.isInteger(rq.slot)) return no('Say which scene to recall.');
    if (!c.get(`${base(rq.slot)}/hasdata`)) return no(`Scene ${rq.slot} on the ${label} is empty.`);
    return {
      changes: [{ console: cid, action: 'sceneLoad', slot: rq.slot, what: `${Label}: recall scene ${rq.slot} "${nameOf(rq.slot)}" (replaces the console's current settings, apart from the scene's safes)`, reason }],
      refused: []
    };
  }

  if (rq.action === 'save') {
    const name = String(rq.name || '').trim();
    const note = String(rq.note || '').trim();
    let slot = rq.slot;
    if (slot === undefined) {
      slot = firstFreeSlot(c, taken);
      if (slot === null) return no(`The ${label} has no empty scene slot.`);
    }
    if (!Number.isInteger(slot) || slot < 0 || slot > 99) return no('Scene slots are 0 to 99.');
    const out = [];
    let backup = null;
    if (c.get(`${base(slot)}/hasdata`)) {
      // Overwriting: copy the old scene to an empty slot first, so it can be got back.
      backup = freeSlot(c, new Set([...taken, slot]));
      if (backup === null) return no(`Scene ${slot} can't be overwritten: there is no empty slot for its backup.`);
      out.push({ console: cid, action: 'sceneCopy', slot, to: backup, what: `${Label}: back up scene ${slot} "${nameOf(slot)}" to empty slot ${backup}`, reason: `A copy before scene ${slot} is overwritten` });
    }
    out.push({
      console: cid,
      action: 'sceneSave',
      slot,
      name: name || (backup !== null ? nameOf(slot) : ''),
      note: note || `Saved by the bridge ${shortDate(now)}`,
      what: `${Label}: save the console as it is now into scene ${slot} "${name || (backup !== null ? nameOf(slot) : '')}"${backup !== null ? ` (overwrites "${nameOf(slot)}"; the backup is in slot ${backup})` : ' (an empty slot)'}`,
      reason
    });
    return { changes: out, refused: [], note: backup !== null ? `Scene ${slot} is backed up to slot ${backup} first.` : undefined };
  }
  return no('Unknown scene request.');
}
