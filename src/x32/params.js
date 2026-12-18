// The console settings the bridge mirrors, and how to describe them to people.
import { faderToDb, gainToDb, formatDb } from './law.js';
import { IN_BLOCKS, OUT_BLOCKS, AUX_IN_BLOCKS, OUT_LOCAL_A, OUT_LOCAL_B, OUT_POS, sourceName, outSrcName, userSourceName, insertName, TAPS, gateThrDb, dynThrDb, trimDb } from './patch.js';

const two = n => String(n).padStart(2, '0');
const three = n => String(n).padStart(3, '0');

/**
 * Every setting the bridge keeps a live copy of.
 * kind: on | fader | send | sendOn | name | color | gain | phantom | toMain | dca | muteGrp | muteGroup | link
 *       and, read only (the bridge never writes them): routeIn | routeOut | routeSwitch | source | trim |
 *       gateOn | gateThr | dynOn | dynThr | insertOn | insertSel | tap | outSrc | outPos | haIndex
 *       routeIn | routeAuxIn | routeOut | routeLocalA | routeLocalB | userIn | userOut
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
    // Where the channel's signal comes from, and the processing that can silence it.
    add(`${p}/config/source`, 'i', 'source');
    add(`${p}/preamp/trim`, 'f', 'trim');
    add(`${p}/gate/on`, 'i', 'gateOn');
    add(`${p}/gate/thr`, 'f', 'gateThr');
    add(`${p}/dyn/on`, 'i', 'dynOn');
    add(`${p}/dyn/thr`, 'f', 'dynThr');
    add(`${p}/insert/on`, 'i', 'insertOn');
    add(`${p}/insert/sel`, 'i', 'insertSel');
    // Where each pair of bus sends is taken from (pre or post fader): set on the odd bus.
    for (let b = 1; b <= 15; b += 2) add(`${p}/mix/${two(b)}/type`, 'i', 'tap');
    for (let b = 1; b <= 16; b++) {
      add(`${p}/mix/${two(b)}/on`, 'i', 'sendOn');
      add(`${p}/mix/${two(b)}/level`, 'f', 'send');
    }
  }
  for (let a = 1; a <= 8; a++) {
    const p = `/auxin/${two(a)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/config/color`, 'i', 'color');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
    add(`${p}/grp/dca`, 'i', 'dca');
    add(`${p}/grp/mute`, 'i', 'muteGrp');
  }
  for (let b = 1; b <= 16; b++) {
    const p = `/bus/${two(b)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/config/color`, 'i', 'color');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
    add(`${p}/mix/st`, 'i', 'toMain');
    add(`${p}/grp/dca`, 'i', 'dca');
    add(`${p}/grp/mute`, 'i', 'muteGrp');
  }
  for (let m = 1; m <= 6; m++) {
    const p = `/mtx/${two(m)}`;
    add(`${p}/config/name`, 's', 'name');
    add(`${p}/config/color`, 'i', 'color');
    add(`${p}/mix/on`, 'i', 'on');
    add(`${p}/mix/fader`, 'f', 'fader');
  }
  // Stereo-linked bus pairs: the odd bus's sends drive both sides (Maillot, /config/buslink).
  for (let b = 1; b <= 15; b += 2) add(`/config/buslink/${b}-${b + 1}`, 'i', 'link');
  add('/main/st/config/name', 's', 'name');
  add('/main/st/config/color', 'i', 'color');
  add('/main/st/mix/on', 'i', 'on');
  add('/main/st/mix/fader', 'f', 'fader');
  for (let d = 1; d <= 8; d++) {
    add(`/dca/${d}/config/name`, 's', 'name');
    add(`/dca/${d}/config/color`, 'i', 'color');
    add(`/dca/${d}/on`, 'i', 'on');
    add(`/dca/${d}/fader`, 'f', 'fader');
  }
  // The patch: which inputs feed channels 1–32, and what goes out of each port.
  add('/config/routing/routswitch', 'i', 'routeSwitch');
  for (const blk of ['1-8', '9-16', '17-24', '25-32']) add(`/config/routing/IN/${blk}`, 'i', 'routeIn');
  add('/config/routing/IN/AUX', 'i', 'routeAuxIn');
  for (const port of ['AES50A', 'AES50B']) for (const blk of ['1-8', '9-16', '17-24', '25-32', '33-40', '41-48']) add(`/config/routing/${port}/${blk}`, 'i', 'routeOut');
  for (const blk of ['1-8', '9-16', '17-24', '25-32']) add(`/config/routing/CARD/${blk}`, 'i', 'routeOut');
  for (const blk of ['1-4', '9-12']) add(`/config/routing/OUT/${blk}`, 'i', 'routeLocalA');
  for (const blk of ['5-8', '13-16']) add(`/config/routing/OUT/${blk}`, 'i', 'routeLocalB');
  // User routing: the "UIN" and "UOUT" blocks above pick single signals from these.
  for (let i = 1; i <= 32; i++) add(`/config/userrout/in/${two(i)}`, 'i', 'userIn');
  for (let i = 1; i <= 48; i++) add(`/config/userrout/out/${two(i)}`, 'i', 'userOut');
  for (let o = 1; o <= 16; o++) add(`/outputs/main/${two(o)}/src`, 'i', 'outSrc');
  for (let o = 1; o <= 6; o++) add(`/outputs/aux/${two(o)}/src`, 'i', 'outSrc');
  for (let o = 1; o <= 16; o++) add(`/outputs/p16/${two(o)}/src`, 'i', 'outSrc');
  // Where each output is taken from (before or after the mute and fader).
  for (const [kind, count] of [['main', 16], ['aux', 6], ['p16', 16]]) for (let o = 1; o <= count; o++) add(`/outputs/${kind}/${two(o)}/pos`, 'i', 'outPos');
  // The preamp actually feeding channels 1–32 (00–31) and aux ins (32–39); -1 when it isn't a preamp.
  for (let i = 0; i < 40; i++) add(`/-ha/${two(i)}/index`, 'i', 'haIndex');
  // The scenes stored on the console (slots 000–099): name, notes, and whether the slot is used.
  for (let n = 0; n < 100; n++) {
    add(`/-show/showfile/scene/${three(n)}/name`, 's', 'sceneName');
    add(`/-show/showfile/scene/${three(n)}/notes`, 's', 'sceneNotes');
    add(`/-show/showfile/scene/${three(n)}/hasdata`, 'i', 'sceneHas');
  }
  add('/-show/prepos/current', 'i', 'sceneCurrent');
  // Mute groups: when one is on, every channel, aux in and bus assigned to it is muted.
  for (let g = 1; g <= 6; g++) add(`/config/mute/${g}`, 'i', 'muteGroup');
  if (headamps) {
    // 000–031 local inputs, 032–079 AES50 A, 080–127 AES50 B (stage boxes).
    for (let h = 0; h < 128; h++) {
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
  if (path === '/config/routing/routswitch') return 'Input routing (record or playback)';
  const rin = path.match(/^\/config\/routing\/IN\/(.+)$/);
  if (rin) return `Input routing, ${rin[1] === 'AUX' ? 'aux ins' : `inputs ${rin[1]}`}`;
  const rout = path.match(/^\/config\/routing\/(AES50A|AES50B|CARD|OUT)\/(.+)$/);
  if (rout) return `${{ AES50A: 'AES50 A', AES50B: 'AES50 B', CARD: 'Card', OUT: 'Outputs' }[rout[1]]} ${rout[2]} routing`;
  const out = path.match(/^\/outputs\/(main|aux|p16)\/(\d+)\/(src|pos)$/);
  if (out) return `${{ main: 'Output', aux: 'Aux out', p16: 'P16 out' }[out[1]]} ${Number(out[2])} ${out[3] === 'src' ? 'source' : 'tap point'}`;
  const ur = path.match(/^\/config\/userrout\/(in|out)\/(\d+)$/);
  if (ur) return `User ${ur[1]} ${Number(ur[2])}`;
  const sc = path.match(/^\/-show\/showfile\/scene\/(\d+)\/(name|notes|hasdata)$/);
  if (sc) return `Scene ${Number(sc[1])} ${{ name: 'name', notes: 'notes', hasdata: 'saved' }[sc[2]]}`;
  if (path === '/-show/prepos/current') return 'Scene selected on the desk';
  const ha = path.match(/^\/-ha\/(\d+)\/index$/);
  if (ha) return `Preamp feeding ${Number(ha[1]) < 32 ? `ch ${Number(ha[1]) + 1}` : `aux in ${Number(ha[1]) - 31}`}`;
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
  if (path.endsWith('/config/source')) return `${who} input source`;
  if (path.endsWith('/preamp/trim')) return `${who} trim`;
  if (path.endsWith('/gate/on')) return `${who} gate on/off`;
  if (path.endsWith('/gate/thr')) return `${who} gate threshold`;
  if (path.endsWith('/dyn/on')) return `${who} compressor on/off`;
  if (path.endsWith('/dyn/thr')) return `${who} compressor threshold`;
  if (path.endsWith('/insert/on')) return `${who} insert on/off`;
  if (path.endsWith('/insert/sel')) return `${who} insert`;
  const tap = path.match(/\/mix\/(\d+)\/type$/);
  if (tap) return `${who} sends to buses ${Number(tap[1])}–${Number(tap[1]) + 1}: tap point`;
  if (path.endsWith('/config/name')) return `${who} name`;
  if (path.endsWith('/config/color')) return `${who} colour`;
  if (path.endsWith('/gain')) return `${who} preamp gain`;
  if (path.endsWith('/phantom')) return `${who} 48V`;
  if (path.endsWith('/on')) return `${who} mute`;
  if (path.endsWith('/fader')) return `${who} fader`;
  return `${who} ${path}`;
}

/** The X32's 16 strip colours, in order (0–15). The "inverted" ones light the whole scribble strip. */
export const COLORS = [
  { id: 'off', label: 'off (black)' }, { id: 'red', label: 'red' }, { id: 'green', label: 'green' }, { id: 'yellow', label: 'yellow' },
  { id: 'blue', label: 'blue' }, { id: 'magenta', label: 'magenta' }, { id: 'cyan', label: 'cyan' }, { id: 'white', label: 'white' },
  { id: 'off_inv', label: 'off, inverted' }, { id: 'red_inv', label: 'red, inverted' }, { id: 'green_inv', label: 'green, inverted' }, { id: 'yellow_inv', label: 'yellow, inverted' },
  { id: 'blue_inv', label: 'blue, inverted' }, { id: 'magenta_inv', label: 'magenta, inverted' }, { id: 'cyan_inv', label: 'cyan, inverted' }, { id: 'white_inv', label: 'white, inverted' }
];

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
      return value ? 'unmuted' : 'muted';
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
    case 'gateOn':
    case 'dynOn':
    case 'insertOn':
      return value ? 'on' : 'off';
    case 'routeSwitch':
      return value ? 'playback' : 'record';
    case 'routeIn':
      return IN_BLOCKS[value] ?? String(value);
    case 'routeOut':
      return OUT_BLOCKS[value] ?? String(value);
    case 'routeAuxIn':
      return AUX_IN_BLOCKS[value] ?? String(value);
    case 'routeLocalA':
      return OUT_LOCAL_A[value] ?? String(value);
    case 'routeLocalB':
      return OUT_LOCAL_B[value] ?? String(value);
    case 'userIn':
    case 'userOut':
      return userSourceName(value);
    case 'outPos':
      return OUT_POS[value] ?? String(value);
    case 'source':
      return sourceName(value);
    case 'outSrc':
      return outSrcName(value);
    case 'insertSel':
      return insertName(value);
    case 'tap':
      return TAPS[value] ?? String(value);
    case 'gateThr':
      return formatDb(gateThrDb(value));
    case 'dynThr':
      return formatDb(dynThrDb(value));
    case 'trim':
      return formatDb(trimDb(value));
    case 'color':
      return COLORS[value]?.label ?? String(value);
    case 'sceneHas':
      return value ? 'yes' : 'empty';
    case 'haIndex':
      return value < 0 ? 'none' : `preamp ${value}`;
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
  if (['routeIn', 'routeAuxIn', 'routeOut', 'routeLocalA', 'routeLocalB', 'routeSwitch', 'userIn', 'userOut', 'source', 'outSrc', 'outPos', 'tap'].includes(kind)) return 'Patch and routing';
  if (['gateOn', 'gateThr', 'dynOn', 'dynThr', 'insertOn', 'insertSel', 'trim'].includes(kind)) return 'Gate, compressor and inserts';
  if (kind === 'name' || kind === 'color') return 'Names and colours';
  if (kind === 'sceneName' || kind === 'sceneNotes' || kind === 'sceneHas' || kind === 'sceneCurrent') return 'Scenes';
  return 'Other';
}
