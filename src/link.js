// Linking two neighbouring channels as a stereo pair.
//
// A link is a step of its own in a plan ({ action: 'chLink' }), like the scene steps: the desk
// itself copies settings from one channel to the other, so the plan has to say what will be
// overwritten. Which settings follow comes from the desk's link preferences (/config/linkcfg).
// Assumed until it's checked at church: the odd channel overwrites the even one.
import { CHANNELS } from './knowledge/setup.js';
import { channelInput } from './x32/patch.js';
import { isOnline, CONSOLE_LABEL } from './diagnose/path.js';

const two = n => String(n).padStart(2, '0');
const cap = s => s[0].toUpperCase() + s.slice(1);

export const LINK_PREFS = ['hadly', 'eq', 'dyn', 'fdrmute'];
export const linkPath = odd => `/config/chlink/${odd}-${odd + 1}`;
export const prefPath = k => `/config/linkcfg/${k}`;

/** The odd channel of the pair a channel belongs to. */
export const oddOf = ch => (ch % 2 ? ch : ch - 1);

/** Whether a channel is linked with its neighbour and their faders, mutes and sends move together. */
export const movesTogether = (get, ch) => get(linkPath(oddOf(ch))) === 1 && get(prefPath('fdrmute')) === 1;

/** What the desk calls a channel, else the stage list, else its number. */
export function linkName(get, ch) {
  const n = String(get(`/ch/${two(ch)}/config/name`) ?? '').trim();
  return n && !/^ch\.?\s*\d{1,2}$/i.test(n) ? n : CHANNELS[ch]?.name || `Channel ${ch}`;
}

/** The words for what follows, by the desk's preferences. Only FOH owns the preamps' gain. */
function copied(prefs, cid) {
  const out = [];
  if (prefs.hadly) out.push(cid === 'foh' ? 'preamp gain, trim, low cut and delay' : 'trim, low cut and delay');
  if (prefs.eq) out.push('EQ');
  if (prefs.dyn) out.push('gate and compressor');
  if (prefs.fdrmute) out.push('fader, mute and sends');
  return out;
}

const phantomOf = (get, ch) => {
  const h = channelInput({ get }, ch).headamp;
  return h == null ? 0 : get(`/headamp/${String(h).padStart(3, '0')}/phantom`);
};

/**
 * Whether a link or unlink may go ahead, from the console as it is now.
 * @param {{console: string, ch: number, on: 0|1, prefs: object}} c
 * @param {(path: string) => any} get
 */
export function checkLink(c, get) {
  const no = reason => ({ ok: false, reason });
  if (!Number.isInteger(c.ch) || c.ch < 1 || c.ch > 31 || c.ch % 2 === 0) return no('The X32 only links neighbours that start on an odd channel, like 17 and 18.');
  if (c.on !== 0 && c.on !== 1) return no('A link is on or off.');
  if (c.console === 'mon' && c.ch === 7) return no("The monitor X32's channel 7 is the booth talkback; the bridge never changes it, so 7 and 8 can't be linked or unlinked.");
  const now = get(linkPath(c.ch));
  if (now === undefined) return no("The console's channel links haven't been read yet.");
  if (now === c.on) return no(`Channels ${c.ch} and ${c.ch + 1} are already ${c.on ? 'linked' : 'unlinked'}.`);
  if (!c.on) return { ok: true, kind: 'chLink', needsConfirm: false };
  for (const k of LINK_PREFS) {
    const v = get(prefPath(k));
    if (v === undefined) return no("The desk's link preferences haven't been read, so the plan can't say what would be overwritten.");
    if (v !== c.prefs?.[k]) return no("The desk's link preferences changed since the plan was made.");
  }
  if (c.console === 'foh') {
    const [a, b] = [phantomOf(get, c.ch), phantomOf(get, c.ch + 1)];
    if (a === undefined || b === undefined) return no("The two channels' 48V hasn't been read yet.");
    if (a !== b) return no(`48V is on for one of channels ${c.ch} and ${c.ch + 1} but not the other, and linking might copy it. Set 48V the same at the desk first, if both can take it.`);
  }
  return {
    ok: true,
    kind: 'chLink',
    needsConfirm: true,
    confirmText: `replaces ${linkName(get, c.ch + 1)}'s own settings (channel ${c.ch + 1}) with ${linkName(get, c.ch)}'s`
  };
}

/** Two names that are the two sides of one thing: "Keys L" and "Keys R". */
function twoSides(a, b) {
  const stem = s => s.toLowerCase().replace(/[\s_.-]*(?:left|right|l|r)$/, '').trim();
  return a.toLowerCase() === b.toLowerCase() || (stem(a) !== '' && stem(a) === stem(b));
}

/**
 * Build the one change of a link plan.
 * @param {object} client
 * @param {'foh'|'mon'} cid
 * @param {number[]} channels  the two channels, in either order
 * @param {0|1} on
 * @returns {{change: object, warnings: string[]} | {refused: string} | {same: string}}
 */
export function planLink(client, cid, channels, on) {
  if (!isOnline(client)) return { refused: `The ${CONSOLE_LABEL[cid]} isn't connected.` };
  const get = p => client.get(p);
  const [a, b] = [...channels].sort((x, y) => x - y);
  if (channels.length !== 2 || b !== a + 1 || a % 2 === 0) return { refused: `Channels ${channels.join(' and ')} can't be linked: the X32 only links neighbours that start on an odd channel, like 13 and 14 or 17 and 18.` };
  const prefs = Object.fromEntries(LINK_PREFS.map(k => [k, get(prefPath(k))]));
  const change = { console: cid, action: 'chLink', ch: a, on, prefs };
  const names = `${linkName(get, a)} + ${linkName(get, b)} (${a}-${b})`;
  if (get(linkPath(a)) === on && !(cid === 'mon' && a === 7)) return { same: on ? `${names} are already linked.` : `${names} aren't linked.` };
  const ok = checkLink(change, get);
  if (!ok.ok) return { refused: ok.reason };
  const head = `${cap(CONSOLE_LABEL[cid])}: ${on ? 'link' : 'unlink'} ${names}`;
  if (!on) return { change: { ...change, what: head, done: head, reason: 'Both channels keep their settings as they are now, and then move separately.' }, warnings: [] };
  const list = copied(prefs, cid);
  change.done = head;
  change.what = list.length
    ? `${head}. ${linkName(get, b)} will be overwritten to match ${linkName(get, a)}: ${list.join(', ')}`
    : `${head}. The desk's link preferences are all off, so nothing is copied`;
  change.reason = "From the desk's own link preferences. Both channels are saved first, so Undo can put them back.";
  const warnings = [];
  if (!twoSides(linkName(get, a), linkName(get, b))) warnings.push(`${linkName(get, a)} and ${linkName(get, b)} look like two different sources.${prefs.fdrmute ? ' Linked, they share one level.' : ''}`);
  if (cid === 'foh' && prefs.hadly) warnings.push(`The monitor desk gets its inputs from FOH, so a change to ${linkName(get, b)}'s preamp gain is heard in the in-ears too.`);
  return { change, warnings };
}
