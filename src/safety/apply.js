// Applying an approved plan, and undoing it.
//
// Before writing, the current value of every touched setting is saved as an undo record.
// Each change is written, then read back from the console to confirm it landed.
// Undo writes the old values back, but skips any setting someone has changed since,
// so a fader moved on the desk afterwards is left alone.
//
// Scene steps (action items) are sent as /save, /load or /copy commands:
//   - a recall records every everyday setting (mutes, faders, sends, names, colours...) before
//     loading, re-reads the console, and records what changed, so Undo can put those back;
//     the rest of the scene (EQ, routing, effects...) can't be undone by the bridge;
//   - a save over an existing scene follows a copy of that scene to an empty slot, and Undo
//     copies the backup back; a save into an empty slot is left for a person to delete.
import { quantize } from '../x32/law.js';
import { recallUndoType } from './rules.js';
import { linkPath, prefPath, linkName, checkLink, LINK_PREFS } from '../link.js';
import { channelSettings, describe } from '../x32/params.js';
import { channelInput } from '../x32/patch.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const pad = n => String(n).padStart(3, '0');
const sceneBase = n => `/-show/showfile/scene/${pad(n)}`;
// Names come back from some firmware padded with spaces or NULs: compare what's visible.
const text = v => String(v).replace(/[\s\0]+$/, '');
// (A delay time has 5,000 steps, so it needs a closer look than a fader.)
const same = (a, b, path = '') => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < (path.endsWith('/delay/time') ? 1e-4 : 0.002)
  : typeof a === 'string' && typeof b === 'string' ? text(a) === text(b) : a === b);

/**
 * Read a setting back until it shows the value just sent. A real X32 can answer a query before it
 * has taken in the write just before it (names especially), and a reply can be lost on Wi-Fi, so
 * one read isn't enough: try three times over a few seconds.
 */
export async function readUntil(client, path, want, { tries = 3, gapMs = 300 } = {}) {
  let got;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise(r => setTimeout(r, gapMs * i));
    got = await client.readBack(path);
    if (same(got, want, path)) return got;
  }
  // The console's own change report may have come in meanwhile.
  const mirrored = client.get(path);
  return same(mirrored, want, path) ? mirrored : got;
}

// Exact, unlike same(): both sides of the comparison came from the desk.
const equal = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-5 : same(a, b));

/** Read many settings, 16 at a time, asking up to four times for any that don't answer. */
async function readMany(client, paths) {
  const got = new Map();
  for (let pass = 0; pass < 4; pass++) {
    const missing = paths.filter(p => !got.has(p));
    for (let i = 0; i < missing.length; i += 16) {
      await Promise.all(missing.slice(i, i + 16).map(async p => {
        const v = await client.readBack(p, client.linkTiming?.readMs ?? 1000);
        if (v !== undefined) got.set(p, v);
      }));
    }
    if (got.size === paths.length) break;
  }
  return got;
}

/** The settings of both channels of a pair, with each channel's preamp where this console owns it. */
function pairSettings(client, cid, odd) {
  const side = ch => {
    const list = channelSettings(ch).map(s => ({ ...s, ch }));
    const h = cid === 'foh' ? channelInput(client, ch).headamp : null;
    if (h != null) list.push({ path: `/headamp/${pad(h)}/gain`, type: 'f', group: 'hadly', ch }, { path: `/headamp/${pad(h)}/phantom`, type: 'i', group: 'other', watch: true, ch });
    return list;
  };
  return [side(odd), side(odd + 1)];
}

