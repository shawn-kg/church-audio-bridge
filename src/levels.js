// The Levels page: every channel and every mix on both X32s, with a fader and a mute (or send on/off)
// for each. Moves are proposed as a plan and go through the same rules, PIN and undo as Start up.
// Gain, 48V, routing and EQ are not offered: they stay on the desk and the iPad.
import { CHANNELS, IN_EARS, WEDGES } from './knowledge/setup.js';
import { faderToDb, formatDb, quantize } from './x32/law.js';
import { movesTogether } from './link.js';

const two = n => String(n).padStart(2, '0');
const CONSOLE_LABEL = { foh: 'FOH X32', mon: 'Monitor X32' };
/** The monitor X32's channel 7 is the booth talkback: never offered here. */
const untouchable = (consoleId, ch) => consoleId === 'mon' && ch === 7;

/** Mixes we know by name, from the church's setup (monitor X32 buses). */
const KNOWN = { mon: {} };
for (const e of Object.values(IN_EARS)) KNOWN.mon[e.bus] = `${e.label} in-ear`;
for (const w of Object.values(WEDGES)) KNOWN.mon[w.bus] = w.label;

/** Odd bus numbers whose pair is stereo-linked on this console. */
export function busLinks(client) {
  const out = new Set();
  for (let b = 1; b <= 15; b += 2) if (client.get(`/config/buslink/${b}-${b + 1}`) === 1) out.add(b);
  return out;
}

/** Odd channel numbers whose pair is linked with faders, mutes and sends moving together. */
export function channelLinks(client) {
  const out = new Set();
  for (let c = 1; c <= 31; c += 2) if (movesTogether(p => client.get(p), c)) out.add(c);
  return out;
}

/** A bus and its partner if linked: [odd] or [odd, even]. */
const pairOf = (b, links) => (links.has(b) ? [b, b + 1] : b % 2 === 0 && links.has(b - 1) ? [b - 1, b] : [b]);

/**
 * Every mix on the connected consoles: each board's channel faders, then its buses
 * (a linked pair shows once, as the odd bus).
 * @param {{foh?: object, mon?: object}} consoles  only synced consoles are listed
 */
export function listMixes(consoles) {
  const out = [];
  for (const id of ['foh', 'mon']) {
    const c = consoles[id];
    if (!c?.synced) continue;
    out.push({ id: `${id}-ch`, console: id, group: CONSOLE_LABEL[id], label: `${id === 'foh' ? 'FOH' : 'Monitor'} channel faders` });
    const links = busLinks(c);
    for (let b = 1; b <= 16; b++) {
      const pair = pairOf(b, links);
      if (pair[0] !== b) continue; // the even half of a linked pair
      const known = pair.map(n => KNOWN[id]?.[n]).filter(Boolean);
      const name = pair.map(n => c.get(`/bus/${two(n)}/config/name`)).find(Boolean);
      const busWord = pair.length === 2 ? `Bus ${pair[0]}–${pair[1]} (stereo)` : `Bus ${b}`;
      const label = known.length ? `${known.join(' / ')} · ${busWord}` : `${busWord}${name ? ` · ${name}` : ''}`;
      out.push({ id: `${id}-bus-${b}`, console: id, group: CONSOLE_LABEL[id], label, bus: b, pair });
    }
  }
  return out;
}

export const mixOf = (id, consoles) => listMixes(consoles).find(m => m.id === id);

// The desk's own name first, so a rename shows straight away; the stage list only fills a blank.
const channelName = (client, ch) => {
  const v = client.get(`/ch/${two(ch)}/config/name`);
  const own = typeof v === 'string' ? v.trim() : '';
  return (own && !/^ch\s*\d+$/i.test(own) ? own : '') || CHANNELS[ch]?.name || `Channel ${ch}`;
};
const auxName = (client, a) => (a === 5 || a === 6 ? `Spotify ${a === 5 ? 'L' : 'R'}` : client.get(`/auxin/${two(a)}/config/name`) || '');

/**
 * The rows for one mix. Each row has a level (`path`) and an on/off (`onPath`):
 * on a channel-fader mix that's the channel mute; on a bus mix it's that channel's send to the bus.
 */
