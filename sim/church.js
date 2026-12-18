// The church's patch as the Sunday scenes have it (English service, no Waves), from the
// church-audio-explorer site's scene import. Used by the dev simulator and the tests so the
// bridge is tried against the real routing: FOH sends its local inputs to the monitor X32 on
// AES50 A, the monitor X32 takes them as user ins, and sends its outputs back the same way.
// Value numbers are the X32's own (see src/x32/patch.js).
const two = n => String(n).padStart(2, '0');
const bus = b => 3 + b; // output source: MixBus b
const mtx = m => 19 + m; // output source: Matrix m
const direct = ch => 25 + ch; // output source: DirectOut Ch

const fohOuts = [bus(11), bus(12), bus(3), mtx(6), mtx(5), mtx(6), mtx(3), mtx(4), bus(9), bus(10), bus(11), mtx(5), bus(11), bus(12), mtx(1), mtx(2)];
const monOuts = [bus(5), bus(6), bus(7), bus(8), bus(2), bus(9), mtx(3), mtx(4), bus(4), bus(11), bus(12), mtx(5), bus(11), bus(12), mtx(1), mtx(2)];
const monP16 = [direct(13), direct(14), direct(15), direct(16), direct(12), direct(17), direct(19), direct(20), direct(21), direct(22), direct(23), bus(13), direct(31), direct(4), bus(10), bus(9)];

export const CHURCH_PATCH = {
  foh: {
    // AES50 A: local inputs 1-32, then aux ins/talkback, then P16 9-16.
    '/config/routing/AES50A/1-8': 0, '/config/routing/AES50A/9-16': 1, '/config/routing/AES50A/17-24': 2, '/config/routing/AES50A/25-32': 3,
    '/config/routing/AES50A/33-40': 25, '/config/routing/AES50A/41-48': 23,
    // XLR outputs 1-4 play AES50 A 9-12: the monitor X32's outputs 9-12 (wedge mixes and more).
    '/config/routing/OUT/1-4': 5, '/config/routing/OUT/5-8': 20, '/config/routing/OUT/9-12': 21, '/config/routing/OUT/13-16': 21,
    ...Object.fromEntries(fohOuts.map((v, i) => [`/outputs/main/${two(i + 1)}/src`, v]))
  },
  mon: {
    // Inputs 1-32 are user ins, and user in N is AES50 A N (FOH's input N); channel 7 is AES50 A 40, the booth talkback.
    '/config/routing/IN/1-8': 20, '/config/routing/IN/9-16': 21, '/config/routing/IN/17-24': 22, '/config/routing/IN/25-32': 23,
    ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`/config/userrout/in/${two(i + 1)}`, i === 6 ? 72 : 33 + i])),
    ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`/-ha/${two(i)}/index`, i === 6 ? 71 : 32 + i])),
    // Back to FOH on AES50 A: its outputs 1-16.
    '/config/routing/AES50A/1-8': 20, '/config/routing/AES50A/9-16': 21, '/config/routing/AES50A/17-24': 2, '/config/routing/AES50A/25-32': 3,
    '/config/routing/AES50A/33-40': 20, '/config/routing/AES50A/41-48': 21,
    ...Object.fromEntries(monOuts.map((v, i) => [`/outputs/main/${two(i + 1)}/src`, v])),
    ...Object.fromEntries(monP16.map((v, i) => [`/outputs/p16/${two(i + 1)}/src`, v])),
    ...Object.fromEntries(monP16.map((_, i) => [`/outputs/p16/${two(i + 1)}/pos`, 7])) // pre-fader, after the mute (to check at church)
  }
};
