// Phase 4.1: the tools the assistant can use. They don't depend on any one AI provider: each tool
// has a name, a description and a strict JSON schema, and runTool() runs it.
//
// Read tools look at the bridge's live copy of the consoles (and the meters, while asked for).
// None of them sends anything to a console except a meter request.
//
// One tool proposes: propose_changes turns the assistant's request into a plan through the same
// rules, limits and lock as the rest of the bridge. It never writes: a person reviews the plan and
// presses Apply with the team PIN. The assistant can only ask for mutes, faders, sends, DCAs,
// main L/R, matrices, mute groups, names, colours, preamp gain, EQ, gates and compressors
// (propose_changes), and scene recalls and saves (propose_scene), and linking two neighbouring
// channels (propose_link). 48V, routing and inserts can't be asked for here.
import { faderToDb, dbToFader, gainToDb, formatDb, quantize } from '../x32/law.js';
import { describe, dcaList, muteGroupList, formatValue, COLORS } from '../x32/params.js';
import { sceneList, sceneChanges } from '../scenes.js';
import { NAME_OK, check } from '../safety/rules.js';
import { channelInput, aes50Slot, physicalOut, IN_BLOCKS, OUT_BLOCKS, OUT_POS, TAPS, insertName, gateThrDb, dynThrDb, blockPlace, outSrcName } from '../x32/patch.js';
import { walk, p16Source, isOnline, subgroupsOf, CONSOLE_LABEL } from '../diagnose/path.js';
import { diagnose, PROBLEMS } from '../troubleshoot.js';
import { CHANNELS, IN_EARS, WEDGES, MATRICES, P16S, AES50_LINK, P16_CONSOLE } from '../knowledge/setup.js';
import { busLinks } from '../levels.js';
import { PROCESSING, GAIN, PARTS, processingPath, channelProcessing, encodeSetting, decodeSetting, formatSetting, MAX_DB, SERVICE_GAIN_DB, unitOf } from '../x32/processing.js';
import { pointPath, valueOf, pathChanges, routingAt, VALUES } from '../x32/routing.js';
import { CATALOGUE, entriesOf, entryFor, entryWords, entryValue, ON_WORDS, EXTRA_SETTINGS, EXTRA_CHOICES } from '../x32/catalogue.js';
import { BUTTONS, parseLocation } from '../companion.js';
import { planLink, movesTogether, linkPath, oddOf } from '../link.js';

const two = n => String(n).padStart(2, '0');
const cap = s => s[0].toUpperCase() + s.slice(1);
const db = v => (typeof v === 'number' ? (faderToDb(v) === -Infinity ? null : Math.round(faderToDb(v) * 10) / 10) : null);
const meterDb = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/* ---------- schemas ---------- */

const CONSOLE = { type: 'string', enum: ['foh', 'mon'], description: 'foh = the FOH X32 (room, livestream); mon = the monitor X32 (in-ears, wedges, P16s)' };
const CHANNEL = { type: 'integer', minimum: 1, maximum: 32 };
const BUS = { type: 'integer', minimum: 1, maximum: 16 };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const EVERYDAY = ['mute', 'unmute', 'fader', 'send_on', 'send_off', 'send_level', 'name', 'color'];
const CHOICES = [...new Set([...Object.values(PROCESSING).flatMap(d => d.choices || []), ...EXTRA_CHOICES])];
const TARGET = '(ch/([1-9]|[12]\\d|3[0-2])|auxin/[1-8]|fxrtn/[1-8]|bus/([1-9]|1[0-6])|dca/[1-8]|mtx/[1-6]|main|mono|out/([1-9]|1[0-6])|mute_group/[1-6])';

