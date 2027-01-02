// Per-console safety settings, kept in data/config.json under "safety".
//
// The numbers built in here are ceilings: the settings can make a console stricter
// (a lower fader limit, a smaller step), never looser. A typo in the settings file
// can only make the bridge more careful.
//
//   "safety": {
//     "foh": { "phantomLocked": [3, 4, 7], "confirm": ["main", "matrix"], "stepMaxDb": 6 },
//     "mon": { "faderMaxDb": 0 }
//   }

export const CEILINGS = Object.freeze({
  faderMaxDb: 5, // channel, aux in, bus and DCA faders, and sends
  mainMaxDb: 0, // main L/R and matrices
  stepMaxDb: 10 // the most a level may go up in one change
});

/** Kinds of change that can be set to always need the "I've checked this" tick box. */
export const CONFIRM_KINDS = Object.freeze({
  main: 'Main L/R',
  matrix: 'Matrices',
  dca: 'DCAs',
  muteGroup: 'Mute groups',
  phantom: '48V',
  on: 'Mutes',
  fader: 'Faders',
  sendOn: 'Sends on/off',
  send: 'Send levels',
  name: 'Names',
  color: 'Colours',
  eq: 'EQ and low cut',
  dynamics: 'Gate and compressor',
  sceneSave: 'Saving scenes'
});

const clampNum = (v, ceiling, floor) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(floor, Math.min(ceiling, v)) : ceiling);

/**
 * The limits for one console: the built-in ceilings, tightened by the settings.
 * @param {object} [config]  the bridge's config (uses config.safety[console])
 * @param {'foh'|'mon'} cid
 */
export function limitsFor(config, cid) {
  const s = config?.safety?.[cid] || {};
  return {
    faderMaxDb: clampNum(s.faderMaxDb, CEILINGS.faderMaxDb, -30),
    mainMaxDb: clampNum(s.mainMaxDb, CEILINGS.mainMaxDb, -30),
    stepMaxDb: clampNum(s.stepMaxDb, CEILINGS.stepMaxDb, 1),
    phantomLocked: Array.isArray(s.phantomLocked) ? [...new Set(s.phantomLocked.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 32))].sort((a, b) => a - b) : [],
    confirm: Array.isArray(s.confirm) ? s.confirm.filter(k => k in CONFIRM_KINDS) : []
  };
}

/** Read the safety settings from the Settings form, keeping only what makes sense. */
export function cleanSafety(input = {}) {
  const out = {};
  for (const cid of ['foh', 'mon']) {
    const s = input[cid] || {};
    const l = limitsFor({ safety: { [cid]: s } }, cid);
    out[cid] = {
      phantomLocked: l.phantomLocked,
      confirm: l.confirm,
      ...(typeof s.faderMaxDb === 'number' ? { faderMaxDb: l.faderMaxDb } : {}),
      ...(typeof s.mainMaxDb === 'number' ? { mainMaxDb: l.mainMaxDb } : {}),
      ...(typeof s.stepMaxDb === 'number' ? { stepMaxDb: l.stepMaxDb } : {})
    };
  }
  return out;
}
