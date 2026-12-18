// The console settings the bridge mirrors, and how to describe them to people.
import { faderToDb, gainToDb, formatDb } from './law.js';

const two = n => String(n).padStart(2, '0');
const three = n => String(n).padStart(3, '0');

/**
 * Every setting the bridge keeps a live copy of.
 * kind: on | fader | send | sendOn | name | color | gain | phantom | toMain | dca | muteGrp | muteGroup | link
 * @param {{headamps?: boolean}} opts  headamps: read preamp gain and 48V (the FOH console owns the preamps)
 * @returns {Array<{path: string, type: 'i'|'f'|'s', kind: string}>}
 */
export function mirroredParams({ headamps = false } = {}) {
  const list = [];
  const add = (path, type, kind) => list.push({ path, type, kind });
  for (let c = 1; c <= 32; c++) {
    const p = `/ch/${two(c)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/config/color`, 'i', 'color');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
    add(`${p}/mix/st`, 'i', 'toMain');
    add(`${p}/grp/dca`, 'i', 'dca');
    add(`${p}/grp/mute`, 'i', 'muteGrp');
    for (let b = 1; b <= 16; b++) {
      add(`${p}/mix/${two(b)}/on`, 'i', 'sendOn');
      add(`${p}/mix/${two(b)}/level`, 'f', 'send');
    }
  }
  for (let a = 1; a <= 8; a++) {
    const p = `/auxin/${two(a)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
    add(`${p}/grp/dca`, 'i', 'dca');
    add(`${p}/grp/mute`, 'i', 'muteGrp');
  }
  for (let b = 1; b <= 16; b++) {
    const p = `/bus/${two(b)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
    add(`${p}/mix/st`, 'i', 'toMain');
    add(`${p}/grp/dca`, 'i', 'dca');
    add(`${p}/grp/mute`, 'i', 'muteGrp');
  }
  for (let m = 1; m <= 6; m++) {
    const p = `/mtx/${two(m)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
  }
  // Stereo-linked bus pairs: the odd bus's sends drive both sides (Maillot, /config/buslink).
  for (let b = 1; b <= 15; b += 2) add(`/config/buslink/${b}-${b + 1}`, 'i', 'link');
  add('/main/st/mix/on', 'i', 'on');
  add('/main/st/mix/fader', 'f', 'fader');
  for (let d = 1; d <= 8; d++) {
    add(`/dca/${d}/config/name`, 's', 'name');
    add(`/dca/${d}/on`, 'i', 'on');
    add(`/dca/${d}/fader`, 'f', 'fader');
  }
  // Mute groups: when one is on, every channel, aux in and bus assigned to it is muted.
  for (let g = 1; g <= 6; g++) add(`/config/mute/${g}`, 'i', 'muteGroup');
  if (headamps) {
    for (let h = 0; h < 32; h++) {
      add(`/headamp/${three(h)}/gain`, 'f', 'gain');
      add(`/headamp/${three(h)}/phantom`, 'i', 'phantom');
    }
  }
  return list;
}

/** The strip a path belongs to, e.g. "/ch/13/mix/05/level" -> { strip: "ch", n: 13 }. */
export function stripOf(path) {
  let m = path.match(/^\/(ch|auxin|bus|mtx)\/(\d+)\//);
  if (m) return { strip: m[1], n: Number(m[2]) };
  m = path.match(/^\/dca\/(\d+)\//);
  if (m) return { strip: 'dca', n: Number(m[1]) };
  m = path.match(/^\/headamp\/(\d+)\//);
  if (m) return { strip: 'ch', n: Number(m[1]) + 1 };
  if (path.startsWith('/main/st/')) return { strip: 'main', n: 0 };
  return null;
}

const STRIP_WORD = { ch: 'Ch', auxin: 'Aux in', bus: 'Bus', mtx: 'Matrix', dca: 'DCA', main: 'Main' };

/**
 * Describe a setting for the change log, using the console's own channel names where it has them.
 * @param {string} path
 * @param {(path: string) => any} lookup  reads a mirrored value (for names)
 */
export function describe(path, lookup = () => undefined) {
  const link = path.match(/^\/config\/buslink\/(\d+)-(\d+)$/);
  if (link) return `Buses ${link[1]}–${link[2]} stereo link`;
  const mg = path.match(/^\/config\/mute\/(\d)$/);
  if (mg) return `Mute group ${mg[1]}`;
  const s = stripOf(path);
  if (!s) return path;
  let who;
  if (s.strip === 'main') who = 'Main L/R';
  else {
    const namePath = s.strip === 'dca' ? `/dca/${s.n}/config/name` : `/${s.strip}/${two(s.n)}/config/name`;
    const name = lookup(namePath);
    const plain = `${STRIP_WORD[s.strip]} ${s.n}`;
    const useful = name && name.replace(/\s+/g, '').toLowerCase() !== plain.replace(/\s+/g, '').toLowerCase();
    who = `${plain}${useful ? ` (${name})` : ''}`;
  }
  const send = path.match(/\/mix\/(\d+)\/(level|on)$/);
  if (send) {
    const bus = Number(send[1]);
    const busName = lookup(`/bus/${two(bus)}/config/name`);
    const target = `bus ${bus}${busName ? ` (${busName})` : ''}`;
    return `${who} send to ${target}${send[2] === 'on' ? ' on/off' : ''}`;
  }
  if (path.endsWith('/mix/st')) return `${who} to main L/R`;
  if (path.endsWith('/grp/dca')) return `${who} DCA assignment`;
  if (path.endsWith('/grp/mute')) return `${who} mute group assignment`;
  if (path.endsWith('/config/name')) return `${who} name`;
  if (path.endsWith('/config/color')) return `${who} colour`;
  if (path.endsWith('/gain')) return `${who} preamp gain`;
  if (path.endsWith('/phantom')) return `${who} 48V`;
  if (path.endsWith('/on')) return `${who} mute`;
  if (path.endsWith('/fader')) return `${who} fader`;
  return `${who} ${path}`;
}

/** DCA numbers (1–8) in a channel's DCA assignment bitmask. */
export function dcaList(mask) {
  const out = [];
  for (let d = 0; d < 8; d++) if (mask & (1 << d)) out.push(d + 1);
  return out;
}

/** Mute group numbers (1–6) in a mute group assignment bitmask. */
export function muteGroupList(mask) {
  const out = [];
  for (let g = 0; g < 6; g++) if (mask & (1 << g)) out.push(g + 1);
  return out;
}

/** Turn a raw value into words for people, by the kind of setting. */
export function formatValue(kind, value) {
  if (value === undefined || value === null) return '—';
  switch (kind) {
    case 'on':
      return value ? 'on' : 'muted';
    case 'link':
      return value ? 'linked' : 'not linked';
    case 'sendOn':
    case 'phantom':
    case 'toMain':
      return value ? 'on' : 'off';
    case 'dca': {
      const list = dcaList(value);
      return list.length ? `DCA ${list.join(', ')}` : 'none';
    }
    case 'muteGroup':
      return value ? 'on (muting)' : 'off';
    case 'muteGrp': {
      const list = muteGroupList(value);
      return list.length ? `mute group ${list.join(', ')}` : 'none';
    }
    case 'fader':
    case 'send':
      return formatDb(faderToDb(value));
    case 'gain':
      return formatDb(gainToDb(value));
    default:
      return String(value);
  }
}

/** Group a setting into a category for the weekly summary. */
export function categoryOf(kind) {
  if (kind === 'gain' || kind === 'phantom') return 'Preamp gain and 48V';
  if (kind === 'send' || kind === 'sendOn') return 'Sends (in-ears, wedges, P16s, effects)';
  if (kind === 'on' || kind === 'toMain' || kind === 'dca' || kind === 'link' || kind === 'muteGroup' || kind === 'muteGrp') return 'Mutes and routing';
  if (kind === 'fader') return 'Faders';
  if (kind === 'name' || kind === 'color') return 'Names and colours';
  return 'Other';
}