export const TOOLS = [
  {
    name: 'get_status',
    kind: 'read',
    description: 'Whether each console is connected, the live-service lock, and the safety limits for each console.',
    input_schema: obj({})
  },
  {
    name: 'get_setup',
    kind: 'read',
    description: "The church's setup: what is on each input channel, whose in-ear is which monitor bus, the wedges, matrices, P16s, and how the consoles are linked. Also each desk's own names for its aux inputs, buses, DCAs and matrices. Use it to turn names (\"Red\", \"keys\", \"Joji's in-ear\", \"Visual Comp\") into channels, aux inputs and buses.",
    input_schema: obj({})
  },
  {
    name: 'get_channels',
    kind: 'read',
    description: "Input channels on one console: name, where the signal comes from, mute, fader, how it reaches main L/R (straight or through subgroups), preamp gain and 48V, DCAs, mute groups, gate, compressor and insert. Leave channels out for all 32 in short form (no preamp, 48V, gate, compressor or insert).",
    input_schema: obj({ console: CONSOLE, channels: { type: 'array', items: CHANNEL, maxItems: 32 } }, ['console'])
  },
  {
    name: 'get_processing',
    kind: 'read',
    description: 'Up to 4 input channels: preamp gain, trim, low cut, the four EQ bands, gate and compressor, every setting in its own units. Use it before proposing any of them.',
    input_schema: obj({ console: CONSOLE, channels: { type: 'array', items: CHANNEL, minItems: 1, maxItems: 4 } }, ['console', 'channels'])
  },
  {
    name: 'read_strip',
    kind: 'read',
    description: 'The finer settings of one strip, read from the desk now, in their own units: EQ and compressor of a bus, matrix, main, mono, aux in or effects return; pan, polarity, delay, key filters and DCA and mute group membership of a channel; matrix sends; output delay. Use it before proposing any of them.',
    input_schema: obj({ console: CONSOLE, target: { type: 'string', pattern: `^${TARGET}$`, description: 'bus/5, mtx/1, main, auxin/5, fxrtn/1, ch/13, out/3' } }, ['console', 'target'])
  },
  {
    name: 'get_mix',
    kind: 'read',
    description: 'One bus (an in-ear, a wedge, a subgroup, a P16 mix): every channel send into it (on/off, level, where it is taken from), the bus master, its DCAs and mute groups, and which outputs carry it.',
    input_schema: obj({ console: CONSOLE, bus: BUS }, ['console', 'bus'])
  },
  {
    name: 'get_routing',
    kind: 'read',
    description: "A console's patch: which inputs feed channels 1-32, user ins, what it sends on AES50 A and B, what plays on each XLR output, and what each P16 channel carries. Each line starts with the point name propose_changes takes in routing.",
    input_schema: obj({ console: CONSOLE }, ['console'])
  },
  {
    name: 'get_meters',
    kind: 'read',
    description: 'Current levels in dBFS. Meters are only sent while asked for: the first call may return null; ask again a second later. Silence (below -60) may just mean nothing is playing.',
    input_schema: obj({
      console: CONSOLE,
      channels: { type: 'array', items: CHANNEL, maxItems: 32 },
      buses: { type: 'array', items: BUS, maxItems: 16 },
      matrices: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 6 }, maxItems: 6 },
      main: { type: 'boolean' }
    }, ['console'])
  },
  {
    name: 'get_history',
    kind: 'read',
    description: 'Recent changes on the consoles, newest first: who or what made them (the desk, the iPad, the Stream Deck, the bridge) and from and to.',
    input_schema: obj({
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      console: CONSOLE,
      contains: { type: 'string', maxLength: 40, description: 'Only changes whose description contains this, e.g. "Ch 13" or "DCA"' }
    })
  },
  {
    name: 'diagnose_signal_path',
    kind: 'read',
    description: 'Follow one channel stage by stage to where it should be heard: patch, AES50 link, preamp, signal, gate, insert, mutes, fader, DCAs, mute groups, send, bus master, output. Returns each stage and the findings, with the console change that would fix it where there is one.',
    input_schema: obj({
      console: CONSOLE,
      channel: CHANNEL,
      destination: obj({
        type: { type: 'string', enum: ['main', 'bus', 'matrix', 'p16'] },
        number: { type: 'integer', minimum: 1, maximum: 16, description: 'The bus (1-16), matrix (1-6) or P16 channel (1-16)' }
      }, ['type'])
    }, ['console', 'channel', 'destination'])
  },
  {
    name: 'troubleshoot',
    kind: 'read',
    description: "Run one of the guided troubleshooting checks, as under Something wrong? on the page: scan (hidden mutes), channel, inear, room, stream, wedge or p16. Returns the steps, a verdict, console fixes and checks to do by hand.",
    input_schema: obj({
      problem: { type: 'string', enum: PROBLEMS.filter(p => p.id !== 'trace').map(p => p.id) },
      channel: CHANNEL,
      person: { type: 'string', enum: Object.keys(IN_EARS) },
      wedge: { type: 'string', enum: Object.keys(WEDGES) },
      p16: { type: 'string', pattern: '^(all|player:[A-Za-z]+|slot:([1-9]|1[0-6]))$', description: `"all", "player:<${Object.keys(P16S).join('|')}>" or "slot:<1-16>"` }
    }, ['problem'])
  },
  {
    name: 'get_scenes',
    kind: 'read',
    description: "The scenes saved on one console: slot (0-99), name and notes, and which one the desk has selected. Use it before propose_scene.",
    input_schema: obj({ console: CONSOLE }, ['console'])
  },
  {
    name: 'propose_changes',
    kind: 'propose',
    description: 'Propose console changes. This changes nothing: it builds a plan that a person reviews and applies with the team PIN, after the bridge checks it against the safety rules. Mutes, faders, sends, DCAs, main L/R, matrices, mute groups, names (12 characters) and scribble-strip colours. Give value_db (absolute) or change_db (relative) for levels. Also preamp gain (console foh), trim, low cut, EQ, gate and compressor on an input channel (call get_processing first): give value for a number in the units listed there, choice for on/off or a type, or change_db to move a dB setting. No dB setting may move more than 6 dB in one plan; gain and trim at most 3 dB during the service. Changes on both consoles go in one call, so they make one plan. To build a new scene from a description, list the changes and add save_scenes (one per console, both consoles allowed): the plan makes the changes, then saves each console into a scene.',
    input_schema: obj({
      title: { type: 'string', maxLength: 80, description: 'Short title for the plan, e.g. "Red\'s in-ear: more keys"' },
      changes: {
        type: 'array',
        maxItems: 40,
        items: obj({
          console: CONSOLE,
          target: { type: 'string', pattern: `^${TARGET}$`, description: 'ch/13, auxin/5, fxrtn/1 (an effects return), bus/5, dca/2, mtx/3, main, mono, out/3 (an XLR output, for delay) or mute_group/3' },
          setting: { type: 'string', enum: [...EVERYDAY, 'gain', ...Object.keys(PROCESSING), 'copy_processing', ...EXTRA_SETTINGS], description: 'For a mute group, mute turns the group on and unmute turns it off. send_* need a channel target and bus. name needs name; color needs color. gain and the gate need a channel target. EQ works on every strip, the compressor on channels, buses, matrices, main and mono: call read_strip first for anything but a channel. matrix_send_* (from a bus or main) need matrix. dcas and mute_groups need groups: the full list it should belong to. eq_type, eq_hz, eq_gain and eq_q also need band. copy_processing copies parts of from_channel onto the target channel.' },
          band: { type: 'integer', minimum: 1, maximum: 6, description: 'The EQ band: 1 to 4 on channels, aux ins and effects returns, 1 to 6 on buses, matrices, main and mono' },
          matrix: { type: 'integer', minimum: 1, maximum: 6 },
          groups: { type: 'array', maxItems: 8, items: { type: 'integer', minimum: 1, maximum: 8 }, description: 'For dcas (1-8) and mute_groups (1-6): every group it should be in; an empty list takes it out of all' },
          value: { type: 'number', minimum: -100, maximum: 20000, description: `pan and send_pan -100 (left) to 100 (right), delay_ms 0.3 to 500. For gain and processing: ${Object.entries({ gain: GAIN, ...PROCESSING }).filter(([, d]) => !d.choices).map(([k, d]) => `${k} ${Math.min(d.min, d.max)} to ${Math.max(d.min, d.max)}${d.unit ? ` ${d.unit}` : ''}`).join(', ')}` },
          choice: { type: 'string', enum: CHOICES, description: `on or off for low_cut, eq, gate and comp. ${Object.entries(PROCESSING).filter(([, d]) => d.choices && d.choices.length !== 2).map(([k, d]) => `${k}: ${d.choices.join(', ')}`).join('. ')}` },
          from_channel: CHANNEL,
          parts: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string', enum: Object.keys(PARTS) } },
          bus: BUS,
          name: { type: 'string', maxLength: 12, description: 'The new name, at most 12 characters' },
          color: { type: 'string', enum: COLORS.map(c => c.id), description: 'Scribble-strip colour; *_inv lights the whole strip' },
          value_db: { type: 'number', minimum: -90, maximum: 10 },
          change_db: { type: 'number', minimum: -40, maximum: 10 },
          reason: { type: 'string', maxLength: 160 }
        }, ['console', 'target', 'setting', 'reason'])
      },
      routing: {
        type: 'array',
        maxItems: 40,
        description: `Patch changes (call get_routing first). point is what gets a signal: ch/13 (a channel's input source), ch/13/main (on or off: straight to main L/R), ch/13/bus/5/tap (where that send is taken), in/1-8 (the block feeding inputs 1-8), in/aux, user_in/5, user_out/7, card/1-8, aes50b/1-8, xlr/1-4, out/3 (output source), auxout/2, p16/4, out/3/tap. from is what it gets, in the desk's words: for ch: In 05, Aux 1, USB L, FX 1L, Bus 03 or off; for out, auxout and p16: Main L, Bus 05, Matrix 2, Direct out ch 13 or off; for user_in and user_out: local input 5, AES50 A 9 or card 3; for blocks: AN1-8, A1-8, CARD1-8, UIN1-8 or OUT1-8; for a send tap: ${VALUES.tap.join(', ')}. To move one microphone, change that channel's source, not a whole block.`,
        items: obj({
          console: CONSOLE,
          point: { type: 'string', maxLength: 24 },
          from: { type: 'string', maxLength: 40 },
          reason: { type: 'string', maxLength: 160 }
        }, ['console', 'point', 'from', 'reason'])
      },
      save_scenes: {
        type: 'array',
        maxItems: 2,
        description: 'Save consoles into scenes after the changes: at most one per console.',
        items: obj({
          console: CONSOLE,
          slot: { type: 'integer', minimum: 0, maximum: 99, description: 'Leave out for the first empty slot. An existing scene is backed up to an empty slot first.' },
          name: { type: 'string', maxLength: 24 },
          note: { type: 'string', maxLength: 48 }
        }, ['console', 'name'])
      }
    }, ['title'])
  },
  {
    name: 'propose_scene',
    kind: 'propose',
    description: "Propose scene steps, on one console or both, as ONE plan: recall a scene, or save a console as it is now into a scene. Scene numbers differ between the two consoles, so give one step per console (call get_scenes for each first). This changes nothing until a person applies it. A recall replaces most of the console's settings and always needs the tick box; Undo only puts back mutes, faders, sends, names and colours. Saving over an existing scene backs it up to an empty slot first; scenes are never deleted. To change things after a recall, propose those once the recall is applied.",
    input_schema: obj({
      title: { type: 'string', maxLength: 80, description: 'A short title for the plan' },
      scenes: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: obj({
          console: CONSOLE,
          action: { type: 'string', enum: ['recall', 'save'] },
          slot: { type: 'integer', minimum: 0, maximum: 99, description: 'For recall: the scene. For save: leave out for the first empty slot' },
          name: { type: 'string', maxLength: 24, description: 'For save: the scene name (kept when overwriting if left out)' },
          note: { type: 'string', maxLength: 48 }
        }, ['console', 'action'])
      },
      reason: { type: 'string', maxLength: 160 }
    }, ['scenes', 'reason'])
  },
  {
    name: 'propose_link',
    kind: 'propose',
    description: "Propose linking two neighbouring input channels as a stereo pair, or unlinking them. Changes nothing until a person applies it. The X32 only links an odd channel with the next one (13-14, 17-18). Linking overwrites the even channel's settings with the odd channel's, following the desk's link preferences; the plan lists what. One pair per plan, with no other changes. Buses can't be linked here. Use FOH unless the person says monitor.",
    input_schema: obj({
      console: CONSOLE,
      channels: { type: 'array', minItems: 2, maxItems: 2, items: CHANNEL, description: 'The two channels, e.g. [17, 18]' },
      action: { type: 'string', enum: ['link', 'unlink'] }
    }, ['console', 'channels', 'action'])
  },
  {
    name: 'propose_button',
    kind: 'propose',
    description: "Propose pressing one of the team's Stream Deck buttons: waves (turns Waves / SuperRack on), loadSunday (Load Sunday Scene on FOH), englishEars or malayalamEars (the in-ear mixes on the monitor X32). Use waves for \"turn on Waves\". Nothing is pressed until a person applies it. The bridge can't undo a press or turn Waves off. Always a plan on its own.",
    input_schema: obj({ button: { type: 'string', enum: Object.keys(BUTTONS) } }, ['button'])
  }
];

/* ---------- a small strict validator for these schemas ---------- */