export class Applier {
  /**
   * @param {object} opts
   * @param {Map<string, import('../x32/client.js').X32Client>} opts.clients
   * @param {string} opts.dir  data folder
   */
  constructor({ clients, dir }) {
    this.clients = clients;
    this.dir = path.join(dir, 'undo');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _client(id) {
    const c = this.clients.get(id);
    if (!c || c.status !== 'online') throw new Error(`${c ? c.label : id} isn't connected, so nothing was changed.`);
    return c;
  }

  /**
   * Apply changes that already passed the rules.
   * @param {Array<{console: string, path: string, type: string, value: number, what?: string}>} changes
   * @param {{title: string, by: string}} meta
   */
  async apply(changes, meta) {
    // A Stream Deck button is pressed through Companion and can't be undone, so it leaves no undo record (History has it).
    if (changes.length === 1 && changes[0].action === 'deckPress') {
      const c = changes[0];
      if (!meta.press) throw new Error("Stream Deck buttons can't be pressed from here.");
      await meta.press(c.button);
      return { undoId: null, results: [{ ...c, what: c.done, landed: true, detail: 'Companion pressed it.' }], landed: true };
    }
    // Refuse up front if a console is missing, so a plan is never half-applied for that reason.
    for (const id of new Set(changes.map(c => c.console))) this._client(id);
    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}_${crypto.randomBytes(3).toString('hex')}`;
    const record = { id, time: new Date().toISOString(), title: meta.title, by: meta.by, undone: null, changes: [] };
    const results = [];
    for (const c0 of changes) {
      // A scene keeps whatever the desk holds: don't save one over changes that didn't land.
      if (['sceneSave', 'sceneCopy'].includes(c0.action) && results.some(r => r.console === c0.console && !r.action && !r.landed)) {
        results.push({ ...c0, landed: false, detail: "Left out: not every change before it was confirmed, so the scene wasn't saved. Check the desk, then save it." });
        continue;
      }
      if (c0.action) {
        results.push(c0.action === 'chLink' ? await this._link(c0, record) : await this._scene(c0, record));
        continue;
      }
      // Round to a step the console holds, so the read-back compares like with like.
      const c = c0.type === 'f' ? { ...c0, value: quantize(c0.path, c0.value) } : c0;
      const client = this._client(c.console);
      const from = client.get(c.path);
      record.changes.push({ console: c.console, path: c.path, type: c.type, from, to: c.value, what: c.what });
      this._save(record); // saved before each write, so undo works even if the bridge stops mid-plan
      client.write(c.path, c.type, c.value);
      const got = await readUntil(client, c.path, c.value);
      results.push({ ...c, from, landed: same(got, c.value, c.path), readBack: got });
    }
    this._save(record);
    // Anything not confirmed is read again a little later, so the bridge's copy (and the page)
    // catches up even if the desk was slow to answer.
    for (const r of results) if (!r.landed && !r.action) this._recheck(r.console, r.path);
    return { undoId: id, results, landed: results.every(r => r.landed) };
  }

  /** Link or unlink two channels. Linking saves both first; nothing is sent unless all of it was read. */
  async _link(c, record) {
    const client = this._client(c.console);
    const entry = { console: c.console, action: 'chLink', ch: c.ch, on: c.on, prefs: c.prefs, what: c.what };
    const p = linkPath(c.ch);
    const settle = () => new Promise(r => setTimeout(r, client.linkTiming?.settleMs ?? 500));
    if (!c.on) {
      record.changes.push(entry);
      this._save(record);
      client.write(p, 'i', 0);
      return { ...c, what: c.done ?? c.what, landed: (await readUntil(client, p, 0)) === 0, detail: 'Unlinked. Both channels keep their settings.' };
    }
    // The desk's answer now, not the bridge's copy: this decides what gets overwritten.
    const fresh = await readMany(client, LINK_PREFS.map(prefPath));
    if (LINK_PREFS.some(k => fresh.get(prefPath(k)) !== c.prefs[k])) throw new Error("The desk's link preferences aren't what the plan was made for. Nothing was changed. Ask again.");
    const [odd, even] = pairSettings(client, c.console, c.ch);
    const all = [...odd, ...even];
    const paths = [...new Set(all.map(s => s.path))];
    const before = await readMany(client, paths);
    const lost = paths.filter(x => !before.has(x));
    if (lost.length) throw new Error(`The bridge couldn't read ${lost.length} of the two channels' settings (${lost[0]}${lost.length > 1 ? ' and others' : ''}), so Undo couldn't have put them back. Nothing was changed.`);
    const ok = checkLink(c, x => client.get(x));
    if (!ok.ok) throw new Error(`${ok.reason} Nothing was changed.`);
    entry.saved = all.map(s => ({ path: s.path, type: s.type, ...(s.watch ? { watch: true } : {}), from: before.get(s.path) }));
    record.changes.push(entry);
    this._save(record);
    client.tagChanges('channels linked by the bridge', 10000);
    client.write(p, 'i', 1);
    const landed = (await readUntil(client, p, 1)) === 1;
    // Which settings the preferences say should match by now, side by side.
    const pairs = even.map(s => [odd.find(o => o.path.replace(/^\/(ch|headamp)\/\d+/, '$1') === s.path.replace(/^\/(ch|headamp)\/\d+/, '$1')), s])
      .filter(([o, s]) => o && c.prefs[s.group]);
    let after;
    let off;
    for (let i = 0; i < 3; i++) {
      await settle();
      after = await readMany(client, paths);
      off = pairs.filter(([o, s]) => !equal(after.get(o.path), after.get(s.path)));
      if (!off.length) break;
    }
    for (const s of entry.saved) s.to = after.get(s.path);
    this._save(record);
    const changed = entry.saved.filter(s => !equal(s.from, s.to)).length;
    const name = ch => linkName(x => client.get(x), ch);
    const count = `${changed} setting${changed === 1 ? '' : 's'} changed`;
    const detail = off.length
      ? `Linked, but the two channels don't match: ${[...new Set(off.map(([, s]) => describe(s.path, x => client.get(x))))].slice(0, 4).join(', ')}${off.length > 4 ? ' and more' : ''}. ${count}. Check them at the desk, or Undo.`
      : `Linked. ${pairs.length ? `${name(c.ch + 1)} now matches ${name(c.ch)}` : 'Nothing was copied'}: ${count}.`;
    return { ...c, what: c.done ?? c.what, landed, detail, ...(off.length ? { mismatch: true } : {}) };
  }

