// Flows: a request worth keeping, saved as a named button. A flow holds the request the plan was
// built from (the tool and its input), not the desk values, so running it builds a fresh plan from
// the desks as they are, through the same rules and the same PIN, with no AI needed.
//
// data/flows.json: { flows: [...], seen: { signature: { count, last } } }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { IN_EARS, CHANNELS } from './knowledge/setup.js';

export const PANELS = { startup: 'Start up', trouble: 'Something wrong?', levels: 'Levels' };
/** Ask suggests a flow after the same kind of request has been applied this many times (owner, 2027-01-02). */
export const SUGGEST_AFTER = 3;
const TOOLS = ['propose_changes', 'propose_scene', 'propose_link', 'propose_button'];
export const NAME_RE = /^[^\x00-\x1f<>]{1,40}$/;

const clone = x => JSON.parse(JSON.stringify(x));
const buses = input => new Set((input.changes || []).filter(c => c.console === 'mon').map(c => (c.setting.startsWith('send_') ? c.bus : /^bus\/\d+$/.test(c.target) ? Number(c.target.slice(4)) : null)).filter(Boolean));
const channels = input => new Set((input.changes || []).filter(c => /^ch\/\d+$/.test(c.target)).map(c => Number(c.target.slice(3))));

/** What a flow could ask each time, instead of always using the one it was made with: whose in-ear, or which channel. */
export function questionsFor({ tool, input }) {
  if (tool !== 'propose_changes' || input.routing?.length || input.save_scenes?.length) return [];
  const out = [];
  const b = [...buses(input)];
  const who = b.length === 1 && Object.entries(IN_EARS).find(([, p]) => p.bus === b[0]);
  if (who) out.push({ kind: 'person', label: 'Whose in-ear?', was: who[0], wasLabel: who[1].label });
  const ch = [...channels(input)];
  // A channel copied from, or one whose name is being set, belongs to that channel alone.
  if (ch.length === 1 && !input.changes.some(c => c.setting === 'name' || c.from_channel)) out.push({ kind: 'channel', label: 'Which channel?', was: ch[0], wasLabel: `channel ${ch[0]}` });
  return out;
}

/** The choices for a question. */
export const choicesFor = (kind, nameOf = () => null) => (kind === 'person'
  ? Object.entries(IN_EARS).map(([id, p]) => ({ id, label: p.label }))
  : Object.keys(CHANNELS).map(n => ({ id: Number(n), label: `${n} ${nameOf(Number(n)) || CHANNELS[n].name}` })));

/** The saved request with this time's answers in it. Returns { input, said } or { error }. */
export function withAnswers(flow, answers = {}) {
  const input = clone(flow.input);
  const said = [];
  for (const q of flow.ask) {
    const pick = choicesFor(q.kind).find(c => String(c.id) === String(answers[q.kind]));
    if (!pick) return { error: q.label };
    said.push(q.kind === 'person' ? pick.label : `channel ${pick.id}`);
    for (const c of input.changes) {
      if (q.kind === 'channel') { if (c.target === `ch/${q.was}`) c.target = `ch/${pick.id}`; continue; }
      const [from, to] = [IN_EARS[q.was].bus, IN_EARS[pick.id].bus];
      if (c.console !== 'mon') continue;
      if (c.setting.startsWith('send_') && c.bus === from) c.bus = to;
      else if (c.target === `bus/${from}`) c.target = `bus/${to}`;
    }
  }
  const title = `${flow.name}${said.length ? ` (${said.join(', ')})` : ''}`;
  if (input.title !== undefined) input.title = title.slice(0, 80);
  for (const list of [input.changes, input.routing]) for (const c of list || []) c.reason = `the button "${flow.name}"`;
  if (flow.tool === 'propose_scene') input.reason = `the button "${flow.name}"`;
  return { input, title };
}

