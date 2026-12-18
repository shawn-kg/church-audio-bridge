// The Levels page: faders for the FOH channels and for each in-ear and wedge mix on the monitor X32.
// Moves are proposed as a plan and go through the same rules, PIN and undo as Start up.
import { CHANNELS, IN_EARS, WEDGES } from './knowledge/setup.js';
import { faderToDb, formatDb, quantize } from './x32/law.js';

const two = n => String(n).padStart(2, '0');
/** The monitor X32's channel 7 is the booth talkback: never offered here either. */
const BOOTH_TALKBACK_MON = 7;

export const MIXES = [
  { id: 'foh', label: 'FOH channel faders', console: 'foh' },
  ...Object.entries(IN_EARS).map(([id, e]) => ({ id, label: `${e.label} in-ear`, console: 'mon', bus: e.bus })),
  ...Object.entries(WEDGES).map(([id, w]) => ({ id: `wedge-${id}`, label: w.label, console: 'mon', bus: w.bus }))
];

export const mixOf = id => MIXES.find(m => m.id === id);

const channelName = (client, ch) => CHANNELS[ch]?.name || client.get(`/ch/${two(ch)}/config/name`) || `Channel ${ch}`;

/** The faders for one mix, with their current values on the console. */
export function strips(mix, client) {
  const rows = [];
  for (let ch = 1; ch <= 32; ch++) {
    if (mix.console === 'mon' && ch === BOOTH_TALKBACK_MON) continue;
    const base = `/ch/${two(ch)}/mix`;
    const path = mix.bus ? `${base}/${two(mix.bus)}/level` : `${base}/fader`;
    rows.push({
      path,
      ch,
      label: `${ch} · ${channelName(client, ch)}`,
      value: client.get(path),
      muted: client.get(`${base}/on`) === 0,
      sendOff: mix.bus ? client.get(`${base}/${two(mix.bus)}/on`) === 0 : false
    });
  }
  if (mix.bus) {
    const path = `/bus/${two(mix.bus)}/mix/fader`;
    rows.push({ path, label: `${mix.label} master`, value: client.get(path), muted: client.get(`/bus/${two(mix.bus)}/mix/on`) === 0, master: true });
  }
  return rows;
}

/**
 * Turn requested fader moves into plan changes. Only faders shown on the Levels page are accepted.
 * @param {Array<{mix: string, path: string, value: number}>} moves
 * @param {{foh: object, mon: object}} consoles
 */
export function buildLevels(moves, consoles) {
  const changes = [];
  const refused = [];
  const mixesUsed = [];
  for (const mv of moves) {
    const mix = mixOf(mv.mix);
    const client = mix && consoles[mix.console];
    const row = client && strips(mix, client).find(r => r.path === mv.path);
    if (!row) { refused.push({ what: `${mv.path}`, reason: 'Not a fader on the Levels page.' }); continue; }
    const value = quantize(row.path, Number(mv.value));
    if (!Number.isFinite(value)) { refused.push({ what: row.label, reason: 'Not a number.' }); continue; }
    if (row.value !== undefined && Math.abs(quantize(row.path, row.value) - value) < 1e-9) continue;
    if (!mixesUsed.includes(mix.label)) mixesUsed.push(mix.label);
    const from = row.value === undefined ? '?' : formatDb(faderToDb(row.value));
    const name = row.master ? row.label : `${mix.label}: ${row.label}`;
    changes.push({
      console: mix.console,
      path: row.path,
      value,
      what: `${name}, ${from} → ${formatDb(faderToDb(value))}`,
      reason: row.muted ? 'Set on the Levels page (this channel is muted)' : row.sendOff ? 'Set on the Levels page (this send is off)' : 'Set on the Levels page'
    });
  }
  return { title: `Levels: ${mixesUsed.join(', ') || 'no changes'}`, changes, refused };
}
