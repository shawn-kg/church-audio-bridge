// Settings saved on the Mac mini in data/config.json (never committed).
// Console addresses are entered on the setup page the first time the bridge runs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULTS = {
  port: 8787,
  consoles: {
    foh: { label: 'FOH X32', host: '' },
    mon: { label: 'Monitor X32', host: '' }
  },
  pins: { team: null, override: null },
  // Bitfocus Companion on this Mac, and where the existing Stream Deck buttons are ("page/row/column").
  companion: { url: 'http://127.0.0.1:8000', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } },
  // Per-console safety settings (see src/safety/limits.js): they can only make the bridge stricter.
  safety: { foh: {}, mon: {} }
};

export function loadConfig(dir) {
  const file = path.join(dir, 'config.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  const cfg = {
    ...DEFAULTS,
    ...saved,
    consoles: {
      foh: { ...DEFAULTS.consoles.foh, ...saved.consoles?.foh },
      mon: { ...DEFAULTS.consoles.mon, ...saved.consoles?.mon }
    },
    pins: { ...DEFAULTS.pins, ...saved.pins },
    companion: {
      ...DEFAULTS.companion,
      ...saved.companion,
      buttons: { ...DEFAULTS.companion.buttons, ...saved.companion?.buttons }
    },
    safety: { foh: { ...saved.safety?.foh }, mon: { ...saved.safety?.mon } }
  };
  // Environment overrides, for running against the simulator.
  if (process.env.BRIDGE_FOH_HOST) cfg.consoles.foh.host = process.env.BRIDGE_FOH_HOST;
  if (process.env.BRIDGE_MON_HOST) cfg.consoles.mon.host = process.env.BRIDGE_MON_HOST;
  if (process.env.BRIDGE_PORT) cfg.port = Number(process.env.BRIDGE_PORT);
  return cfg;
}

export function saveConfig(dir, cfg) {
  fs.mkdirSync(dir, { recursive: true });
  const { port, consoles, pins, companion, safety } = cfg;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, consoles, pins, companion, safety }, null, 2), { mode: 0o600 });
}

export function needsSetup(cfg) {
  return !cfg.consoles.foh.host || !cfg.consoles.mon.host || !cfg.pins.team;
}

/** Store a PIN as a salted scrypt hash, never as the PIN itself. */
export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function checkPin(pin, stored) {
  if (!stored || pin === undefined || pin === null) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(String(pin), salt, 32);
  const want = Buffer.from(hash, 'hex');
  return test.length === want.length && crypto.timingSafeEqual(test, want);
}
