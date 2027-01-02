// Reading the X32's patch: where each channel's signal comes from and what goes out of each port.
// Read only: the bridge never changes routing.
//
// From the Unofficial X32/M32 OSC Remote Protocol (P.-G. Maillot, v4.02):
//   /config/routing/IN/1-8 … 25-32   which block of 8 inputs feeds "In 01–32"
//   /ch/NN/config/source             which input a channel takes (0 OFF, 1–32 In01–32, …)
//   /-ha/NN/index                    the preamp actually feeding channel NN+1 (aux ins at 32–39),
//                                    -1 when the source isn't a preamp (card, USB, effects…)
//   /headamp/000–031 local inputs, 032–079 AES50 A, 080–127 AES50 B
const two = n => String(n).padStart(2, '0');

const blocks = (prefix, n, size = 8) => Array.from({ length: n }, (_, i) => `${prefix}${i * size + 1}-${i * size + size}`);

/** /config/routing/IN/* values 0–23. */
export const IN_BLOCKS = [...blocks('AN', 4), ...blocks('A', 6), ...blocks('B', 6), ...blocks('CARD', 4), ...blocks('UIN', 4)];

/** /config/routing/AES50A|AES50B|CARD/* values 0–35. */
export const OUT_BLOCKS = [...blocks('AN', 4), ...blocks('A', 6), ...blocks('B', 6), ...blocks('CARD', 4), 'OUT1-8', 'OUT9-16', 'P16 1-8', 'P16 9-16', 'AUX1-6/Mon', 'AuxIN1-6/TB', ...blocks('UOUT', 6), ...blocks('UIN', 4)];

/** /config/routing/IN/AUX values 0–15. */
export const AUX_IN_BLOCKS = ['AUX1-6', 'AN1-2', 'AN1-4', 'AN1-6', 'A1-2', 'A1-4', 'A1-6', 'B1-2', 'B1-4', 'B1-6', 'CARD1-2', 'CARD1-4', 'CARD1-6', 'UIN1-2', 'UIN1-4', 'UIN1-6'];

// /config/routing/OUT/*: what plays on the console's own XLR outputs, four at a time.
// Outputs 1-4 and 9-12 use one list, 5-8 and 13-16 the other (they differ by which four).
const quads = (prefix, starts) => starts.map(s => `${prefix}${s}-${s + 3}`);
/** /config/routing/OUT/1-4 and 9-12 values 0–35. */
export const OUT_LOCAL_A = [...quads('AN', [1, 9, 17, 25]), ...quads('A', [1, 9, 17, 25, 33, 41]), ...quads('B', [1, 9, 17, 25, 33, 41]), ...quads('CARD', [1, 9, 17, 25]), 'OUT1-4', 'OUT9-12', 'P161-4', 'P169-12', 'AUX/CR', 'AUX/TB', ...quads('UOUT', [1, 9, 17, 25, 33, 41]), ...quads('UIN', [1, 9, 17, 25])];
/** /config/routing/OUT/5-8 and 13-16 values 0–35. */
export const OUT_LOCAL_B = [...quads('AN', [5, 13, 21, 29]), ...quads('A', [5, 13, 21, 29, 37, 45]), ...quads('B', [5, 13, 21, 29, 37, 45]), ...quads('CARD', [5, 13, 21, 29]), 'OUT5-8', 'OUT13-16', 'P165-8', 'P1613-16', 'AUX/CR', 'AUX/TB', ...quads('UOUT', [5, 13, 21, 29, 37, 45]), ...quads('UIN', [5, 13, 21, 29])];

/** /config/userrout/in values 0–168 (and userrout/out 0–208): one source each. */
export function userSource(v) {
  if (!v) return { kind: 'off', label: 'off' };
  if (v <= 32) return { kind: 'AN', n: v, label: `local input ${v}` };
  if (v <= 80) return { kind: 'A', n: v - 32, label: `AES50 A ${v - 32}` };
  if (v <= 128) return { kind: 'B', n: v - 80, label: `AES50 B ${v - 80}` };
  if (v <= 160) return { kind: 'CARD', n: v - 128, label: `card ${v - 128}` };
  if (v <= 166) return { kind: 'AUXIN', n: v - 160, label: `aux in ${v - 160}` };
  if (v === 167) return { kind: 'TB', label: 'talkback (internal)' };
  if (v === 168) return { kind: 'TB', label: 'talkback (external)' };
  if (v <= 184) return { kind: 'OUT', n: v - 168, label: `output ${v - 168}` };
  if (v <= 200) return { kind: 'P16', n: v - 184, label: `P16 out ${v - 184}` };
  if (v <= 206) return { kind: 'AUX', n: v - 200, label: `aux out ${v - 200}` };
  return { kind: 'MON', label: v === 207 ? 'monitor L' : 'monitor R' };
}
export const userSourceName = v => userSource(v).label;