  /** Undo a link: unlink, then put back what it changed. Undo an unlink: link again. */
  async _undoLink(c) {
    const client = this._client(c.console);
    const p = linkPath(c.ch);
    const get = x => client.get(x);
    const line = (status, why) => ({ console: c.console, path: p, what: describe(p, get), status, ...(why ? { why } : {}) });
    const want = c.on ? 0 : 1;
    const now = await client.readBack(p);
    if (!c.on && now !== want) {
      await readMany(client, LINK_PREFS.map(prefPath));
      const ok = checkLink({ console: c.console, ch: c.ch, on: 1, prefs: Object.fromEntries(LINK_PREFS.map(k => [k, get(prefPath(k))])) }, get);
      if (!ok.ok) return [line('failed', ok.reason)];
    }
    if (now !== want) {
      client.tagChanges('channel link undone by the bridge', 10000);
      client.write(p, 'i', want);
      // Still linked, every value put back would land on both channels: stop here.
      if ((await readUntil(client, p, want)) !== want) return [line('failed', `The desk didn't confirm that channels ${c.ch} and ${c.ch + 1} are ${want ? 'linked' : 'unlinked'}.`)];
    }
    const out = [line(now === want ? 'already' : 'restored')];
    if (!c.on) return out;
    const mine = new Set([...channelSettings(c.ch), ...channelSettings(c.ch + 1)].map(s => s.path));
    const saved = c.saved.filter(s => mine.has(s.path) || /^\/headamp\/\d{3}\/(gain|phantom)$/.test(s.path));
    const held = await readMany(client, saved.map(s => s.path));
    const left = [];
    for (const s of saved) {
      const v = held.get(s.path);
      const item = { console: c.console, path: s.path, what: describe(s.path, get) };
      if (v !== undefined && equal(v, s.from)) { if (!equal(s.from, s.to)) out.push({ ...item, status: 'already' }); continue; }
      if (v === undefined) { out.push({ ...item, status: 'failed' }); continue; }
      if (s.watch) { left.push(`${item.what} (never changed by the bridge)`); out.push({ ...item, status: 'skipped' }); continue; }
      if (!equal(v, s.to)) { left.push(item.what); out.push({ ...item, status: 'skipped' }); continue; }
      client.write(s.path, s.type, s.from);
      out.push({ ...item, status: equal(await readUntil(client, s.path, s.from), s.from) ? 'restored' : 'failed' });
    }
    if (left.length) out.push({ console: c.console, action: 'chLink', status: 'kept', why: `Not as it was before the link, and left alone: ${[...new Set(left)].join(', ')}.` });
    return out;
  }

