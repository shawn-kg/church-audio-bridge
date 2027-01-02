// Checks on the Mac mini before turning Waves on: SuperRack Performer running, and the
// X32's USB audio card connected at 48 kHz. The 32-sample buffer is set inside SuperRack,
// so a person confirms that one on screen.
import { execFile } from 'node:child_process';

const run = (cmd, args, timeout = 8000) => new Promise(resolve => {
  execFile(cmd, args, { timeout }, (err, stdout) => resolve(err ? null : String(stdout)));
});

/** Find the X32's card in system_profiler's audio list (pure, for tests). */
export function findCard(profilerJson) {
  let data;
  try { data = JSON.parse(profilerJson); } catch { return null; }
  const items = (data.SPAudioDataType || []).flatMap(x => x._items || []);
  const card = items.find(i => /x-?(usb|live)/i.test(i._name || ''));
  if (!card) return null;
  const rate = Number(card.coreaudio_device_srate) || null;
  return { name: card._name, sampleRate: rate };
}

/** Open SuperRack Performer, as from the dock. Returns whether macOS found and started it, not whether it has finished loading. */
export async function openSuperRack({ platform = process.platform, exec = run } = {}) {
  return platform === 'darwin' && await exec('open', ['-a', 'SuperRack Performer']) !== null;
}

/**
 * @returns {Promise<Array<{title: string, status: 'ok'|'problem'|'check'|'unknown', detail: string}>>}
 */
export async function macChecks({ platform = process.platform } = {}) {
  if (platform !== 'darwin') {
    return [
      { title: 'SuperRack Performer is open', status: 'unknown', detail: 'The bridge only checks this on the Mac mini.' },
      { title: 'X32 USB card connected at 48 kHz', status: 'unknown', detail: 'The bridge only checks this on the Mac mini.' },
      { title: 'Buffer size is 32 in SuperRack (Setup → Buffer Size)', status: 'check', detail: 'Check on screen.' }
    ];
  }
  const checks = [];
  const ps = await run('pgrep', ['-f', 'SuperRack Performer']);
  checks.push(ps && ps.trim()
    ? { title: 'SuperRack Performer is open', status: 'ok', detail: 'It is running.' }
    : { title: 'SuperRack Performer is open', status: 'problem', closed: true, detail: 'SuperRack Performer isn\'t running. Open it from the dock and load the latest session.' });

  const prof = await run('system_profiler', ['SPAudioDataType', '-json'], 15000);
  const card = prof ? findCard(prof) : null;
  if (!prof) checks.push({ title: 'X32 USB card connected at 48 kHz', status: 'unknown', detail: "Couldn't read the Mac's audio devices." });
  else if (!card) checks.push({ title: 'X32 USB card connected at 48 kHz', status: 'problem', detail: "The Mac doesn't see the X32's USB card. Check the USB cable from the FOH X32." });
  else if (card.sampleRate && card.sampleRate !== 48000) checks.push({ title: 'X32 USB card connected at 48 kHz', status: 'problem', detail: `${card.name} is at ${card.sampleRate / 1000} kHz; set it to 48 kHz in Audio MIDI Setup.` });
  else checks.push({ title: 'X32 USB card connected at 48 kHz', status: 'ok', detail: `${card.name}${card.sampleRate ? ` at ${card.sampleRate / 1000} kHz` : ''}.` });

  checks.push({ title: 'Buffer size is 32 in SuperRack (Setup → Buffer Size)', status: 'check', detail: 'Check on screen.' });
  return checks;
}
