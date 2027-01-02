// The patch points a plan may change, the values each one takes, and what stays off limits.
// Reading the patch is in patch.js; the rules that use this are in src/safety/rules.js.
//
// Off limits (owner, 2027-01-02): the AES50 link between the desks, and the monitor X32's channel 7
// (booth talkback). The link is judged by what it carries, so a change elsewhere on FOH that would
// alter a link slot (a user out, an output feeding one) is refused as well.
import { IN_BLOCKS, OUT_BLOCKS, AUX_IN_BLOCKS, OUT_LOCAL_A, OUT_LOCAL_B, OUT_POS, TAPS, sourceName, outSrcName, userSourceName, aes50Slot, physicalOut, channelInput } from './patch.js';

const two = n => String(n).padStart(2, '0');
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));

/** What each kind of patch point can be set to, in the desk's own order (the value is the index). */
export const VALUES = {
  source: many(65, sourceName),
  routeIn: IN_BLOCKS,
  routeAuxIn: AUX_IN_BLOCKS,
  routeOut: OUT_BLOCKS,
  routeLocalA: OUT_LOCAL_A,
  routeLocalB: OUT_LOCAL_B,
  userIn: many(169, userSourceName),
  userOut: many(209, userSourceName),
  outSrc: many(77, outSrcName),
  outPos: OUT_POS,
  tap: TAPS,
  toMain: ['off', 'on']
};

const POINTS = [
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/config\/source$/, kind: 'source' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/st$/, kind: 'toMain' },
  { re: /^\/ch\/(0[1-9]|[12]\d|3[0-2])\/mix\/(0[13579]|1[135])\/type$/, kind: 'tap' },
  { re: /^\/config\/routing\/IN\/(1-8|9-16|17-24|25-32)$/, kind: 'routeIn' },
  { re: /^\/config\/routing\/IN\/AUX$/, kind: 'routeAuxIn' },
  { re: /^\/config\/routing\/AES50[AB]\/(1-8|9-16|17-24|25-32|33-40|41-48)$/, kind: 'routeOut' },
  { re: /^\/config\/routing\/CARD\/(1-8|9-16|17-24|25-32)$/, kind: 'routeOut' },
  { re: /^\/config\/routing\/OUT\/(1-4|9-12)$/, kind: 'routeLocalA' },
  { re: /^\/config\/routing\/OUT\/(5-8|13-16)$/, kind: 'routeLocalB' },
  { re: /^\/config\/userrout\/in\/(0[1-9]|[12]\d|3[0-2])$/, kind: 'userIn' },
  { re: /^\/config\/userrout\/out\/(0[1-9]|[1-3]\d|4[0-8])$/, kind: 'userOut' },
  { re: /^\/outputs\/(main\/(0[1-9]|1[0-6])|aux\/0[1-6]|p16\/(0[1-9]|1[0-6]))\/src$/, kind: 'outSrc' },
  { re: /^\/outputs\/(main\/(0[1-9]|1[0-6])|aux\/0[1-6]|p16\/(0[1-9]|1[0-6]))\/pos$/, kind: 'outPos' }
];

/** The patch point at an address: its kind and values, or null. */
export function routingAt(path) {
  const p = POINTS.find(x => x.re.test(path));
  return p ? { kind: p.kind, values: VALUES[p.kind] } : null;
}

/**
 * A patch point as people (and the AI) write it → its address, or null.
 * ch/13, ch/13/main, ch/13/bus/5/tap, in/1-8, in/aux, user_in/5, user_out/7, aes50a/1-8, aes50b/1-8,
 * card/1-8, xlr/1-4, out/3, auxout/2, p16/4, and out/3/tap (also for auxout and p16).
 */
export function pointPath(point) {
  const p = String(point).toLowerCase();
  let m;
  let path = null;
  if ((m = /^ch\/(\d+)$/.exec(p))) path = `/ch/${two(m[1])}/config/source`;
  else if ((m = /^ch\/(\d+)\/main$/.exec(p))) path = `/ch/${two(m[1])}/mix/st`;
  // Buses share a tap point in pairs, kept on the odd one.
  else if ((m = /^ch\/(\d+)\/bus\/(\d+)\/tap$/.exec(p))) path = `/ch/${two(m[1])}/mix/${two(m[2] % 2 ? m[2] : m[2] - 1)}/type`;
  else if (p === 'in/aux') path = '/config/routing/IN/AUX';
  else if ((m = /^(in|card|aes50a|aes50b|xlr)\/(\d+-\d+)$/.exec(p))) path = `/config/routing/${m[1] === 'xlr' ? 'OUT' : m[1].toUpperCase()}/${m[2]}`;
  else if ((m = /^user_(in|out)\/(\d+)$/.exec(p))) path = `/config/userrout/${m[1]}/${two(m[2])}`;
  else if ((m = /^(out|auxout|p16)\/(\d+)(\/tap)?$/.exec(p))) path = `/outputs/${{ out: 'main', auxout: 'aux', p16: 'p16' }[m[1]]}/${two(m[2])}/${m[3] ? 'pos' : 'src'}`;
  return path && routingAt(path) ? path : null;
}