/** Check a value against one of the schemas above. Returns a list of problems (empty when valid). */
export function validate(schema, v, where = 'input') {
  const errs = [];
  const t = schema.type;
  if (t === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return [`${where} must be an object`];
    for (const k of schema.required || []) if (v[k] === undefined) errs.push(`${where}.${k} is required`);
    for (const [k, x] of Object.entries(v)) {
      if (!schema.properties[k]) { if (schema.additionalProperties === false) errs.push(`${where}.${k} is not allowed`); continue; }
      errs.push(...validate(schema.properties[k], x, `${where}.${k}`));
    }
    return errs;
  }
  if (t === 'array') {
    if (!Array.isArray(v)) return [`${where} must be a list`];
    if (schema.minItems !== undefined && v.length < schema.minItems) errs.push(`${where} needs at least ${schema.minItems}`);
    if (schema.maxItems !== undefined && v.length > schema.maxItems) errs.push(`${where} allows at most ${schema.maxItems}`);
    v.forEach((x, i) => errs.push(...validate(schema.items, x, `${where}[${i}]`)));
    return errs;
  }
  if (t === 'integer' && !Number.isInteger(v)) return [`${where} must be a whole number`];
  if (t === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return [`${where} must be a number`];
  if (t === 'string' && typeof v !== 'string') return [`${where} must be text`];
  if (t === 'boolean' && typeof v !== 'boolean') return [`${where} must be true or false`];
  if (schema.enum && !schema.enum.includes(v)) errs.push(`${where} must be one of ${schema.enum.join(', ')}`);
  if (schema.minimum !== undefined && v < schema.minimum) errs.push(`${where} must be at least ${schema.minimum}`);
  if (schema.maximum !== undefined && v > schema.maximum) errs.push(`${where} must be at most ${schema.maximum}`);
  if (schema.maxLength !== undefined && v.length > schema.maxLength) errs.push(`${where} is too long`);
  if (schema.pattern && !new RegExp(schema.pattern).test(v)) errs.push(`${where} doesn't look right (${schema.description || schema.pattern})`);
  return errs;
}

/* ---------- read tools ---------- */

function need(consoles, cid) {
  const c = consoles[cid];
  if (!isOnline(c)) throw new ToolError(`The ${CONSOLE_LABEL[cid]} isn't connected, so it can't be read.`);
  return c;
}

export class ToolError extends Error {}

function getStatus(_, ctx) {
  const out = { consoles: {}, lock: ctx.lockState() };
  for (const cid of ['foh', 'mon']) {
    const c = ctx.consoles[cid];
    out.consoles[cid] = { label: CONSOLE_LABEL[cid], connected: isOnline(c), fully_read: !!c?.synced, name: c?.info?.name || null, model: c?.info?.model || null, firmware: c?.info?.version || null };
  }
  out.limits = { foh: ctx.limitsOf('foh'), mon: ctx.limitsOf('mon') };
  out.rules = 'Changes need a person to apply them with the team PIN. During the Sunday live-service lock (9 am-1 pm) they also need a tick confirming they were checked with whoever is at the desk.';
  return out;
}

/** A channel's name as its scribble strip shows it, or null when blank, unread or still the default ("Ch 13"). */
export function deskName(c, ch) {
  const n = String(c?.get?.(`/ch/${two(ch)}/config/name`) ?? '').trim();
  return n && !/^ch\.?\s*\d{1,2}$/i.test(n) ? n : null;
}

/** The other named strips: how many there are and where each keeps its name. */
const OTHER_STRIPS = {
  auxin: [8, n => `/auxin/${two(n)}`],
  bus: [16, n => `/bus/${two(n)}`],
  dca: [8, n => `/dca/${n}`],
  mtx: [6, n => `/mtx/${two(n)}`]
};

/** An aux in's, bus's, DCA's or matrix's own name, or null when blank, unread or just its number ("Bus 3"). */
function stripName(c, kind, n) {
  const v = String(c?.get?.(`${OTHER_STRIPS[kind][1](n)}/config/name`) ?? '').trim();
  return v && !/^(?:aux(?: ?in)?|bus|mix ?bus|mix|dca|matrix|mtx)\.?\s*\d{1,2}$/i.test(v) ? v : null;
}

/**
 * A console's strip names for the simple reader: [lower-case name, channels, name as on the desk,
 * {auxin, bus, dca, mtx}], one entry per name (a name on two strips carries both), longest first.
 * "Vis Comp L" and "Vis Comp R" are also found together as "vis comp".
 */
export function deskNames(c) {
  const by = new Map();
  const add = (name, kind, n) => {
    const k = name.toLowerCase();
    if (!by.has(k)) by.set(k, [k, [], name, { auxin: [], bus: [], dca: [], mtx: [] }]);
    const e = by.get(k);
    (kind === 'ch' ? e[1] : e[3][kind]).push(n);
  };
  const addAll = (kind, count, nameOf) => {
    const sides = new Map();
    for (let n = 1; n <= count; n++) {
      const name = nameOf(n);
      if (!name) continue;
      add(name, kind, n);
      const m = name.match(/^(.*\S)[\s-]+([LR])$/i);
      if (!m) continue;
      const k = m[1].toLowerCase();
      if (!sides.has(k)) sides.set(k, { name: m[1], L: [], R: [] });
      sides.get(k)[m[2].toUpperCase()].push(n);
    }
    for (const [k, s] of sides) {
      // A strip that already has the plain name keeps it.
      const e = by.get(k);
      const taken = e && (kind === 'ch' ? e[1] : e[3][kind]).length;
      if (s.L.length && s.R.length && !taken) for (const n of [...s.L, ...s.R].sort((a, b) => a - b)) add(s.name, kind, n);
    }
  };
  addAll('ch', 32, n => deskName(c, n));
  for (const [kind, [count]] of Object.entries(OTHER_STRIPS)) addAll(kind, count, n => stripName(c, kind, n));
  return [...by.values()].sort((a, b) => b[0].length - a[0].length);
}

/** What else is named on a desk, for get_setup: aux ins, buses, DCAs and matrices, by their own names. */
function namedStrips(c, cid) {
  const list = (kind, key, more = () => ({})) => Array.from({ length: OTHER_STRIPS[kind][0] }, (_, i) => i + 1)
    .map(n => ({ [key]: n, target: `${kind}/${n}`, name: stripName(c, kind, n), ...more(n) }));
  const named = l => l.filter(x => x.name);
  return {
    aux_ins: list('auxin', 'aux_in', n => {
      const on = c?.get?.(`/auxin/${two(n)}/mix/on`);
      return { ...(cid === 'foh' && (n === 5 || n === 6) ? { stage_name: 'Spotify, from the visuals computer ("Visual Comp")' } : {}), muted: on === undefined ? null : !on };
    }).filter(a => a.name || a.stage_name),
    buses: named(list('bus', 'bus', n => (c.get(`/bus/${two(n)}/mix/st`) ? { feeds_main: true } : {}))),
    dcas: named(list('dca', 'dca')),
    matrices: named(list('mtx', 'matrix'))
  };
}

function getSetup(input, ctx) {
  const foh = ctx?.consoles?.foh;
  const mon = ctx?.consoles?.mon;
  const micName = ch => deskName(mon, ch) ?? deskName(foh, ch);
  return {
    channels: Object.entries(CHANNELS).map(([n, c]) => {
      const name = deskName(foh, +n);
      const monName = deskName(mon, +n);
      return { channel: Number(n), name, ...(monName && monName !== name ? { mon_name: monName } : {}), stage_name: c.name, needs_48v: !!c.phantom };
    }),
    in_ears: Object.entries(IN_EARS).map(([id, p]) => ({ id, person: p.label, mic_channel: p.channel, mic_name: micName(p.channel), console: 'mon', bus: p.bus, output: p.output })),
    wedges: Object.entries(WEDGES).map(([id, w]) => ({ id, label: w.label, console: 'mon', bus: w.bus })),
    foh: namedStrips(foh, 'foh'),
    mon: namedStrips(mon, 'mon'),
    foh_matrices: { pa: MATRICES.pa, stream: MATRICES.stream, subs: MATRICES.subs },
    p16s: { console: P16_CONSOLE, players: Object.entries(P16S).map(([id, p]) => ({ id, label: p.label, chained_from: p.chainedFrom || null })) },
    link: `FOH sends its inputs to the monitor X32 on AES50 ${AES50_LINK.foh}; the monitor X32 takes them as user ins and sends its outputs back on AES50 ${AES50_LINK.mon}. Channel numbers match on both consoles. The monitor X32's channel 7 is the booth talkback and is never changed.`,
    notes: 'DCAs and mute groups can silence channels while their own mute buttons look fine. Wireless 4 (channel 11) is out of action.'
  };
}

/** How a channel gets to main L/R: straight, through subgroups, or not at all. Mutes and faders aren't part of it. */
function mainRoute(c, ch) {
  const st = c.get(`/ch/${two(ch)}/mix/st`);
  if (st === undefined) return null;
  const through = subgroupsOf(c, ch).map(b => { const n = stripName(c, 'bus', b); return `Bus ${b}${n ? ` (${n})` : ''}`; });
  return { reaches_main: !!st || through.length > 0, direct: !!st, through };
}

function channelInfo(c, cid, ch) {
  const p = `/ch/${two(ch)}`;
  const inp = channelInput(c, ch);
  const overLink = inp.via && inp.via.kind === AES50_LINK[cid];
  const ha = !overLink && inp.headamp !== null && inp.headamp !== undefined ? inp.headamp : null;
  const gain = ha !== null ? c.get(`/headamp/${String(ha).padStart(3, '0')}/gain`) : undefined;
  const phantom = ha !== null ? c.get(`/headamp/${String(ha).padStart(3, '0')}/phantom`) : undefined;
  const on = c.get(`${p}/mix/on`);
  return {
    channel: ch,
    name: c.get(`${p}/config/name`) || null,
    setup_name: CHANNELS[ch]?.name || null,
    linked_with: c.get(linkPath(oddOf(ch))) === 1 ? (ch % 2 ? ch + 1 : ch - 1) : null,
    source: inp.known ? `${inp.source}${inp.place ? ` from ${inp.place}` : ''}${inp.via && inp.via.label !== `local input ${inp.input}` ? ` (${inp.via.label})` : ''}` : null,
    preamp: overLink ? `on the ${CONSOLE_LABEL[cid === 'mon' ? 'foh' : 'mon']} (over AES50)` : ha,
    gain_db: typeof gain === 'number' ? Math.round(gainToDb(gain) * 10) / 10 : null,
    phantom_48v: phantom === undefined ? null : !!phantom,
    muted: on === undefined ? null : !on,
    fader_db: db(c.get(`${p}/mix/fader`)),
    main_route: mainRoute(c, ch),
    dcas: dcaList(c.get(`${p}/grp/dca`) || 0),
    mute_groups: muteGroupList(c.get(`${p}/grp/mute`) || 0),
    gate: c.get(`${p}/gate/on`) === undefined ? null : { on: !!c.get(`${p}/gate/on`), threshold_db: c.get(`${p}/gate/thr`) === undefined ? null : Math.round(gateThrDb(c.get(`${p}/gate/thr`))) },
    compressor: c.get(`${p}/dyn/on`) === undefined ? null : { on: !!c.get(`${p}/dyn/on`), threshold_db: c.get(`${p}/dyn/thr`) === undefined ? null : Math.round(dynThrDb(c.get(`${p}/dyn/thr`))) },
    insert: c.get(`${p}/insert/on`) ? insertName(c.get(`${p}/insert/sel`)) : null
  };
}

function getChannels({ console: cid, channels }, ctx) {
  const c = need(ctx.consoles, cid);
  const list = channels?.length ? [...new Set(channels)] : Array.from({ length: 32 }, (_, i) => i + 1);
  if (list.length <= 12) return { console: cid, channels: list.map(ch => channelInfo(c, cid, ch)) };
  // A long list is cut down so the last channels aren't lost to the size limit on tool results.
  const brief = list.map(ch => {
    const { channel, name, setup_name, source, muted, fader_db, main_route: r, dcas, mute_groups, linked_with } = channelInfo(c, cid, ch);
    return {
      channel, name, ...(name ? {} : { setup_name }), source, muted, fader_db,
      to_main: r === null ? null : [...(r.direct ? ['direct'] : []), ...r.through].join(', ') || 'not reached',
      ...(dcas.length ? { dcas } : {}), ...(mute_groups.length ? { mute_groups } : {}), ...(linked_with ? { linked_with } : {})
    };
  });
  return { console: cid, channels: brief, note: 'Short form. to_main is how each channel reaches main L/R: "direct", or the subgroups it goes through. For preamp, 48V, gate, compressor and insert, ask for up to 12 channels.' };
}

function outputsCarrying(c, bus) {
  const out = [];
  for (const [kind, count, word] of [['main', 16, 'output'], ['aux', 6, 'aux out'], ['p16', 16, 'P16 channel']]) {
    for (let n = 1; n <= count; n++) if (c.get(`/outputs/${kind}/${two(n)}/src`) === 3 + bus) out.push(`${word} ${n}`);
  }
  return out;
}

/** The desk's own channel name, unless it is blank or just the default "Ch 13". */
const ownName = v => (typeof v === 'string' && v.trim() && !/^ch\s*\d+$/i.test(v.trim()) ? v.trim() : null);

function getProcessing({ console: cid, channels }, ctx) {
  const c = need(ctx.consoles, cid);
  return {
    console: cid,
    channels: [...new Set(channels)].map(ch => {
      const settings = {};
      for (const [id, band] of channelProcessing()) settings[band ? `${id} band ${band}` : id] = formatSetting(PROCESSING[id], c.get(processingPath(ch, id, band)));
      const g = gainPath(c, cid, ch);
      return { channel: ch, name: deskName(c, ch), preamp_gain: g.path ? formatSetting(GAIN, c.get(g.path)) : g.why, settings };
    }),
    note: `One plan moves a dB setting at most ${MAX_DB} dB, and gain or trim at most ${SERVICE_GAIN_DB} dB during the service.`
  };
}

function readStrip({ console: cid, target }, ctx) {
  const c = need(ctx.consoles, cid);
  const list = entriesOf(target);
  if (!list.length) throw new ToolError(`There is nothing more to read on ${target}. Use get_channels or get_mix.`);
  const settings = {};
  const unread = [];
  for (const e of list) {
    const v = c.get(e.path);
    const id = e.key ? `${e.setting} ${e.setting.startsWith('eq_') ? 'band' : e.setting.startsWith('matrix') ? 'matrix' : 'bus'} ${e.key}` : e.setting;
    if (v === undefined) unread.push(id); else settings[id] = entryValue(e, v);
  }
  return { console: cid, target, settings, ...(unread.length ? { did_not_answer: unread } : {}) };
}

function getMix({ console: cid, bus }, ctx) {
  const c = need(ctx.consoles, cid);
  const links = busLinks(c);
  const odd = bus % 2 === 0 && links.has(bus - 1) ? bus - 1 : bus;
  const b = two(odd);
  const known = cid === 'mon' ? [...Object.values(IN_EARS).filter(p => p.bus === bus).map(p => `${p.label}'s in-ear`), ...Object.values(WEDGES).filter(w => w.bus === bus).map(w => w.label)] : [];
  const sends = [];
  for (let ch = 1; ch <= 32; ch++) {
    const p = `/ch/${two(ch)}/mix/${b}`;
    const tapPath = `/ch/${two(ch)}/mix/${two(odd % 2 ? odd : odd - 1)}/type`;
    const tap = c.get(tapPath);
    sends.push({
      channel: ch,
      name: ownName(c.get(`/ch/${two(ch)}/config/name`)) || CHANNELS[ch]?.name || null,
      send_on: c.get(`${p}/on`) === undefined ? null : !!c.get(`${p}/on`),
      level_db: db(c.get(`${p}/level`)),
      taken: tap === undefined ? null : TAPS[tap] ?? String(tap),
      channel_muted: c.get(`/ch/${two(ch)}/mix/on`) === 0
    });
  }
  return {
    console: cid,
    bus: odd,
    stereo_pair: links.has(odd) ? [odd, odd + 1] : null,
    name: c.get(`/bus/${b}/config/name`) || null,
    known_as: known,
    master: { muted: c.get(`/bus/${b}/mix/on`) === undefined ? null : !c.get(`/bus/${b}/mix/on`), fader_db: db(c.get(`/bus/${b}/mix/fader`)) },
    dcas: dcaList(c.get(`/bus/${b}/grp/dca`) || 0),
    mute_groups: muteGroupList(c.get(`/bus/${b}/grp/mute`) || 0),
    to_main: c.get(`/bus/${b}/mix/st`) === undefined ? null : !!c.get(`/bus/${b}/mix/st`),
    outputs: outputsCarrying(c, odd),
    sends,
    note: 'level_db null means the send is all the way down (-∞).'
  };
}

function getRouting({ console: cid }, ctx) {
  const c = need(ctx.consoles, cid);
  const inputs = ['1-8', '9-16', '17-24', '25-32'].map(k => {
    const v = c.get(`/config/routing/IN/${k}`);
    return { point: `in/${k}`, channels: k, block: v === undefined ? null : IN_BLOCKS[v], from: v === undefined ? null : blockPlace(IN_BLOCKS[v] || '') };
  });
  const userIns = [];
  for (let i = 1; i <= 32; i++) {
    const v = c.get(`/config/userrout/in/${two(i)}`);
    if (v !== undefined) userIns.push({ point: `user_in/${i}`, source: formatValue('userIn', v) });
  }
  const aes50 = {};
  for (const port of ['A', 'B']) {
    aes50[port] = ['1-8', '9-16', '17-24', '25-32', '33-40', '41-48'].map(k => {
      const v = c.get(`/config/routing/AES50${port}/${k}`);
      return { point: `aes50${port.toLowerCase()}/${k}`, sends: v === undefined ? null : OUT_BLOCKS[v] };
    });
  }
  const xlrOuts = [];
  for (let n = 1; n <= 16; n++) {
    const po = physicalOut(c, n);
    const src = c.get(`/outputs/main/${two(n)}/src`);
    xlrOuts.push({ point: `out/${n}`, xlr_block: `xlr/${Math.floor((n - 1) / 4) * 4 + 1}-${Math.floor((n - 1) / 4) * 4 + 4}`, plays: po ? po.label : null, console_output_source: src === undefined ? null : outSrcName(src) });
  }
  const p16 = [];
  for (let n = 1; n <= 16; n++) {
    const s = p16Source(c, n);
    const pos = c.get(`/outputs/p16/${two(n)}/pos`);
    p16.push({ point: `p16/${n}`, carries: s ? s.label : null, taken: pos === undefined ? null : OUT_POS[pos] });
  }
  const other = cid === 'mon' ? 'foh' : 'mon';
  const link = isOnline(ctx.consoles[other])
    ? `Slot 1 of AES50 ${AES50_LINK[other]} from the ${CONSOLE_LABEL[other]} carries ${aes50Slot(ctx.consoles[other], AES50_LINK[other], 1)?.label ?? 'unknown'}.`
    : null;
  return { console: cid, inputs, user_ins: userIns, aes50, xlr_outputs: xlrOuts, p16, link, note: 'Change it with routing in propose_changes. The AES50 link between the desks and the monitor X32\'s channel 7 are never changed.' };
}

function getMeters({ console: cid, channels = [], buses = [], matrices = [], main = false }, ctx) {
  const c = need(ctx.consoles, cid);
  c.watchMeters?.(30000);
  const out = { console: cid, channels: {}, buses: {}, matrices: {} };
  for (const ch of channels) out.channels[ch] = meterDb(c.channelLevelDb(ch));
  for (const b of buses) out.buses[b] = meterDb(c.busLevelDb(b));
  for (const m of matrices) out.matrices[m] = meterDb(c.matrixLevelDb(m));
  if (main) out.main = meterDb(c.mainLevelDb());
  const values = [...Object.values(out.channels), ...Object.values(out.buses), ...Object.values(out.matrices), ...(main ? [out.main] : [])];
  if (values.length && values.every(v => v === null)) out.note = 'Meters are starting; ask again in a second.';
  return out;
}

function getHistory({ limit = 20, console: cid, contains }, ctx) {
  let list = ctx.history ? ctx.history.recent(500) : [];
  if (cid) list = list.filter(x => x.console === cid);
  if (contains) list = list.filter(x => String(x.what || '').toLowerCase().includes(contains.toLowerCase()));
  return { changes: list.slice(0, limit).map(x => ({ time: x.time, console: x.console, what: x.what, ...(x.event ? {} : { from: x.from, to: x.to }), by: x.source || null })) };
}

function diagnoseTool({ console: cid, channel, destination }, ctx) {
  const t = destination.type;
  const n = destination.number;
  if (t !== 'main' && !n) throw new ToolError('destination.number is needed for a bus, matrix or P16 channel.');
  if (t === 'matrix' && n > 6) throw new ToolError('Matrices are 1 to 6.');
  const dest = t === 'main' ? 'main' : t === 'bus' ? { bus: n } : t === 'matrix' ? { mtx: n } : { p16: n };
  const r = walk(ctx.consoles, { console: cid, channel, dest, lastLevel: ctx.lastLevel });
  return {
    reached_the_end: !r.stopped,
    steps: r.steps.map(s => ({ stage: s.stage, title: s.title, status: s.status, detail: s.detail })),
    findings: r.findings
  };
}

function troubleshootTool(q, ctx) {
  const r = diagnose(q, ctx.consoles, { lastLevel: ctx.lastLevel });
  return {
    title: r.title,
    verdict: r.verdict,
    steps: r.steps.map(s => ({ title: s.title, status: s.status, detail: s.detail, ...(s.fix ? { fix: s.fix } : {}) })),
    console_fixes: r.fixes,
    by_hand: r.byHand
  };
}

/* ---------- propose ---------- */

/**
 * Turn one requested change into a console path and value.
 * @returns {{change?: object, refused?: {what: string, reason: string}}}
 */
export function resolveChange(rq, consoles) {
  const c = consoles[rq.console];
  const [kind, num] = rq.target.split('/');
  const n = Number(num);
  const label = `${CONSOLE_LABEL[rq.console]}: ${rq.target}${rq.bus ? ` → bus ${rq.bus}` : ''}`;
  const no = reason => ({ refused: { what: label, reason } });
  if (!isOnline(c)) return no(`The ${CONSOLE_LABEL[rq.console]} isn't connected.`);
  const listed = entryFor(rq);
  if (listed) return resolveListed(rq, c, listed, no);
  if (rq.setting.startsWith('eq_') && kind !== 'ch') return no(rq.band ? `There is no EQ band ${rq.band} on ${rq.target}.` : 'Say which EQ band.');
  if (['fxrtn', 'mono', 'out'].includes(kind) || EXTRA_SETTINGS.includes(rq.setting)) return no(`The bridge doesn't have ${rq.setting} on ${rq.target}${rq.setting.startsWith('matrix') && !rq.matrix ? ' (say which matrix)' : rq.setting.startsWith('send') && !rq.bus ? ' (say which bus)' : ''}.`);
  if (rq.setting === 'name' || rq.setting === 'color') return resolveLabel(rq, c, kind, n, no);
  if (!EVERYDAY.includes(rq.setting)) return resolveProcessing(rq, c, kind, n, no);
  const sendSetting = rq.setting.startsWith('send_');
  if (sendSetting && kind !== 'ch') return no('Sends can only be set from a channel (target ch/N).');
  if (sendSetting && !rq.bus) return no('A send needs the bus it goes to.');
  if (!sendSetting && rq.bus) return no('bus is only for send settings.');
  if (kind === 'mute_group' && !['mute', 'unmute'].includes(rq.setting)) return no('A mute group can only be turned on (mute) or off (unmute).');
  if (kind === 'ch' && rq.console === 'mon' && n === 7) return no("The monitor X32's channel 7 is the booth talkback; the bridge never changes it.");

  let bus = rq.bus;
  let note = '';
  if (sendSetting) {
    const links = busLinks(c);
    if (bus % 2 === 0 && links.has(bus - 1)) { bus -= 1; note = ` (buses ${bus}-${bus + 1} are a stereo pair; the odd bus drives both)`; }
  }
  const base = { ch: `/ch/${two(n)}/mix`, auxin: `/auxin/${two(n)}/mix`, bus: `/bus/${two(n)}/mix`, mtx: `/mtx/${two(n)}/mix`, dca: `/dca/${n}`, main: '/main/st/mix' }[kind];
  let path;
  let value;
  if (kind === 'mute_group') {
    path = `/config/mute/${n}`;
    value = rq.setting === 'mute' ? 1 : 0;
  } else if (rq.setting === 'mute' || rq.setting === 'unmute') {
    path = `${base}/on`;
    value = rq.setting === 'mute' ? 0 : 1;
  } else if (rq.setting === 'send_on' || rq.setting === 'send_off') {
    path = `${base}/${two(bus)}/on`;
    value = rq.setting === 'send_on' ? 1 : 0;
  } else {
    path = rq.setting === 'fader' ? `${base}/fader` : `${base}/${two(bus)}/level`;
    if ((rq.value_db === undefined) === (rq.change_db === undefined)) return no('Give either value_db or change_db for a level.');
    const cur = c.get(path);
    let target;
    if (rq.value_db !== undefined) target = rq.value_db;
    else {
      if (cur === undefined) return no('Its current level is not known yet, so a relative change can\'t be worked out.');
      const curDb = faderToDb(cur);
      if (curDb === -Infinity || curDb < -89) return no('It is all the way down, so give the level to set (value_db) rather than a change.');
      target = curDb + rq.change_db;
    }
    value = quantize(path, target <= -90 ? 0 : dbToFader(target));
  }
  const cur = c.get(path);
  const from = cur === undefined ? '?' : path.endsWith('/on') || path.startsWith('/config/mute/') ? formatOn(path, cur) : formatDb(faderToDb(cur));
  const to = path.endsWith('/on') || path.startsWith('/config/mute/') ? formatOn(path, value) : formatDb(faderToDb(value));
  if (kind === 'ch' && movesTogether(p => c.get(p), n)) note += ` (linked: channel ${n % 2 ? n + 1 : n - 1} moves with it)`;
  if (cur !== undefined && Math.abs(cur - value) < 1e-9) return { same: { what: describe(path, p => c.get(p)), reason: `already ${to}` } };
  return {
    change: {
      console: rq.console,
      path,
      value,
      what: `${cap(CONSOLE_LABEL[rq.console])}: ${describe(path, p => c.get(p))}, ${from} → ${to}${note}`,
      reason: `Asked for: ${rq.reason}`
    }
  };
}

/** A setting from the catalogue: buses, matrices, main, effects returns, and the finer channel settings. */
function resolveListed(rq, c, e, no) {
  const cur = c.get(e.path);
  const { def } = e;
  if (rq.console === 'mon' && e.target === 'ch/7') return no("The monitor X32's channel 7 is the booth talkback; the bridge never changes it.");
  if (cur === undefined) return no("The desk didn't answer when asked for its value now, so it can't be changed. Try again.");
  let value;
  if (rq.setting in ON_WORDS) value = ON_WORDS[rq.setting];
  else if (def.mask) {
    if (!rq.groups) return no('Give groups: every group it should be in.');
    if (rq.groups.some(g => g > def.mask)) return no(`There are ${def.mask} ${def.what}.`);
    value = rq.groups.reduce((m, g) => m | (1 << (g - 1)), 0);
  } else if (def.level) {
    if ((rq.value_db === undefined) === (rq.change_db === undefined)) return no('Give either value_db or change_db for a level.');
    if (rq.change_db !== undefined && faderToDb(cur) < -89) return no('It is all the way down, so give the level to set (value_db) rather than a change.');
    const target = rq.value_db ?? faderToDb(cur) + rq.change_db;
    value = quantize(e.path, target <= -90 ? 0 : dbToFader(target));
  } else if (def.type === 's') {
    if (typeof rq.name !== 'string') return no('Give the new name.');
    value = rq.name.trim();
  } else if (def.count) value = COLORS.findIndex(x => x.id === rq.color);
  else {
    if ([rq.value, rq.choice, rq.change_db].filter(x => x !== undefined).length !== 1) return no('Give one of value, choice or change_db.');
    if (rq.change_db !== undefined && def.unit !== 'dB') return no('change_db is only for settings in dB.');
    value = encodeSetting(def, rq.choice ?? rq.value ?? decodeSetting(def, cur) + rq.change_db);
    if (value === undefined) return no(`The X32 has ${def.choices ? def.choices.join(', ') : `${Math.min(def.min, def.max)} to ${Math.max(def.min, def.max)}${def.unit ? ` ${def.unit}` : ''}`} for ${def.what}.`);
  }
  const what = entryWords(e, p => c.get(p));
  const show = v => (def.count ? COLORS[v]?.label ?? '?' : def.type === 's' ? `"${v}"` : entryValue(e, v));
  if (typeof cur === 'number' ? Math.abs(cur - value) < 1e-5 : cur === value) return { same: { what, reason: `already ${show(value)}` } };
  const note = e.note && e.level !== 'free' ? ` (${e.note})` : '';
  return { change: { console: rq.console, path: e.path, value, what: `${cap(CONSOLE_LABEL[rq.console])}: ${what}, ${show(cur)} → ${show(value)}${note}`, reason: `Asked for: ${rq.reason}` } };
}

/** The preamp behind a channel, when this desk may change it: only FOH's own inputs, one preamp each. */
function gainPath(c, cid, ch) {
  if (cid !== 'foh') return { why: 'on the FOH X32' };
  const inp = channelInput(c, ch);
  if (inp.headamp === null || inp.headamp === undefined) return { why: 'no preamp: this channel is fed from the card, USB or inside the desk' };
  if (inp.headamp > 31) return { why: "its preamp isn't one of FOH's own inputs" };
  return { path: `/headamp/${String(inp.headamp).padStart(3, '0')}/gain` };
}

/** What moves along when this channel is linked, by the desk's own link preferences. */
function linkedNote(c, ch, id) {
  const pref = id === 'gain' || id === 'trim' || id.startsWith('low_cut') ? 'hadly' : id.startsWith('eq') ? 'eq' : 'dyn';
  return c.get(linkPath(oddOf(ch))) === 1 && c.get(`/config/linkcfg/${pref}`) === 1 ? ` (linked: channel ${ch % 2 ? ch + 1 : ch - 1} moves with it)` : '';
}

/** Preamp gain, trim, low cut, EQ, gate or compressor on an input channel. */
function resolveProcessing(rq, c, kind, n, no) {
  const id = rq.setting;
  const def = id === 'gain' ? GAIN : PROCESSING[id];
  if (kind !== 'ch') return no('Gain, EQ, gate and compressor can only be changed on input channels (ch/N) here.');
  if (rq.console === 'mon' && n === 7) return no("The monitor X32's channel 7 is the booth talkback; the bridge never changes it.");
  if (rq.bus) return no('bus is only for send settings.');
  if (def.band && !rq.band) return no('Say which EQ band, 1 to 4.');
  if (!def.band && rq.band) return no('band is only for the EQ band settings.');
  let path;
  if (id === 'gain') {
    const g = gainPath(c, rq.console, n);
    if (!g.path) return no(rq.console === 'foh' ? `Its preamp gain can't be changed here: ${g.why}.` : 'Preamp gain belongs to the FOH X32: change it there, or use trim on the monitor X32.');
    path = g.path;
  } else path = processingPath(n, id, rq.band);
  const cur = c.get(path);
  if (cur === undefined) return no("Its value now hasn't been read from the desk yet.");
  if ([rq.value, rq.choice, rq.change_db].filter(x => x !== undefined).length !== 1) return no('Give one of value, choice or change_db.');
  if (def.choices && rq.choice === undefined) return no(`Choose one of: ${def.choices.join(', ')}.`);
  if (!def.choices && rq.choice !== undefined) return no('This setting takes a number (value).');
  if (rq.change_db !== undefined && def.unit !== 'dB') return no('change_db is only for settings in dB.');
  const value = encodeSetting(def, rq.choice ?? rq.value ?? decodeSetting(def, cur) + rq.change_db);
  const range = def.choices ? def.choices.join(', ') : `${Math.min(def.min, def.max)} to ${Math.max(def.min, def.max)}${def.unit ? ` ${def.unit}` : ''}`;
  if (value === undefined) return no(`The X32 has ${range} for ${def.what.replace('#', rq.band)}.`);
  return procChange(rq.console, c, path, n, id, value, `Asked for: ${rq.reason}`);
}

function procChange(cid, c, path, n, id, value, reason) {
  const def = id === 'gain' ? GAIN : PROCESSING[id];
  const cur = c.get(path);
  const what = describe(path, p => c.get(p));
  const to = formatSetting(def, value);
  if (Math.abs(cur - value) < 1e-4) return { same: { what, reason: `already ${to}` } };
  let note = linkedNote(c, n, id);
  if (id === 'gain') note += ' (also heard in the in-ears and the livestream)';
  if (id === 'gate' && value === 1) note += ` (it stays shut below ${formatSetting(PROCESSING.gate_threshold, c.get(processingPath(n, 'gate_threshold')))})`;
  if (id === 'comp' && value === 1) note += ` (with ${formatSetting(PROCESSING.comp_makeup, c.get(processingPath(n, 'comp_makeup')))} make-up gain)`;
  return { change: { console: cid, path, value, what: `${cap(CONSOLE_LABEL[cid])}: ${what}, ${formatSetting(def, cur)} → ${to}${note}`, reason } };
}

/** Copy the low cut, EQ, gate or compressor of one channel onto another: all of it, or none when a step is too big. */
function copyProcessing(rq, consoles, { serviceLock, stepMaxDb }) {
  const c = consoles[rq.console];
  const [kind, num] = rq.target.split('/');
  const to = Number(num);
  const from = rq.from_channel;
  const label = `${cap(CONSOLE_LABEL[rq.console])}: copy to ${rq.target}`;
  const no = reason => ({ refused: [{ what: label, reason }], changes: [], same: [] });
  if (!isOnline(c)) return no(`The ${CONSOLE_LABEL[rq.console]} isn't connected.`);
  if (kind !== 'ch' || !from || !rq.parts) return no('Copying needs from_channel, parts, and a channel to copy to.');
  if (from === to) return no('Those are the same channel.');
  const changes = [];
  const same = [];
  for (const [id, band] of channelProcessing()) {
    if (!rq.parts.some(p => PARTS[p].includes(id))) continue;
    const path = processingPath(to, id, band);
    const value = c.get(processingPath(from, id, band));
    if (value === undefined || c.get(path) === undefined) return no("The two channels' settings haven't all been read yet.");
    const r = procChange(rq.console, c, path, to, id, value, `Copied from channel ${from}`);
    if (r.same) { same.push(r.same); continue; }
    const ok = check(r.change, { current: c.get(path), serviceLock, limits: { stepMaxDb, confirm: [], phantomLocked: [] }, get: p => c.get(p) });
    if (!ok.ok) return no(`${describe(path, p => c.get(p))}: ${ok.reason} A copy is all or nothing, so do this one at the desk.`);
    changes.push({ ...r.change, unit: unitOf(to, id) });
  }
  // Switched on only once the rest is in place.
  const last = x => (/\/(on|hpon)$/.test(x.path) && x.value === 1 ? 1 : 0);
  changes.sort((a, b) => last(a) - last(b));
  return { refused: [], changes, same: changes.length ? [] : [{ what: `Channel ${to}`, reason: `already matches channel ${from}` }] };
}

/** A name or colour change: the strip's config, within what the X32 holds. */
function resolveLabel(rq, c, kind, n, no) {
  if (rq.bus) return no('bus is only for send settings.');
  if (kind === 'mute_group') return no("Mute groups don't have names or colours.");
  if (kind === 'ch' && rq.console === 'mon' && n === 7) return no("The monitor X32's channel 7 is the booth talkback; the bridge never changes it.");
  const strip = { ch: `/ch/${two(n)}`, auxin: `/auxin/${two(n)}`, bus: `/bus/${two(n)}`, mtx: `/mtx/${two(n)}`, dca: `/dca/${n}`, main: '/main/st' }[kind];
  let path;
  let value;
  let from;
  let to;
  if (rq.setting === 'name') {
    if (typeof rq.name !== 'string') return no('Give the new name.');
    value = rq.name.trim();
    if (!NAME_OK.test(value)) return no('A name is at most 12 plain characters (letters, digits, spaces, punctuation).');
    path = `${strip}/config/name`;
    from = `"${c.get(path) ?? '?'}"`;
    to = `"${value}"`;
  } else {
    const i = COLORS.findIndex(x => x.id === rq.color);
    if (i < 0) return no(`A colour is one of: ${COLORS.map(x => x.id).join(', ')}.`);
    value = i;
    path = `${strip}/config/color`;
    from = formatValue('color', c.get(path));
    to = COLORS[i].label;
  }
  const what = describe(path, p => c.get(p));
  if (c.get(path) === value) return { same: { what, reason: `already ${to}` } };
  const note = rq.setting === 'name' ? ' (kept until another scene is recalled, unless a scene is saved)' : '';
  return { change: { console: rq.console, path, value, what: `${cap(CONSOLE_LABEL[rq.console])}: ${what}, ${from} → ${to}${note}`, reason: `Asked for: ${rq.reason}` } };
}

function formatOn(path, v) {
  if (path.startsWith('/config/mute/')) return v ? 'on (muting)' : 'off';
  if (/\/mix\/\d\d\/on$/.test(path)) return v ? 'send on' : 'send off';
  return v ? 'unmuted' : 'muted';
}

/** Scene steps → plan items, in order, with slots used earlier in the same plan kept free. */
function sceneSteps(steps, ctx, reason) {
  const out = [];
  const refused = [];
  const notes = [];
  const taken = { foh: new Set(), mon: new Set() };
  const recalled = new Set();
  for (const st of steps) {
    need(ctx.consoles, st.console);
    if (st.action === 'recall' && recalled.has(st.console)) { refused.push({ console: st.console, what: `${cap(CONSOLE_LABEL[st.console])}: scene ${st.slot}`, reason: 'Only one recall per console in a plan.' }); continue; }
    const sc = sceneChanges(ctx.consoles[st.console], st.console, { ...st, reason }, { taken: taken[st.console] });
    for (const c of sc.changes) {
      if (c.action === 'sceneLoad') recalled.add(c.console);
      taken[c.console].add(c.action === 'sceneCopy' ? c.to : c.slot);
    }
    out.push(...sc.changes);
    refused.push(...sc.refused);
    if (sc.note) notes.push(sc.note);
  }
  return { changes: out, refused, notes, recalled };
}

/** One patch change: a point and what feeds it, both in words. */
function resolveRouting(rq, consoles) {
  const c = consoles[rq.console];
  const no = reason => ({ refused: { what: `${cap(CONSOLE_LABEL[rq.console])}: routing ${rq.point}`, reason } });
  if (!isOnline(c)) return no(`The ${CONSOLE_LABEL[rq.console]} isn't connected.`);
  const path = pointPath(rq.point);
  if (!path) return no('There is no such patch point. Use ch/N, ch/N/main, ch/N/bus/N/tap, in/1-8, in/aux, user_in/N, user_out/N, card/1-8, aes50b/1-8, xlr/1-4, out/N, auxout/N or p16/N.');
  const { kind, values } = routingAt(path);
  const value = valueOf(kind, rq.from);
  if (value === undefined) return no(`"${rq.from}" isn't something it can take. ${values.length > 40 ? `For example: ${[...values.slice(0, 4), ...values.slice(33, 36), ...values.slice(-3)].join(', ')}` : `It takes: ${values.join(', ')}`}.`);
  const cur = c.get(path);
  const what = describe(path, p => c.get(p));
  if (cur === value) return { same: { what, reason: `already ${values[value]}` } };
  return { change: { console: rq.console, path, value, what: `${cap(CONSOLE_LABEL[rq.console])}: ${what}, ${values[cur] ?? '?'} → ${values[value]}`, reason: `Asked for: ${rq.reason}` } };
}

/** What a plan's patch changes do to each channel and output, as lines above the plan. */
function routingSteps(changes, consoles) {
  return ['foh', 'mon'].flatMap(cid => {
    const mine = changes.filter(x => x.console === cid && x.path && routingAt(x.path));
    if (!mine.length) return [];
    return pathChanges(consoles[cid], new Map(mine.map(x => [x.path, x.value])), ch => deskName(consoles[cid], ch)).map(detail => ({ title: cap(CONSOLE_LABEL[cid]), detail }));
  });
}

function proposeChanges({ title, changes = [], routing = [], save_scenes: saves = [] }, ctx) {
  if (!changes.length && !routing.length) throw new ToolError('Give changes, routing or both.');
  const out = [];
  const refused = [];
  const same = [];
  const seen = new Set();
  // A preamp is found through the patch, so gain on a channel this same plan patches elsewhere would turn up the old input.
  const patched = routing.map(rq => resolveRouting(rq, ctx.consoles));
  const edits = new Map(patched.filter(r => r.change).map(r => [`${r.change.console}|${r.change.path}`, r.change.value]));
  const moved = rq => {
    const c = ctx.consoles[rq.console];
    const ch = Number(String(rq.target).split('/')[1]);
    if (!edits.size || rq.setting !== 'gain' || !/^ch\/\d+$/.test(rq.target) || !isOnline(c)) return false;
    const after = { get: p => (edits.has(`${rq.console}|${p}`) ? edits.get(`${rq.console}|${p}`) : c.get(p)) };
    const src = d => { const i = channelInput(d, ch); return `${i.via?.label ?? i.source}`; };
    return src(c) !== src(after);
  };
  const resolved = changes.flatMap(rq => {
    if (moved(rq)) return [{ refused: { what: `${cap(CONSOLE_LABEL[rq.console])}: ${rq.target} gain`, reason: 'This plan also patches the channel to another input, and the gain belongs to the input. Apply the patch first, then ask for the gain.' } }];
    if (rq.setting !== 'copy_processing') return [resolveChange(rq, ctx.consoles)];
    const r = copyProcessing(rq, ctx.consoles, { serviceLock: ctx.lockState().on, stepMaxDb: ctx.limitsOf(rq.console).stepMaxDb });
    return [...r.refused.map(x => ({ refused: x })), ...r.same.map(x => ({ same: x })), ...r.changes.map(x => ({ change: x }))];
  });
  resolved.push(...patched);
  if (resolved.length > 120) throw new ToolError('That is more than 120 changes in one plan; ask for fewer.');
  for (const r of resolved) {
    if (r.refused) refused.push(r.refused);
    else if (r.same) same.push(r.same);
    else {
      const key = `${r.change.console}|${r.change.path}`;
      if (seen.has(key)) { refused.push({ what: r.change.what, reason: 'The same setting is asked for twice; only the first is kept.' }); continue; }
      seen.add(key);
      out.push(r.change);
    }
  }
  let sceneNote;
  // A scene without the routing it was asked for would mislead, so it isn't saved either (the rules do the same).
  const short = resolved.slice(resolved.length - routing.length).filter(r => r.refused).length;
  if (saves.length && short) {
    refused.push({ what: 'Saving the scene', reason: "Some of the routing was refused, so the scene isn't saved." });
  } else if (saves.length) {
    if (new Set(saves.map(x => x.console)).size !== saves.length) throw new ToolError('save_scenes takes at most one save per console.');
    const sc = sceneSteps(saves.map(x => ({ ...x, action: 'save' })), ctx, `Asked for: ${title}`);
    out.push(...sc.changes);
    refused.push(...sc.refused);
    sceneNote = sc.notes.join(' ');
  }
  if (!out.length) return { plan: null, refused, already_so: same, note: 'Nothing to propose.' };
  const plan = ctx.propose({ title: `Ask: ${title}`, steps: allowed => routingSteps(allowed, ctx.consoles), changes: out, refused });
  const paths = routingSteps(plan.changes, ctx.consoles);
  return {
    plan_id: plan.id,
    changes: plan.changes.map(c => c.what),
    ...(paths.length ? { signal_paths: paths.map(s => `${s.title}: ${s.detail}`) } : {}),
    refused: plan.refused,
    already_so: same,
    needs_tick: plan.confirmLive,
    note: `Nothing has changed yet. A person must review this plan and press Apply with the team PIN.${sceneNote ? ` ${sceneNote}` : ''}`
  };
}

function getScenes({ console: cid }, ctx) {
  const c = need(ctx.consoles, cid);
  const l = sceneList(c);
  if (!l.read) throw new ToolError(`The ${CONSOLE_LABEL[cid]}'s scene list hasn't been read yet.`);
  return { console: cid, scenes: l.scenes, selected_on_desk: l.current, empty_slots: 100 - l.scenes.length };
}

function proposeScene({ title, scenes, reason }, ctx) {
  const sc = sceneSteps(scenes, ctx, reason);
  if (!sc.changes.length) return { plan: null, refused: sc.refused, note: 'Nothing to propose.' };
  const auto = sc.changes.filter(c => c.action !== 'sceneCopy').map(c => `${CONSOLE_LABEL[c.console] === 'monitor X32' ? 'monitor' : 'FOH'} ${c.action === 'sceneLoad' ? `recall ${c.slot}` : `save "${c.name}"`}`).join(', ');
  const plan = ctx.propose({ title: `Ask: ${title || `Scenes: ${auto}`}`, changes: sc.changes, refused: sc.refused });
  return {
    plan_id: plan.id,
    changes: plan.changes.map(c => c.what),
    refused: plan.refused,
    needs_tick: plan.confirmLive,
    note: `Nothing has changed yet. A person must review this plan and press Apply with the team PIN.${sc.notes.length ? ` ${sc.notes.join(' ')}` : ''}${sc.recalled.size ? ' Undo after a recall only puts back mutes, faders, sends, names and colours.' : ''}`
  };
}

function proposeLink({ console: cid, channels, action }, ctx) {
  const c = need(ctx.consoles, cid);
  const r = planLink(c, cid, channels, action === 'link' ? 1 : 0);
  if (r.refused) return { plan: null, refused: [{ what: `${cap(action)} channels ${channels.join(' and ')} on the ${CONSOLE_LABEL[cid]}`, reason: r.refused }], already_so: [], note: 'Nothing to propose.' };
  if (r.same) return { plan: null, refused: [], already_so: [{ what: r.same, reason: 'nothing to change' }], note: 'Nothing to propose.' };
  const plan = ctx.propose({
    title: `Ask: ${cap(action)} channels ${r.change.ch} and ${r.change.ch + 1}`,
    steps: r.warnings.map(w => ({ detail: w })),
    changes: [r.change],
    refused: []
  });
  return {
    plan_id: plan.id,
    changes: plan.changes.map(x => x.what),
    refused: plan.refused,
    warnings: r.warnings,
    needs_tick: plan.confirmLive,
    note: 'Nothing has changed yet. A person must review this plan and press Apply with the team PIN. Tell them what will be overwritten.'
  };
}

function proposeButton({ button }, ctx) {
  const b = BUTTONS[button];
  if (!parseLocation(ctx.buttons?.[button])) throw new ToolError(`The ${b.label} button isn't set up in Settings → Companion, so press it on the Stream Deck.`);
  const cid = b.consoles[0];
  need(ctx.consoles, cid);
  const head = `Press "${b.label}" on the Stream Deck`;
  const plan = ctx.propose({
    title: button === 'waves' ? 'Ask: Turn on Waves' : `Ask: ${b.label}`,
    steps: button === 'waves' ? [{ detail: 'SuperRack has to be open with the Sunday session. If it\'s closed, applying opens it and stops there: check the session, then apply again. The bridge won\'t press if SuperRack or the USB card isn\'t ready. After the press it listens for channels 8–16 coming back.' }] : [],
    changes: [{ console: cid, action: 'deckPress', button, what: `${head}. ${b.does}`, done: head, reason: "The bridge can't undo it" }],
    refused: []
  });
  return { plan_id: plan.id, changes: plan.changes.map(x => x.what), refused: plan.refused, needs_tick: plan.confirmLive, note: 'Nothing has been pressed yet. A person must review this plan and press Apply with the team PIN.' };
}

/* ---------- run ---------- */

const RUN = {
  get_status: getStatus,
  get_setup: getSetup,
  get_channels: getChannels,
  get_processing: getProcessing,
  read_strip: readStrip,
  get_mix: getMix,
  get_routing: getRouting,
  get_meters: getMeters,
  get_history: getHistory,
  diagnose_signal_path: diagnoseTool,
  troubleshoot: troubleshootTool,
  get_scenes: getScenes,
  propose_changes: proposeChanges,
  propose_scene: proposeScene,
  propose_link: proposeLink,
  propose_button: proposeButton
};

/**
 * Run one tool.
 * @param {string} name
 * @param {object} input
 * @param {object} ctx
 * @param {{foh: object, mon: object}} ctx.consoles
 * @param {() => {on: boolean, why: string}} ctx.lockState
 * @param {(cid: string) => object} ctx.limitsOf
 * @param {object} [ctx.history]
 * @param {Function} [ctx.lastLevel]
 * @param {(setup: {title: string, changes: Array, refused: Array}) => object} ctx.propose  builds a plan through the rules
 * @returns {{ok: true, result: object} | {ok: false, error: string}}
 */
export function runTool(name, input, ctx) {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) return { ok: false, error: `There is no tool called ${name}.` };
  const errs = validate(tool.input_schema, input ?? {});
  if (errs.length) return { ok: false, error: errs.join('; ') };
  try {
    // A plan remembers the request it came from, so it can be saved as a flow.
    const from = ctx.propose ? { ...ctx, propose: setup => ctx.propose({ ...setup, source: { tool: name, input: input ?? {} } }) } : ctx;
    return { ok: true, result: RUN[name](input ?? {}, from) };
  } catch (e) {
    if (e instanceof ToolError) return { ok: false, error: e.message };
    throw e;
  }
}

