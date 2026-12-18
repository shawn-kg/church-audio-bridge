// Setups by buttons (phase 3, no AI): someone ticks what they're starting up, and the bridge
// proposes the console changes. Nothing changes until a person applies the plan with a PIN.
//
// The plan only unmutes what was asked for and mutes everything else on both consoles. Levels,
// EQ and sends come from the starting scene (the Sunday scene and the ears snapshot), which is
// loaded first with the Stream Deck buttons.

const two = n => String(n).padStart(2, '0');

/** What can be started up, and the FOH channels (and aux ins) behind each. */
export const GROUPS = [
  { id: 'pastor', label: 'Wireless 1 (pastor, purple tape)', channels: [8] },
  { id: 'wireless2', label: 'Wireless 2 (white tape)', channels: [9] },
  { id: 'wireless3', label: 'Wireless 3 (gray tape)', channels: [10] },
  { id: 'red', label: 'Red vocal', channels: [13], inEar: true },
  { id: 'green', label: 'Green vocal', channels: [14], inEar: true },
  { id: 'blue', label: 'Blue vocal', channels: [15], inEar: true },
  { id: 'yellow', label: 'Yellow vocal', channels: [16], inEar: true },
  { id: 'joji', label: 'Joji', channels: [12], inEar: true },
  { id: 'keys', label: 'Keys', channels: [17, 18] },
  { id: 'electric', label: 'Electric guitar', channels: [19, 20] },
  { id: 'auxkeys', label: 'Aux keys', channels: [21, 22] },
  { id: 'bass', label: 'Bass', channels: [23] },
  { id: 'drums', label: 'Drums', channels: [24, 25, 26, 27, 28, 29, 30] },
  { id: 'click', label: 'Click', channels: [4] },
  { id: 'spd', label: 'SPD', channels: [7] },
  { id: 'malkeys', label: 'Malayalam keys', channels: [31, 32] },
  { id: 'talkback', label: 'Talkbacks (main, band, drums)', channels: [1, 2, 3] },
  { id: 'room', label: 'Room mics (for the stream)', channels: [5, 6] },
  { id: 'spotify', label: 'Spotify (Aux In 5–6)', auxins: [5, 6] }
];

/** Channel 11 (Wireless 4) isn't offered: it's marked as not working. */
const NOT_OFFERED = new Set([11]);

/** The monitor X32's channel 7 is the booth talkback, not the SPD, so it's never touched here. */
const MONITOR_SKIP = new Set([7]);

/**
 * Build the proposed changes for a setup.
 * @param {{groups: string[], service?: string, waves?: boolean}} input
 * @param {{foh?: {get: Function}, mon?: {get: Function}}} consoles
 * @returns {{title: string, steps: Array, changes: Array}}
 */
export function buildSetup(input, consoles) {
  const picked = GROUPS.filter(g => input.groups?.includes(g.id));
  const on = new Set(picked.flatMap(g => g.channels || []));
  const auxOn = new Set(picked.flatMap(g => g.auxins || []));
  const nameOf = ch => (picked.find(g => g.channels?.includes(ch)) || GROUPS.find(g => g.channels?.includes(ch)))?.label || (ch === 11 ? 'Wireless 4, not working' : `Channel ${ch}`);
  const changes = [];

  const want = (consoleId, path, value, what, reason) => {
    const c = consoles[consoleId];
    if (!c) return;
    const current = c.get(path);
    if (current === value) return; // already right
    changes.push({ console: consoleId, path, value, what, reason, from: current });
  };

  for (let ch = 1; ch <= 32; ch++) {
    const value = on.has(ch) && !NOT_OFFERED.has(ch) ? 1 : 0;
    const reason = value ? `Starting up: ${nameOf(ch)}` : 'Not in use';
    want('foh', `/ch/${two(ch)}/mix/on`, value, `FOH channel ${ch} (${nameOf(ch)}) ${value ? 'unmuted' : 'muted'}`, reason);
    if (!MONITOR_SKIP.has(ch)) {
      want('mon', `/ch/${two(ch)}/mix/on`, value, `Monitor channel ${ch} (${nameOf(ch)}) ${value ? 'unmuted' : 'muted'}`, reason);
    }
  }
  for (const a of [5, 6]) {
    const value = auxOn.has(a) ? 1 : 0;
    want('foh', `/auxin/${two(a)}/mix/on`, value, `Aux In ${a} (Spotify) ${value ? 'unmuted' : 'muted'}`, value ? 'Starting up: Spotify' : 'Not in use');
  }

  // What happens before the plan: the starting point, then Waves if asked for.
  const ears = input.service === 'Malayalam' ? 'malayalamEars' : 'englishEars';
  const steps = [
    { action: 'loadSunday', title: 'Load Sunday Scene', detail: 'The FOH starting point: levels, EQ and routing.' },
    { action: ears, title: input.service === 'Malayalam' ? 'Load Malayalam Ears' : 'Load English Ears', detail: "The singers' in-ear mixes on the monitor X32." }
  ];
  if (input.waves) steps.push({ action: 'waves', title: 'Turn on Waves', detail: 'After the Mac mini checks pass.' });

  const names = picked.map(g => g.label.replace(/ \(.*\)$/, ''));
  return {
    title: names.length ? `Start up: ${names.join(', ')}` : 'Start up: nothing selected',
    steps,
    changes
  };
}