const SAID = { send_level: 'send level', send_on: 'send on', send_off: 'send off', mute: 'mute', unmute: 'unmute', fader: 'fader', name: 'name', color: 'colour' };
const WHERE = { foh: 'FOH X32', mon: 'Monitor X32' };
/** A saved request in words, one line per step: what it does, not what the desk happened to hold when it was made. */
export function stepWords({ tool, input }) {
  const by = c => (c.change_db !== undefined ? `${c.change_db > 0 ? 'up' : 'down'} ${Math.abs(c.change_db)} dB` : c.value_db !== undefined ? `to ${c.value_db} dB` : c.value !== undefined ? `to ${c.value}` : c.choice ?? (c.name !== undefined ? `"${c.name}"` : c.color ?? (c.groups ? c.groups.join(', ') || 'none' : c.from_channel ? `from channel ${c.from_channel} (${(c.parts || []).join(', ')})` : '')));
  const strip = t => t.replace(/^ch\//, 'channel ').replace(/^auxin\//, 'aux in ').replace(/^fxrtn\//, 'FX return ').replace(/^mtx\//, 'matrix ').replace(/^mute_group\//, 'mute group ').replace(/^main$/, 'main L/R').replace('/', ' ');
  if (tool === 'propose_button') return [`Press the Stream Deck button "${input.button}"`];
  if (tool === 'propose_link') return [`${WHERE[input.console]}: ${input.action} channels ${input.channels.join(' and ')}`];
  if (tool === 'propose_scene') return input.scenes.map(s => `${WHERE[s.console]}: ${s.action} scene ${s.slot ?? ''}${s.name ? ` "${s.name}"` : ''}`.replace(/\s+/g, ' ').trim());
  return [
    ...(input.changes || []).map(c => `${WHERE[c.console]}: ${strip(c.target)}${c.bus ? ` to bus ${c.bus}` : ''}${c.matrix ? ` to matrix ${c.matrix}` : ''}, ${SAID[c.setting] ?? c.setting.replace(/_/g, ' ')}${c.band ? ` band ${c.band}` : ''} ${by(c)}`.trim()),
    ...(input.routing || []).map(r => `${WHERE[r.console]}: routing ${r.point} from ${r.from}`),
    ...(input.save_scenes || []).map(s => `${WHERE[s.console]}: save scene "${s.name}"`)
  ];
}

/** Requests of the same kind share this: the same settings on the same strips, whoever's in-ear it is and whatever the amounts. Null for one-offs. */
export function signature({ tool, input }) {
  if (!TOOLS.includes(tool) || tool === 'propose_link') return null;
  if (tool === 'propose_button') return `button ${input.button}`;
  if (tool === 'propose_scene') return `scene ${input.scenes.map(s => `${s.console} ${s.action} ${s.slot ?? ''}`).sort().join('; ')}`;
  const list = input.changes || [];
  if (!input.routing?.length && list.every(c => ['name', 'color'].includes(c.setting))) return null;
  const person = questionsFor({ tool, input }).find(q => q.kind === 'person');
  const bus = person && IN_EARS[person.was].bus;
  const ear = c => c.console === 'mon' && bus && (c.bus === bus || c.target === `bus/${bus}`);
  return [
    ...list.map(c => (ear(c) ? `mon ${c.target === `bus/${bus}` ? 'ear' : c.target} ${c.setting} ear` : `${c.console} ${c.target} ${c.setting} ${c.bus ?? ''}`)),
    ...(input.routing || []).map(r => `${r.console} routing ${r.point}`),
    ...(input.save_scenes || []).map(s => `${s.console} save`)
  ].sort().join('; ');
}

export class Flows {
  constructor(dir) {
    this.file = path.join(dir, 'flows.json');
    this.data = { flows: [], seen: {} };
    if (!fs.existsSync(this.file)) return;
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { flows: Array.isArray(d.flows) ? d.flows : [], seen: d.seen && typeof d.seen === 'object' ? d.seen : {} };
    } catch {
      // Keep a file that can't be read, rather than writing over the team's buttons.
      fs.renameSync(this.file, `${this.file}.unreadable-${Date.now()}`);
    }
  }

  _save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 1));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  list() { return this.data.flows.filter(f => !f.retired); }
  get(id) { return this.list().find(f => f.id === id); }
  taken(name, but) { return this.list().some(f => f.id !== but && f.name.toLowerCase() === name.toLowerCase()); }

  add({ name, panel, source, ask }) {
    const flow = { id: crypto.randomBytes(6).toString('hex'), name, panel, tool: source.tool, input: clone(source.input), ask: questionsFor(source).filter(q => ask.includes(q.kind)), made: new Date().toISOString() };
    this.data.flows.push(flow);
    this._save();
    return flow;
  }

  change(id, set) {
    Object.assign(this.get(id), set);
    this._save();
  }

  /** Count an applied request. Returns how often it has been applied when it's time to suggest a flow, else 0. */
  applied(source) {
    const sig = signature(source);
    if (!sig) return 0;
    const s = this.data.seen[sig] ??= { count: 0 };
    s.count++;
    s.last = new Date().toISOString();
    const all = Object.entries(this.data.seen);
    if (all.length > 300) this.data.seen = Object.fromEntries(all.sort((a, b) => b[1].last.localeCompare(a[1].last)).slice(0, 200));
    this._save();
    return s.count % SUGGEST_AFTER === 0 && !this.list().some(f => signature(f) === sig) ? s.count : 0;
  }
}
