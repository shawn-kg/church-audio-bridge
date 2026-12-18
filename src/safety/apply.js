// Applying an approved plan, and undoing it.
//
// Before writing, the current value of every touched setting is saved as an undo record.
// Each change is written, then read back from the console to confirm it landed.
// Undo writes the old values back, but skips any setting someone has changed since,
// so a fader moved on the desk afterwards is left alone.
import { quantize } from '../x32/law.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.002 : a === b);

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
      // Round to a step the console holds, so the read-back compares like with like.
      const c = c0.type === 'f' ? { ...c0, value: quantize(c0.path, c0.value) } : c0;
      const client = this._client(c.console);
      const from = client.get(c.path);
      record.changes.push({ console: c.console, path: c.path, type: c.type, from, to: c.value, what: c.what });
      this._save(record); // saved before each write, so undo works even if the bridge stops mid-plan
      client.write(c.path, c.type, c.value);
      const got = await client.readBack(c.path);
      results.push({ ...c, from, landed: same(got, c.value), readBack: got });
    }
    return { undoId: id, results, landed: results.every(r => r.landed) };
  }

  /** Undo an applied plan. */
  async undo(id, by) {
    const record = this.load(id);
    if (record.undone) throw new Error('That change was already undone.');
    const results = [];
    for (const c of [...record.changes].reverse()) {
      const client = this._client(c.console);
      const now = client.get(c.path);
      if (c.from === undefined) { results.push({ ...c, status: 'skipped', why: 'Its earlier value was never read.' }); continue; }
      if (!same(now, c.to)) { results.push({ ...c, status: 'skipped', why: 'It was changed again since, so it was left alone.' }); continue; }
      client.write(c.path, c.type, c.from);
      const got = await client.readBack(c.path);
      results.push({ ...c, status: same(got, c.from) ? 'restored' : 'failed' });
    }
    record.undone = { time: new Date().toISOString(), by };
    this._save(record);
    return { results };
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
