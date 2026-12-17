// Pressing the existing Stream Deck buttons through Bitfocus Companion, so the bridge uses the
// same actions the team already trusts (Load Sunday Scene, the ears scenes, Waves).
//
// Companion 3 accepts POST /api/location/<page>/<row>/<column>/press on its web port (8000 by
// default). To check on the Mac mini: the port, and each button's location in the setup page.

/** Parse "1/0/2" into page, row, column. */
export function parseLocation(loc) {
  const m = String(loc || '').trim().match(/^(\d+)\/(\d+)\/(\d+)$/);
  return m ? { page: Number(m[1]), row: Number(m[2]), column: Number(m[3]) } : null;
}

/**
 * @param {string} baseUrl  e.g. "http://127.0.0.1:8000"
 * @param {string} location "page/row/column"
 */
export async function press(baseUrl, location) {
  const loc = parseLocation(location);
  if (!loc) throw new Error('No Companion button location set for this action (see Settings).');
  const url = `${String(baseUrl).replace(/\/$/, '')}/api/location/${loc.page}/${loc.row}/${loc.column}/press`;
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Companion answered ${res.status}`);
  return true;
}
