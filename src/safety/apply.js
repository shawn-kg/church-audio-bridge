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
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const pad = n => String(n).padStart(3, '0');
const sceneBase = n => `/-show/showfile/scene/${pad(n)}`;
// Names come back from some firmware padded with spaces or NULs: compare what's visible.
const text = v => String(v).replace(/[\s\0]+$/, '');
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.002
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
    if (same(got, want)) return got;
  }
  // The console's own change report may have come in meanwhile.
  const mirrored = client.get(path);
  return same(mirrored, want) ? mirrored : got;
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
    // Refuse up front if a console is missing, so a plan is never half-applied for that reason.
    for (const id of new Set(changes.map(c => c.console))) this._client(id);
    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}_${crypto.randomBytes(3).toString('hex')}`;
    const record = { id, time: new Date().toISOString(), title: meta.title, by: meta.by, undone: null, changes: [] };
    const results = [];
    for (const c0 of changes) {
      if (c0.action) {
        results.push(await this._scene(c0, record));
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
      results.push({ ...c, from, landed: same(got, c.value), readBack: got });
    }
    this._save(record);
    // Anything not confirmed is read again a little later, so the bridge's copy (and the page)
    // catches up even if the desk was slow to answer.
    for (const r of results) if (!r.landed && !r.action) this._recheck(r.console, r.path);
    return { undoId: id, results, landed: results.every(r => r.landed) };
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
      if (c.action) { results.push(await this._undoScene(c)); continue; }
      const client = this._client(c.console);
      if (c.from === undefined) { results.push({ ...c, status: 'skipped', why: 'Its earlier value was never read.' }); continue; }
      // Ask the desk what it holds now rather than trusting the bridge's copy: the X32 doesn't
      // report the bridge's own changes back, so after a read-back that went astray the copy can
      // still hold the old value, and Undo would wrongly think someone had changed it since.
      const asked = await client.readBack(c.path);
      const now = asked === undefined ? client.get(c.path) : asked;
      if (same(now, c.from)) { results.push({ ...c, status: 'already', why: 'It already had its earlier value.' }); continue; }
      if (!same(now, c.to)) { results.push({ ...c, status: 'skipped', why: 'It was changed again since, so it was left alone.' }); continue; }
      client.write(c.path, c.type, c.from);
      const got = await readUntil(client, c.path, c.from);
      const ok = same(got, c.from);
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
