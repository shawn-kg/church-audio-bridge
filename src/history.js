// Change history, snapshots and weekly summaries, stored as plain files on the Mac mini.
//
//   data/history/2026-12.jsonl     one line per change
//   data/snapshots/<time>_<reason>.json
//   data/summaries/2026-12-20.md
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { describe, formatValue, categoryOf, mirroredParams } from './x32/params.js';
import { CATALOGUE } from './x32/catalogue.js';

const KIND = new Map(mirroredParams({ headamps: true }).map(p => [p.path, p.kind]));
const kindOf = p => KIND.get(p) || CATALOGUE.get(p)?.kind || 'other';

export class History extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string} opts.dir             data folder
   * @param {number} [opts.settleMs]      a setting must sit still this long before its change is logged
   */
  constructor({ dir, settleMs = 2000 }) {
    super();
    this.dir = dir;
    this.settleMs = settleMs;
    this.pending = new Map(); // "console|path" -> { change, timer }
    for (const sub of ['history', 'snapshots', 'summaries']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }

  /**
   * Record a change from a console. A fader being dragged sends many small changes; they are
   * merged into one entry (first "from", last "to") once the fader has been still for settleMs.
   */
  record(change, lookup) {
    const key = `${change.console}|${change.path}`;
    const p = this.pending.get(key);
    if (p) {
      clearTimeout(p.timer);
      p.change.to = change.to;
      p.change.at = change.at;
    } else {
      this.pending.set(key, { change: { ...change } });
    }
    const entry = this.pending.get(key);
    entry.lookup = lookup;
    entry.timer = setTimeout(() => {
      this.pending.delete(key);
      if (entry.change.from === entry.change.to) return; // moved and put back
      this._write(entry.change, entry.lookup);
    }, this.settleMs);
  }

  /** Write any changes still settling (on shutdown). */
  flush() {
    for (const [key, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(key);
      if (entry.change.from !== entry.change.to) this._write(entry.change, entry.lookup);
    }
  }

  _write(change, lookup = () => undefined) {
    const kind = change.kind || kindOf(change.path);
    const line = {
      time: new Date(change.at || Date.now()).toISOString(),
      console: change.console,
      path: change.path,
      what: describe(change.path, lookup),
      from: formatValue(kind, change.from),
      to: formatValue(kind, change.to),
      rawFrom: change.from,
      rawTo: change.to,
      source: change.source || 'desk, iPad or Stream Deck'
    };
    const file = path.join(this.dir, 'history', `${line.time.slice(0, 7)}.jsonl`);
    fs.appendFileSync(file, JSON.stringify(line) + '\n');
    this.emit('logged', line);
    return line;
  }

  /** Log something that happened but isn't one setting changing (a Stream Deck button pressed from the page). */
  note({ console: cid, what, source }) {
    const line = { time: new Date().toISOString(), console: cid, what, source, event: true };
    fs.appendFileSync(path.join(this.dir, 'history', `${line.time.slice(0, 7)}.jsonl`), JSON.stringify(line) + '\n');
    this.emit('logged', line);
    return line;
  }

  /** The most recent changes, newest first. */
  recent(limit = 200) {
    const dir = path.join(this.dir, 'history');
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().reverse();
    const out = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).reverse();
      for (const l of lines) {
        try { out.push(JSON.parse(l)); } catch { /* skip a broken line */ }
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /**
   * The last level a fader or send had while it was audible (above -60 dB), from the history,
   * so Troubleshoot can bring a pulled-down fader back to where it was.
   */
  lastLevel(console, p, audible = v => v > 0.0625) {
    for (const c of this.recent(5000)) {
      if (c.console !== console || c.path !== p) continue;
      if (typeof c.rawFrom === 'number' && audible(c.rawFrom)) return c.rawFrom;
      if (typeof c.rawTo === 'number' && audible(c.rawTo)) return c.rawTo;
    }
    return undefined;
  }

  /**
   * Save a full copy of both consoles.
   * @param {string} reason   startup | after-service | manual | ...
   * @param {Array<{id: string, label: string, info: object, synced: boolean, snapshot: () => object}>} consoles
   */
  snapshot(reason, consoles) {
    // Snapshot names sort by time, so two taken in the same millisecond must not share one.
    let ms = Date.now();
    if (this._lastSnapshotMs !== undefined && ms <= this._lastSnapshotMs) ms = this._lastSnapshotMs + 1;
    this._lastSnapshotMs = ms;
    const time = new Date(ms).toISOString();
    const data = { time, reason, consoles: {} };
    for (const c of consoles) {
      data.consoles[c.id] = c.synced
        ? { label: c.label, info: c.info, values: c.snapshot() }
        : { label: c.label, missing: true };
    }
    const name = `${time.replace(/[:.]/g, '-')}_${reason}.json`;
    fs.writeFileSync(path.join(this.dir, 'snapshots', name), JSON.stringify(data));
    return { name, ...data };
  }

  /** Snapshot file names, oldest first. */
  snapshots() {
    return fs.readdirSync(path.join(this.dir, 'snapshots')).filter(f => f.endsWith('.json')).sort();
  }

  load(name) {
    return JSON.parse(fs.readFileSync(path.join(this.dir, 'snapshots', path.basename(name)), 'utf8'));
  }

  /** Every setting that differs between two snapshots, for consoles present in both. */
  diff(a, b) {
    const out = [];
    for (const id of Object.keys(b.consoles)) {
      const va = a.consoles[id]?.values;
      const vb = b.consoles[id]?.values;
      if (!va || !vb) continue;
      const nameOf = p => vb[p] ?? va[p];
      for (const p of Object.keys(vb)) {
        if (p in va && va[p] !== vb[p]) {
          const kind = kindOf(p);
          out.push({
            console: id,
            path: p,
            kind,
            what: describe(p, nameOf),
            from: formatValue(kind, va[p]),
            to: formatValue(kind, vb[p])
          });
        }
      }
    }
    return out;
  }

  /**
   * Log what changed while the bridge was not running: compare the last snapshot
   * before this start with the start-up snapshot.
   */
  recordOfflineChanges(startup) {
    const names = this.snapshots().filter(n => n !== startup.name);
    if (!names.length) return [];
    const previous = this.load(names[names.length - 1]);
    const changes = this.diff(previous, startup);
    for (const c of changes) {
      const line = {
        time: startup.time,
        console: c.console,
        path: c.path,
        what: c.what,
        from: c.from,
        to: c.to,
        source: 'changed while the bridge was off'
      };
      fs.appendFileSync(path.join(this.dir, 'history', `${startup.time.slice(0, 7)}.jsonl`), JSON.stringify(line) + '\n');
    }
    return changes;
  }

  /**
   * Compare the newest after-service snapshot with the one before it and write a summary.
   * Phase 1 writes a tidy list; a written summary by an AI model can come later.
   * @returns {{text: string, file: string|null, changes: number}}
   */
  weeklySummary() {
    const services = this.snapshots().filter(n => n.endsWith('_after-service.json'));
    if (services.length < 2) {
      return { text: 'Not enough after-service snapshots yet: the summary needs two Sundays.', file: null, changes: 0 };
    }
    const prev = this.load(services[services.length - 2]);
    const cur = this.load(services[services.length - 1]);
    const changes = this.diff(prev, cur);
    const day = d => d.slice(0, 10);
    const lines = [`# What changed: ${day(prev.time)} to ${day(cur.time)}`, ''];
    if (!changes.length) lines.push('No settings changed between these two services.');
    const label = id => cur.consoles[id]?.label || id;
    const order = ['Preamp gain and 48V', 'Sends (in-ears, wedges, P16s, effects)', 'Mutes and routing', 'Faders', 'Patch and routing', 'EQ and low cut', 'Gate, compressor and inserts', 'Names and colours', 'Other'];
    for (const cat of order) {
      const inCat = changes.filter(c => categoryOf(c.kind) === cat);
      if (!inCat.length) continue;
      lines.push(`## ${cat}`, '');
      for (const c of inCat) lines.push(`- ${label(c.console)}: ${c.what}, ${c.from} → ${c.to}`);
      lines.push('');
    }
    const text = lines.join('\n');
    const file = path.join(this.dir, 'summaries', `${day(cur.time)}.md`);
    fs.writeFileSync(file, text);
    return { text, file, changes: changes.length };
  }
}