  /** What a person has to agree to before this Undo, beyond the PIN: undoing an unlink links again. */
  undoNeeds(id) {
    const c = this.load(id).changes.find(x => x.action === 'chLink' && !x.on);
    return c ? `Undo will link channels ${c.ch} and ${c.ch + 1} again, and channel ${c.ch + 1}'s settings will be replaced to match channel ${c.ch}.` : null;
  }

  async _scene(c, record) {
    const client = this._client(c.console);
    if (c.action === 'sceneLoad') {
      const before = new Map();
      for (const p of client.params.keys()) if (recallUndoType(c.console, p)) before.set(p, client.get(p));
      const entry = { console: c.console, action: 'sceneLoad', slot: c.slot, what: c.what };
      record.changes.push(entry);
      this._save(record);
      const ok = await client.command('/load', [{ type: 's', value: 'scene' }, { type: 'i', value: c.slot }], { tag: `scene ${c.slot} recalled by the bridge` });
      await client.resync(`scene ${c.slot} recalled by the bridge`);
      let moved = 0;
      for (const [p, from] of before) {
        const to = client.get(p);
        if (from === undefined || same(from, to)) continue;
        record.changes.push({ console: c.console, path: p, type: recallUndoType(c.console, p), from, to, what: `${p} (by the scene recall)` });
        moved++;
      }
      entry.moved = moved;
      this._save(record);
      return { ...c, landed: ok === true && client.get('/-show/prepos/current') === c.slot, moved };
    }
    if (c.action === 'sceneCopy') {
      record.changes.push({ console: c.console, action: 'sceneCopy', slot: c.slot, to: c.to, what: c.what });
      this._save(record);
      const ok = await client.command('/copy', [{ type: 's', value: 'scene' }, { type: 'i', value: c.slot }, { type: 'i', value: c.to }]);
      const has = await client.readBack(`${sceneBase(c.to)}/hasdata`);
      if (ok !== true || has !== 1) throw new Error(`The backup of scene ${c.slot} to slot ${c.to} didn't land, so the scene was not overwritten and the rest of the plan was stopped.`);
      await client.readBack(`${sceneBase(c.to)}/name`);
      return { ...c, landed: true };
    }
    if (c.action === 'sceneSave') {
      const backup = record.changes.find(x => x.action === 'sceneCopy' && x.console === c.console && x.slot === c.slot);
      const entry = { console: c.console, action: 'sceneSave', slot: c.slot, name: c.name, backup: backup ? backup.to : null, what: c.what };
      record.changes.push(entry);
      this._save(record);
      const ok = await client.command('/save', [{ type: 's', value: 'scene' }, { type: 'i', value: c.slot }, { type: 's', value: c.name }, { type: 's', value: c.note ?? '' }]);
      const name = await client.readBack(`${sceneBase(c.slot)}/name`);
      await client.readBack(`${sceneBase(c.slot)}/notes`);
      const has = await client.readBack(`${sceneBase(c.slot)}/hasdata`);
      return { ...c, landed: ok === true && has === 1 && name === c.name };
    }
    throw new Error('Unknown scene step.');
  }