export function strips(mix, client) {
  const rows = [];
  const row = r => rows.push({ ...r, value: client.get(r.path), on: client.get(r.onPath) });
  // A linked pair of channels is one row, and only its odd channel is written.
  const links = channelLinks(client);
  const skip = ch => untouchable(mix.console, ch) || (ch % 2 === 0 && links.has(ch - 1));
  const chLabel = ch => (links.has(ch) ? `${ch}-${ch + 1} · ${channelName(client, ch)} / ${channelName(client, ch + 1)}` : `${ch} · ${channelName(client, ch)}`);
  if (!mix.bus) {
    for (let ch = 1; ch <= 32; ch++) {
      if (skip(ch)) continue;
      const p = `/ch/${two(ch)}/mix`;
      row({ ch, label: chLabel(ch), path: `${p}/fader`, onPath: `${p}/on`, onKind: 'mute', maxDb: 5 });
    }
    for (let a = 1; a <= 8; a++) {
      const p = `/auxin/${two(a)}/mix`;
      const name = auxName(client, a);
      row({ label: `Aux In ${a}${name ? ` · ${name}` : ''}`, path: `${p}/fader`, onPath: `${p}/on`, onKind: 'mute', maxDb: 5, section: a === 1 ? 'Aux inputs' : undefined });
    }
    // DCAs: easy to leave muted or down, since nothing on the channel itself shows it.
    for (let d = 1; d <= 8; d++) {
      const name = client.get(`/dca/${d}/config/name`);
      row({ label: `DCA ${d}${name ? ` · ${name}` : ''}`, path: `/dca/${d}/fader`, onPath: `/dca/${d}/on`, onKind: 'mute', maxDb: 5, section: d === 1 ? 'DCAs' : undefined });
    }
    row({ label: 'Main L/R', path: '/main/st/mix/fader', onPath: '/main/st/mix/on', onKind: 'mute', maxDb: 0, master: true });
    return rows;
  }
  const b = two(mix.bus);
  for (let ch = 1; ch <= 32; ch++) {
    if (skip(ch)) continue;
    const p = `/ch/${two(ch)}/mix`;
    row({ ch, label: chLabel(ch), path: `${p}/${b}/level`, onPath: `${p}/${b}/on`, onKind: 'send', maxDb: 5, channelMuted: client.get(`${p}/on`) === 0 });
  }
  row({ label: `${mix.label.split(' · ')[0]} master`, path: `/bus/${b}/mix/fader`, onPath: `/bus/${b}/mix/on`, onKind: 'mute', maxDb: 5, master: true });
  return rows;
}

const onWord = (kind, v) => (kind === 'send' ? (v ? 'send on' : 'send off') : v ? 'unmuted' : 'muted');

/**
 * Turn requested moves into plan changes. Only levels and on/off buttons shown on the Levels page are accepted.
 * @param {Array<{mix: string, path: string, value: number}>} moves
 * @param {{foh: object, mon: object}} consoles
 */
export function buildLevels(moves, consoles) {
  const changes = [];
  const refused = [];
  const mixesUsed = [];
  const mixes = listMixes(consoles);
  for (const mv of moves) {
    const mix = mixes.find(m => m.id === mv.mix);
    const client = mix && consoles[mix.console];
    const row = client && strips(mix, client).find(r => r.path === mv.path || r.onPath === mv.path);
    if (!row) { refused.push({ what: String(mv.path), reason: 'Not a fader or button on the Levels page.' }); continue; }
    const isOn = mv.path === row.onPath;
    const name = row.master ? `${CONSOLE_LABEL[mix.console]}: ${row.label}` : `${mix.label.split(' · ')[0]}: ${row.label}`;
    let value;
    let what;
    if (isOn) {
      value = Number(mv.value);
      if (value !== 0 && value !== 1) { refused.push({ what: name, reason: 'On/off must be 0 or 1.' }); continue; }
      if (row.on === value) continue;
      what = `${name} ${onWord(row.onKind, value)}`;
    } else {
      value = quantize(row.path, Number(mv.value));
      if (!Number.isFinite(value)) { refused.push({ what: name, reason: 'Not a number.' }); continue; }
      if (row.value !== undefined && Math.abs(quantize(row.path, row.value) - value) < 1e-9) continue;
      const from = row.value === undefined ? '?' : formatDb(faderToDb(row.value));
      what = `${name}, ${from} → ${formatDb(faderToDb(value))}`;
    }
    const used = mix.label.split(' · ')[0];
    if (!mixesUsed.includes(used)) mixesUsed.push(used);
    const note = !isOn && row.onKind === 'send' && row.on === 0 ? ' (this send is off)' : !isOn && row.on === 0 ? ' (muted)' : '';
    changes.push({ console: mix.console, path: mv.path, value, what, reason: `Set on the Levels page${note}` });
  }
  return { title: `Levels: ${mixesUsed.join(', ') || 'no changes'}`, changes, refused };
}
