// What the bridge knows about the church's setup, taken from the church-audio-explorer site.
// Used by the troubleshooter to name things and to list the physical checks in signal order.
// Update this file when the stage changes.

/**
 * Each input channel: its name and the physical path from the source to the main snake,
 * in signal order. `phantom: true` means it needs 48V from the FOH X32.
 */
export const CHANNELS = {
  1: { name: 'Main talkback', path: ['Talkback mic switched on', 'Cable into the right sub snake, input 1', 'Right sub snake to the main snake'], phantom: true },
  2: { name: 'Band talkback', path: ['Talkback mic switched on', 'Cable into the right sub snake, input 2', 'Right sub snake to the main snake'], phantom: true },
  3: { name: 'Drum talkback', path: ['Drum talkback mic switched on', 'Cable from the drum cage straight to the main snake'] },
  4: { name: 'Click', path: ['Click is playing', 'Click into its DI behind the drum talkback', 'DI into the drum sub snake', 'Drum sub snake to the main snake'] },
  5: { name: 'Room mic L', path: ['Cable around the left edge of the stage to the main snake'], phantom: true },
  6: { name: 'Room mic R', path: ['Cable off the right edge of the stage to the main snake'], phantom: true },
  7: { name: 'SPD', path: ['SPD switched on and its output up', 'SPD into its Behringer DI', 'DI straight to the main snake'] },
  8: { name: 'Wireless 1 (pastor, purple tape)', path: ['Mic switched on, batteries charged', 'Receiver 1 in the snake room shows signal (RF) and audio (AF)', 'Receiver into the main snake, input 8'] },
  9: { name: 'Wireless 2 (white tape)', path: ['Mic switched on, batteries charged', 'Receiver 2 in the snake room shows signal and audio', 'Receiver into the main snake, input 9'] },
  10: { name: 'Wireless 3 (gray tape)', path: ['Mic switched on, batteries charged', 'Receiver 3 in the snake room shows signal and audio', 'Receiver into the main snake, input 10'] },
  11: { name: 'Wireless 4 (not working)', path: ['Wireless 4 is marked as not working; use another wireless mic'] },
  12: { name: 'Joji', path: ["Joji's interface is on (it powers his mic)", 'Cable around the edge of the stage into the right sub snake, input 5', 'Right sub snake to the main snake'] },
  13: { name: 'Red', path: ['Red SLXD+ mic switched on, batteries charged', 'Red receiver in the snake room shows signal', 'Receiver into the main snake, input 13'] },
  14: { name: 'Green', path: ['Green SLXD+ mic switched on, batteries charged', 'Green receiver in the snake room shows signal', 'Receiver into the main snake, input 14'] },
  15: { name: 'Blue', path: ['Blue SLXD+ mic switched on, batteries charged', 'Blue receiver in the snake room shows signal', 'Receiver into the main snake, input 15'] },
  16: { name: 'Yellow', path: ['Yellow SLXD+ mic switched on, batteries charged', 'Yellow receiver in the snake room shows signal', 'Receiver into the main snake, input 16'] },
  17: { name: 'Keys L', path: ['Keyboard on and its volume up', 'Keys L into the stereo Radial DI', 'DI into the left sub snake, input 3', 'Left sub snake to the main snake'] },
  18: { name: 'Keys R', path: ['Keyboard on and its volume up', 'Keys R into the stereo Radial DI', 'DI into the left sub snake, input 4', 'Left sub snake to the main snake'] },
  19: { name: 'Electric L', path: ['Guitar rig on and its output up', 'Electric L into its Behringer DI', 'DI into the left sub snake, input 1', 'Left sub snake to the main snake'] },
  20: { name: 'Electric R', path: ['Guitar rig on and its output up', 'Electric R into its Behringer DI', 'DI into the left sub snake, input 2', 'Left sub snake to the main snake'] },
  21: { name: 'Aux keys L', path: ['Aux keyboard on and its volume up', 'Aux keys L into the Radial DI', 'DI around the stage edge into the left sub snake, input 5', 'Left sub snake to the main snake'] },
  22: { name: 'Aux keys R', path: ['Aux keyboard on and its volume up', 'Aux keys R into the Radial DI', 'DI around the stage edge into the left sub snake, input 6', 'Left sub snake to the main snake'] },
  23: { name: 'Bass', path: ['Bass on and its volume up', 'Bass into the Radial J48 DI (it needs 48V)', 'DI into the right sub snake, input 8', 'Right sub snake to the main snake'], phantom: true },
  24: { name: 'Kick', path: ['Kick mic in place', 'Kick mic into the drum sub snake', 'Drum sub snake to the main snake'], phantom: true },
  25: { name: 'Snare top', path: ['Snare top mic in place', 'Into the drum sub snake', 'Drum sub snake to the main snake'] },
  26: { name: 'Snare bottom', path: ['Snare bottom mic in place', 'Into the drum sub snake', 'Drum sub snake to the main snake'] },
  27: { name: 'Hi tom', path: ['Hi tom mic in place', 'Into the drum sub snake', 'Drum sub snake to the main snake'] },
  28: { name: 'Low tom', path: ['Low tom mic in place', 'Into the drum sub snake', 'Drum sub snake to the main snake'] },
  29: { name: 'Overhead L', path: ['Overhead L mic in place', 'Into the drum sub snake', 'Drum sub snake to the main snake'], phantom: true },
  30: { name: 'Overhead R', path: ['Overhead R mic in place', 'Into the drum sub snake', 'Drum sub snake to the main snake'], phantom: true },
  31: { name: 'Malayalam keys L', path: ['Malayalam keyboard on and its volume up', 'Into its mono Radial DI', 'DI around the stage edge into the right sub snake, input 6', 'Right sub snake to the main snake'] },
  32: { name: 'Malayalam keys R', path: ['Malayalam keyboard on and its volume up', 'Into its mono Radial DI', 'DI around the stage edge into the right sub snake, input 7', 'Right sub snake to the main snake'] }
};

/** People with their own in-ear mix on the monitor X32. */
export const IN_EARS = {
  red: { label: 'Red', channel: 13, bus: 5, output: 1 },
  green: { label: 'Green', channel: 14, bus: 6, output: 2 },
  blue: { label: 'Blue', channel: 15, bus: 7, output: 3 },
  yellow: { label: 'Yellow', channel: 16, bus: 8, output: 4 },
  joji: { label: 'Joji', channel: 12, bus: 2, output: 5 }
};

/** Monitor X32 mixes that go back to FOH over AES50 and out to the floor amps. */
export const WEDGES = { left: { label: 'Wedge L', bus: 11 }, right: { label: 'Wedge R', bus: 12 } };

/** FOH X32 matrices. */
export const MATRICES = { pa: [1, 2], stream: [3, 4], subs: [6] };

/**
 * The AES50 port each console uses for the cable between them (from the church scenes:
 * FOH sends its inputs on AES50 A; the monitor X32 takes them as user ins 1–32 from AES50 A
 * and sends its outputs back on AES50 A).
 */
export const AES50_LINK = { foh: 'A', mon: 'A' };

/** The P16 system: the monitor X32's P16 (Ultranet) port feeds the P16-D next to it. */
export const P16_CONSOLE = 'mon';

/** Each P16 personal mixer on stage. `chainedFrom`: it gets its signal through another P16. */
export const P16S = {
  keys: { label: 'Keys' },
  auxKeys: { label: 'Aux keys', chainedFrom: 'keys' },
  electric: { label: 'Electric guitar' },
  bass: { label: 'Bass' },
  malayalam: { label: 'Malayalam keys' },
  drums: { label: 'Drums' }
};