  async _undoScene(c) {
    if (c.action === 'sceneLoad') return { ...c, status: 'skipped', why: `The rest of scene ${c.slot} (EQ, routing, effects and so on) can't be undone by the bridge; recall another scene at the desk if needed.` };
    if (c.action === 'sceneCopy') return { ...c, status: 'kept', why: `The backup stays in slot ${c.to}.` };
    if (c.backup == null) return { ...c, status: 'skipped', why: `The new scene stays in slot ${c.slot}; delete it at the desk if it isn't wanted.` };
    const client = this._client(c.console);
    if (client.get(`${sceneBase(c.slot)}/name`) !== c.name) return { ...c, status: 'skipped', why: `Scene ${c.slot} was changed again since, so it was left alone. The old scene is still in slot ${c.backup}.` };
    const ok = await client.command('/copy', [{ type: 's', value: 'scene' }, { type: 'i', value: c.backup }, { type: 'i', value: c.slot }]);
    await client.readBack(`${sceneBase(c.slot)}/name`);
    return { ...c, status: ok === true ? 'restored' : 'failed', why: ok === true ? `Scene ${c.slot} was put back from the backup in slot ${c.backup} (the backup stays too).` : undefined };
  }

  /** Undo an applied plan. */
  async undo(id, by) {
    const record = this.load(id);
    if (record.undone) throw new Error('That change was already undone.');
    const results = [];
    for (const c of [...record.changes].reverse()) {
      if (c.action === 'chLink') { results.push(...await this._undoLink(c)); continue; }
      if (c.action) { results.push(await this._undoScene(c)); continue; }
      const client = this._client(c.console);
      if (c.from === undefined) { results.push({ ...c, status: 'skipped', why: 'Its earlier value was never read.' }); continue; }
      // Ask the desk what it holds now rather than trusting the bridge's copy: the X32 doesn't
      // report the bridge's own changes back, so after a read-back that went astray the copy can
      // still hold the old value, and Undo would wrongly think someone had changed it since.
      const asked = await client.readBack(c.path);
      const now = asked === undefined ? client.get(c.path) : asked;
      if (same(now, c.from, c.path)) { results.push({ ...c, status: 'already', why: 'It already had its earlier value.' }); continue; }
      if (!same(now, c.to, c.path)) { results.push({ ...c, status: 'skipped', why: 'It was changed again since, so it was left alone.' }); continue; }
      client.write(c.path, c.type, c.from);
      const got = await readUntil(client, c.path, c.from);
      const ok = same(got, c.from, c.path);
      if (!ok) this._recheck(c.console, c.path);
      results.push({ ...c, status: ok ? 'restored' : 'failed' });
    }
    const count = k => results.filter(r => !r.action && r.status === k).length;
    const tally = { restored: count('restored'), already: count('already'), skipped: count('skipped'), failed: count('failed') };
    // Only marked undone when nothing failed, so a failed undo can be tried again.
    if (!tally.failed) {
      record.undone = { time: new Date().toISOString(), by, ...tally };
      this._save(record);
    }
    return { results, ...tally, undone: !tally.failed };
  }

  _recheck(cid, p) {
    for (const ms of [3000, 8000]) {
      const t = setTimeout(() => { const c = this.clients.get(cid); if (c?.status === 'online') c.readBack(p).catch?.(() => {}); }, ms);
      t.unref?.();
    }
  }

  load(id) {
    return JSON.parse(fs.readFileSync(path.join(this.dir, `${path.basename(id)}.json`), 'utf8'));
  }

  /** The most recent applied plans, newest first. */
  recent(limit = 20) {
    return fs.readdirSync(this.dir).filter(f => f.endsWith('.json')).sort().reverse().slice(0, limit)
      .map(f => {
        const r = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        return { id: r.id, time: r.time, title: r.title, by: r.by, changes: r.changes.length, undone: r.undone };
      });
  }

  _save(record) {
    fs.writeFileSync(path.join(this.dir, `${record.id}.json`), JSON.stringify(record, null, 1));
  }
}
