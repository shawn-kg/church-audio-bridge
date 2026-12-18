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
 * @returns {{source: string, input?: number, block?: string, place?: string, headamp: number|null, known: boolean}}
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
      // The preamp: what the console says, or worked out from the block.
      if (typeof ha === 'number' && ha >= 0) out.headamp = ha;
      else if (ha === undefined && blk <= 15) out.headamp = (blk <= 3 ? blk * 8 : blk <= 9 ? 32 + (blk - 4) * 8 : 80 + (blk - 10) * 8) + ((src - 1) % 8);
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