/** Read from the desks what a plan or tool needs and the bridge doesn't keep a copy of. */
export async function refreshListed(paths, consoles) {
  await Promise.all(['foh', 'mon'].map(cid => {
    // A compressor is judged with the make-up gain it has stored, so that is read along with its switch.
    const mine = [...new Set(paths.filter(x => x.console === cid && x.path).flatMap(x => (/\/dyn\/(on|mgain)$/.test(x.path) ? [x.path.replace(/\w+$/, 'on'), x.path.replace(/\w+$/, 'mgain')] : [x.path])))].filter(p => CATALOGUE.has(p));
    return mine.length && isOnline(consoles[cid]) ? consoles[cid].readExtra?.(mine) : null;
  }));
}

/** runTool, after reading what the tool needs from the desk. */
export async function runToolLive(name, input, ctx) {
  const tool = TOOLS.find(t => t.name === name);
  if (tool && !validate(tool.input_schema, input ?? {}).length) {
    const paths = name === 'read_strip' ? entriesOf(input.target).map(e => ({ console: input.console, path: e.path }))
      : name === 'propose_changes' ? (input.changes ?? []).map(rq => ({ console: rq.console, path: entryFor(rq)?.path })).filter(x => x.path) : [];
    if (paths.length) await refreshListed(paths, ctx.consoles);
  }
  return runTool(name, input, ctx);
}

