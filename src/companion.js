// Pressing the existing Stream Deck buttons through Bitfocus Companion, so the bridge uses the
// same actions the team already trusts (Load Sunday Scene, the ears scenes, Waves).
//
// Companion's "HTTP API" (Settings → Protocols, on by default) takes
// POST /api/location/<page>/<row>/<column>/press on the same address and port as Companion's own
// web page (http://127.0.0.1:8000 by default). It needs no certificate: Companion's separate
// "HTTPS Web Server" setting is not used and can stay off.
//
// What Companion answers (from its source, companion/lib/Service/HttpApi.ts):
//   200 "ok"          pressed
//   204 "No control"  nothing on that page/row/column (so nothing happened)
//   403               the HTTP API is turned off in Companion's Settings
//   400               the location isn't page/row/column numbers

/**
 * The Stream Deck buttons the page can press. A press reaches the desk without a plan: nothing is
 * read back and the bridge can't undo it, so the page always asks first, saying what it replaces.
 */
export const BUTTONS = Object.freeze({
  loadSunday: { label: 'Load Sunday Scene', consoles: ['foh'], does: "This replaces what's on the FOH X32 now, including any names, levels, EQ, effects and routing changed since that scene was saved." },
  englishEars: { label: 'Load English Ears', consoles: ['mon'], does: "This replaces the in-ear mixes on the monitor X32 with the saved English ones, and anything else saved with them." },
  malayalamEars: { label: 'Load Malayalam Ears', consoles: ['mon'], does: "This replaces the in-ear mixes on the monitor X32 with the saved Malayalam ones, and anything else saved with them." },
  waves: { label: 'Waves', consoles: ['foh'], does: 'This switches the FOH X32 to run through SuperRack. Sound can drop out for a moment.' }
});

/** The question to answer before a press. */
export const pressQuestion = (action, lock) => `${lock ? 'The service is on: have you checked this with whoever is at the desk? ' : ''}Press "${BUTTONS[action].label}"? ${BUTTONS[action].does} The bridge can't undo it.`;

/** Parse "1/0/2" into page, row, column. */
export function parseLocation(loc) {
  const m = String(loc || '').trim().match(/^(\d+)\/(\d+)\/(\d+)$/);
  return m ? { page: Number(m[1]), row: Number(m[2]), column: Number(m[3]) } : null;
}

const base = url => String(url || 'http://127.0.0.1:8000').trim().replace(/\/+$/, '');

/** Plain words for a failed request to Companion. */
function unreachable(url, e) {
  const tls = /^https:/i.test(url) || /ssl|tls|certificate|EPROTO/i.test(String(e?.cause?.code || e?.cause?.message || e?.message));
  if (tls) return `Couldn't reach Companion at ${url}. Use the plain http:// address of Companion's own page (usually http://127.0.0.1:8000); the bridge doesn't need Companion's HTTPS server or a certificate.`;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `Companion at ${url} didn't answer in time. Is Companion running on this Mac?`;
  return `Couldn't reach Companion at ${url}. Check Companion is running and the address matches the one Companion's launcher window shows (usually http://127.0.0.1:8000).`;
}

/** Turn Companion's answer into an error, or nothing when it pressed. */
function explain(status, where) {
  if (status === 204) return `Companion has no button at ${where} (page/row/column; rows and columns count from 0). Check the location in Companion's Buttons view.`;
  if (status === 403) return "Companion's HTTP API is turned off. In Companion: Settings → Protocols → HTTP API, turn it on. (The HTTPS server isn't needed.)";
  if (status === 400) return `Companion didn't accept the location ${where}.`;
  if (status === 404) return 'Companion answered "not found": it may be an old version without this HTTP API. Update Companion to version 3 or newer.';
  if (status < 200 || status >= 300) return `Companion answered ${status}.`;
  return null;
}

/**
 * @param {string} baseUrl  e.g. "http://127.0.0.1:8000"
 * @param {string} location "page/row/column"
 */
export async function press(baseUrl, location) {
  const loc = parseLocation(location);
  if (!loc) throw new Error('No Companion button location set for this action (see Settings).');
  const url = base(baseUrl);
  const where = `${loc.page}/${loc.row}/${loc.column}`;
  let res;
  try {
    res = await fetch(`${url}/api/location/${where}/press`, { method: 'POST', signal: AbortSignal.timeout(4000) });
  } catch (e) {
    // Sent but never answered: Companion may well have run the button.
    const maybe = ['TimeoutError', 'AbortError'].includes(e?.name) || ['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT'].includes(e?.cause?.code);
    if (maybe) throw Object.assign(new Error("Companion didn't answer, so the button may or may not have been pressed. Look at the desk before pressing it again."), { maybe: true });
    throw new Error(unreachable(url, e));
  }
  const why = explain(res.status, where);
  if (why) throw new Error(why);
  return true;
}

/**
 * Check Companion without pressing anything: is it there, and is its HTTP API on? Reading a
 * custom variable changes nothing: Companion answers 403 when the API is off, and 200 or 404
 * (no such variable) when it's on. Whether a button sits at each location only shows on a
 * press (Companion answers 204 for an empty one), so the locations are checked for form only.
 * @param {string} baseUrl
 * @param {Record<string, string>} buttons  action → "page/row/column" ('' = not set)
 */
export async function check(baseUrl, buttons = {}) {
  const url = base(baseUrl);
  const out = { ok: false, message: '', buttons: {} };
  for (const [action, loc] of Object.entries(buttons)) {
    if (!String(loc || '').trim()) out.buttons[action] = { ok: null, message: 'Not set: the page asks people to press it on the Stream Deck.' };
    else if (!parseLocation(loc)) out.buttons[action] = { ok: false, message: 'Write it as page/row/column, for example 1/0/2.' };
    else out.buttons[action] = { ok: true, message: 'Looks right; press it once under Start up on Ask to be sure.' };
  }
  let res;
  try {
    res = await fetch(`${url}/api/custom-variable/church_bridge_check/value`, { method: 'GET', signal: AbortSignal.timeout(4000) });
  } catch (e) {
    out.message = unreachable(url, e);
    return out;
  }
  if (res.status === 403) { out.message = explain(403); return out; }
  if (res.status >= 500) { out.message = `Companion answered ${res.status}.`; return out; }
  out.ok = true;
  out.message = `Companion answered at ${url} and its HTTP API is on.`;
  return out;
}