/** "A9-12" -> {kind: 'A', from: 9, to: 12}; "P161-8" -> {kind: 'P16', from: 1, to: 8}. */
export function parseBlock(name) {
  const m = /^(AN|A|B|CARD|OUT|P16|UOUT|UIN) ?(\d+)-(\d+)$/.exec(name || '');
  return m ? { kind: m[1], from: Number(m[2]), to: Number(m[3]) } : { kind: 'other', name };
}

/**
 * One signal in a block, followed through user routing: block "AN9-16" position 3 is local input 11.
 * @returns {{kind: string, n?: number, label: string}}
 */
function resolve(c, blockName, k) {
  const b = parseBlock(blockName);
  // Aux outs 1–6, then the two monitor signals.
  if (blockName === 'AUX1-6/Mon') return userSource(201 + k);
  if (b.kind === 'other') return { kind: 'other', label: blockName || 'unknown' };
  const n = b.from + k;
  if (b.kind === 'UOUT') {
    const v = c.get(`/config/userrout/out/${two(n)}`);
    return v === undefined ? { kind: 'UOUT', n, label: `user out ${n}` } : userSource(v);
  }
  if (b.kind === 'UIN') {
    const v = c.get(`/config/userrout/in/${two(n)}`);
    return v === undefined ? { kind: 'UIN', n, label: `user in ${n}` } : userSource(v);
  }
  const word = { AN: 'local input', A: 'AES50 A', B: 'AES50 B', CARD: 'card', OUT: 'output', P16: 'P16 out' }[b.kind];
  return { kind: b.kind, n, label: `${word} ${n}` };
}

/** What a console sends on one AES50 slot (port 'A' or 'B', slot 1–48), followed through user routing. */
export function aes50Slot(c, port, slot) {
  const start = Math.floor((slot - 1) / 8) * 8 + 1;
  const v = c.get(`/config/routing/AES50${port}/${start}-${start + 7}`);
  if (v === undefined) return null;
  return { block: OUT_BLOCKS[v], ...resolve(c, OUT_BLOCKS[v], slot - start) };
}

/** What plays on a console's own XLR output n (1–16): its logical output, or a signal patched straight through. */
export function physicalOut(c, n) {
  const start = Math.floor((n - 1) / 4) * 4 + 1;
  const v = c.get(`/config/routing/OUT/${start}-${start + 3}`);
  if (v === undefined) return null;
  const list = Math.floor((n - 1) / 4) % 2 === 0 ? OUT_LOCAL_A : OUT_LOCAL_B;
  return { block: list[v], ...resolve(c, list[v], n - start) };
}

/** /outputs/NN/pos values 0–8: where an output (a P16 channel, a direct out) is taken from. */
export const OUT_POS = ['input', 'input, after the mute', 'pre-EQ', 'pre-EQ, after the mute', 'post-EQ', 'post-EQ, after the mute', 'pre-fader', 'pre-fader, after the mute', 'post-fader'];
/** Whether the channel's mute (and so DCA mutes and mute groups) silences an output taken here. */
export const posFollowsMute = pos => pos === 8 || pos % 2 === 1;
/** Whether the channel's fader (and so DCA faders) changes an output taken here. */
export const posFollowsFader = pos => pos === 8;

/** /ch/NN/config/source values 0–64. */
export function sourceName(v) {
  if (v === 0) return 'off';
  if (v >= 1 && v <= 32) return `In ${two(v)}`;
  if (v >= 33 && v <= 38) return `Aux ${v - 32}`;
  if (v === 39) return 'USB L';
  if (v === 40) return 'USB R';
  if (v >= 41 && v <= 48) return `FX ${Math.floor((v - 41) / 2) + 1}${(v - 41) % 2 ? 'R' : 'L'}`;
  if (v >= 49 && v <= 64) return `Bus ${two(v - 48)}`;
  return `source ${v}`;
}