/** The tool list as an AI provider wants it (name, description, input schema). */
export const toolSpecs = () => TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));

/**
 * A get_mix result in plain words, for the simple reader ("What's in Yellow's mix?") when no AI
 * answers. What is sent in, loudest first; then what is in but can't be heard, and why.
 * @param {ReturnType<typeof getMix>} m
 * @param {string} label  e.g. "Yellow's in-ear"
 */
export function describeMix(m, label) {
  const dB = v => (v === null ? '-∞' : `${v > 0 ? '+' : ''}${v} dB`);
  const who = s => `${s.name ? `${s.name} ` : ''}(ch ${s.channel})`;
  const head = `${label[0].toUpperCase()}${label.slice(1)} is monitor mix ${m.stereo_pair ? `${m.stereo_pair[0]}-${m.stereo_pair[1]}` : m.bus}${m.name ? ` ("${m.name}")` : ''}`;
  const master = m.master.muted === null ? '' : m.master.muted ? ': the mix itself is MUTED' : `: the mix is at ${dB(m.master.fader_db)}`;
  const heard = m.sends.filter(s => s.send_on && s.level_db !== null && !s.channel_muted).sort((a, b) => b.level_db - a.level_db);
  const silent = m.sends.filter(s => s.send_on && s.level_db !== null && s.channel_muted);
  // One line per channel, loudest first, so it can be skimmed on a phone.
  const lines = [`${head}${master}.`];
  if (heard.length) lines.push('In the mix:', ...heard.map(s => `• ${who(s)}: ${dB(s.level_db)}`));
  else lines.push('Nothing is sent into it right now.');
  if (silent.length) lines.push('Sent, but the channel is Muted:', ...silent.map(s => `• ${who(s)}`));
  if (m.outputs?.length) lines.push(`It goes out on ${m.outputs.join(', ')}.`);
  return lines.join('\n');
}
