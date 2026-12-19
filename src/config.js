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
  pins: { team: null },
  // Bitfocus Companion on this Mac, and where the existing Stream Deck buttons are ("page/row/column").
  companion: { url: 'http://127.0.0.1:8000', buttons: { loadSunday: '', englishEars: '', malayalamEars: '', waves: '' } },
  // Per-console safety settings (see src/safety/limits.js): they can only make the bridge stricter.
  safety: { foh: {}, mon: {} },
  // The hosted AI for the Ask tab: the main provider and a backup ('gemini', 'groq' or 'none'),
  // each with its own key and model (blank for the default). Keys are stored here in plain text
  // (they have to be sent to the provider), in a file only this user can read.
  ai: { provider: 'gemini', backup: 'groq', models: { groq: '', gemini: '' }, keys: { groq: '', gemini: '' } },
  // The weekly summary by email, sent through Gmail after each Sunday's snapshot. The app password
  // is stored here like the AI keys and never sent back to the page.
  email: { user: '', pass: '', to: [] }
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
    safety: { foh: { ...saved.safety?.foh }, mon: { ...saved.safety?.mon } },
    email: { ...DEFAULTS.email, ...saved.email, to: [...(saved.email?.to || [])] },
    ai: { ...DEFAULTS.ai, ...saved.ai, models: { ...DEFAULTS.ai.models, ...saved.ai?.models }, keys: { ...DEFAULTS.ai.keys, ...saved.ai?.keys } }
  };
  // 4.3 saved one model for the one provider.
  if (saved.ai?.model && saved.ai.provider in cfg.ai.models && !saved.ai.models) cfg.ai.models[saved.ai.provider] = saved.ai.model;
  delete cfg.ai.model;
  // Environment overrides, for running against the simulator.
  if (process.env.BRIDGE_FOH_HOST) cfg.consoles.foh.host = process.env.BRIDGE_FOH_HOST;
  if (process.env.BRIDGE_MON_HOST) cfg.consoles.mon.host = process.env.BRIDGE_MON_HOST;
  if (process.env.BRIDGE_PORT) cfg.port = Number(process.env.BRIDGE_PORT);
  if (process.env.GROQ_API_KEY) cfg.ai.keys.groq = process.env.GROQ_API_KEY;
  if (process.env.GEMINI_API_KEY) cfg.ai.keys.gemini = process.env.GEMINI_API_KEY;
  return cfg;
}

export function saveConfig(dir, cfg) {
  fs.mkdirSync(dir, { recursive: true });
  const { port, consoles, pins, companion, safety, ai, email } = cfg;
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ port, consoles, pins, companion, safety, ai, email }, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600); // the mode above only applies when the file is new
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