const plain = s => String(s).toLowerCase().replace(/\binputs?\b/g, 'in').replace(/\b0+(?=\d)/g, '').replace(/[^a-z0-9]/g, '');

/** A value in words ("In 05", "AES50 A 3", "Bus 7") → the desk's number, or undefined. */
export function valueOf(kind, said) {
  const want = plain(said);
  const i = VALUES[kind].findIndex(v => plain(v) === want);
  return i < 0 ? undefined : i;
}

/** What one of a console's AES50 A slots carries, down to what its output is set to. Undefined when not read. */
function slotCarries(get, slot) {
  const s = aes50Slot({ get }, 'A', slot);
  if (!s) return undefined;
  const area = { OUT: 'main', P16: 'p16', AUX: 'aux' }[s.kind];
  return area ? `${s.label}|${get(`/outputs/${area}/${two(s.n)}/src`)}|${get(`/outputs/${area}/${two(s.n)}/pos`)}` : s.label;
}

/** Why a patch change is off limits whatever its value, or null. `get` reads the desk with the plan's earlier changes made. */
export function linkFault(cid, get, path, value) {
  const why = 'The AES50 link between the two desks is never changed by the bridge';
  if (/^\/config\/routing\/AES50A\//.test(path)) return `${why}.`;
  if (cid === 'mon' && /^\/config\/(routing\/IN|userrout\/in)\//.test(path)) return `${why}, and this is how the monitor X32 takes FOH's inputs from it. To feed one channel differently, change that channel's source.`;
  // FOH feeds the monitor desk. The other way, the monitor desk's outputs are its own mixes, which may change.
  if (!(cid === 'foh' ? /^\/(config\/userrout\/out|outputs)\// : /^\/config\/userrout\/out\//).test(path)) return null;
  const after = p => (p === path ? value : get(p));
  for (let slot = 1; slot <= 48; slot++) {
    const now = slotCarries(get, slot);
    if (now === undefined) return "The AES50 link's patch hasn't been read from the desk yet.";
    if (now !== slotCarries(after, slot)) return `${why}, and this feeds slot ${slot} of it.`;
  }
  return null;
}

/** Where each input channel and XLR output gets its signal before and after a plan, for the ones that change. */
export function pathChanges(c, edits, nameOf = () => null) {
  const before = { get: p => c.get(p) };
  const after = { get: p => (edits.has(p) ? edits.get(p) : c.get(p)) };
  const out = [];
  const src = (d, ch) => { const i = channelInput(d, ch); return i.via ? i.via.label : i.source; };
  for (let ch = 1; ch <= 32; ch++) {
    const [a, b] = [src(before, ch), src(after, ch)];
    if (a !== b) out.push(`Channel ${ch}${nameOf(ch) ? ` (${nameOf(ch)})` : ''}: ${a} → ${b}`);
  }
  const plays = (d, n) => { const o = physicalOut(d, n); return !o ? '?' : o.kind === 'OUT' ? outSrcName(d.get(`/outputs/main/${two(o.n)}/src`)) : o.label; };
  for (let n = 1; n <= 16; n++) {
    const [a, b] = [plays(before, n), plays(after, n)];
    if (a !== b) out.push(`XLR output ${n}: ${a} → ${b}`);
  }
  return out;
}

/** Why an output's own settings are off limits on FOH: the link to the monitor desk carries it. Null when it doesn't. */
export function linkCarriesOutput(get, n) {
  for (let slot = 1; slot <= 48; slot++) {
    const s = aes50Slot({ get }, 'A', slot);
    if (!s) return "The AES50 link's patch hasn't been read from the desk yet.";
    if (s.kind === 'OUT' && s.n === n) return `The AES50 link between the two desks is never changed by the bridge, and this output feeds slot ${slot} of it.`;
  }
  return null;
}