/** Output source values 0–76 (/outputs/main, aux and p16). */
export function outSrcName(v) {
  if (v === 0) return 'off';
  if (v === 1) return 'Main L';
  if (v === 2) return 'Main R';
  if (v === 3) return 'M/C';
  if (v >= 4 && v <= 19) return `Bus ${two(v - 3)}`;
  if (v >= 20 && v <= 25) return `Matrix ${v - 19}`;
  if (v >= 26 && v <= 57) return `Direct out ch ${two(v - 25)}`;
  if (v >= 58 && v <= 65) return `Direct out aux ${v - 57}`;
  if (v >= 66 && v <= 73) return `Direct out FX ${Math.floor((v - 66) / 2) + 1}${(v - 66) % 2 ? 'R' : 'L'}`;
  return ['Monitor L', 'Monitor R', 'Talkback'][v - 74] || `source ${v}`;
}

/** /ch/NN/mix/odd/type values 0–5: where a send is taken from. */
export const TAPS = ['input', 'pre-EQ', 'post-EQ', 'pre-fader', 'post-fader', 'subgroup'];
/** Taps that follow the channel fader (and so a DCA's fader). */
export const POST_FADER_TAPS = new Set([4, 5]);

/** /ch/NN/insert/sel values 0–22. */
export function insertName(v) {
  if (v === 0) return 'off';
  if (v >= 1 && v <= 16) return `FX${Math.floor((v - 1) / 2) + 1}${(v - 1) % 2 ? 'R' : 'L'}`;
  if (v >= 17 && v <= 22) return `Aux ${v - 16}`;
  return `insert ${v}`;
}

/** Normalised OSC floats to dB for the read-only processing settings. */
export const gateThrDb = f => -80 + 80 * f;
export const dynThrDb = f => -60 + 60 * f;
export const trimDb = f => -18 + 36 * f;

/** Where a block of inputs physically comes from, in words. */
export function blockPlace(name) {
  if (name.startsWith('AN')) return 'the console\'s own inputs';
  if (name.startsWith('A')) return 'AES50 A';
  if (name.startsWith('B')) return 'AES50 B';
  if (name.startsWith('CARD')) return 'the card (USB or SuperRack)';
  if (name.startsWith('UIN')) return 'user inputs';
  return name;
}

/**
 * Where a channel's signal comes from.
 * @param {{get: (path: string) => any}} c  a console
 * @param {number} ch  1–32
 * @returns {{source: string, input?: number, block?: string, place?: string, via?: {kind: string, n?: number, label: string},
 *   headamp: number|null, known: boolean}}
 *   via: the signal behind the input, followed through user routing (local input, AES50 A/B slot, card…).
 *   headamp: the preamp feeding it (000–127), or null when there isn't one (card, USB, effects, a bus).
 */
export function channelInput(c, ch) {
  const src = c.get(`/ch/${two(ch)}/config/source`);
  const ha = c.get(`/-ha/${two(ch - 1)}/index`);
  // Without the patch (an older bridge state or a test stand-in), assume channel N = local input N.
  if (src === undefined) return { source: `In ${two(ch)}`, input: ch, headamp: ha >= 0 ? ha : ch - 1, known: false };
  const out = { source: sourceName(src), headamp: null, known: true };
  if (src >= 1 && src <= 32) {
    out.input = src;
    const blk = c.get(`/config/routing/IN/${['1-8', '9-16', '17-24', '25-32'][Math.floor((src - 1) / 8)]}`);
    if (blk !== undefined) {
      out.block = IN_BLOCKS[blk];
      out.place = blockPlace(out.block || '');
      out.via = resolve(c, out.block, (src - 1) % 8);
      // The preamp: what the console says, or worked out from where the signal comes from.
      if (typeof ha === 'number' && ha >= 0) out.headamp = ha;
      else if (ha === undefined) {
        const v = out.via;
        out.headamp = v.kind === 'AN' ? v.n - 1 : v.kind === 'A' ? 31 + v.n : v.kind === 'B' ? 79 + v.n : null;
      }
    }
  }
  return out;
}

/** The channels (1–32) fed by a preamp, for the "48V never on these" guard. */
export function channelsOnHeadamp(c, headamp) {
  const out = [];
  for (let ch = 1; ch <= 32; ch++) if (channelInput(c, ch).headamp === headamp) out.push(ch);
  return out;
}

/** What an AES50 port sends out, as a list like ["A1-8 ← AN1-8", …]. */
export function aes50Out(c, port = 'AES50A') {
  return ['1-8', '9-16', '17-24', '25-32', '33-40', '41-48'].map(b => {
    const v = c.get(`/config/routing/${port}/${b}`);
    return { slots: b, from: v === undefined ? null : OUT_BLOCKS[v] ?? `block ${v}` };
  });
}
