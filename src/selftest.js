// The install-day self-test: one list of what works and what doesn't. It reads and asks; it never
// changes a desk or presses a button. (The AI check sends each provider one short question.)
import fs from 'node:fs';
import path from 'node:path';
import { channelInput, aes50Slot } from './x32/patch.js';
import { check as checkCompanion } from './companion.js';
import { macChecks } from './mac.js';
import { AES50_LINK } from './knowledge/setup.js';

const item = (group, status, title, detail) => ({ group, status, title, detail });
const wait = ms => new Promise(r => setTimeout(r, ms));
const isLocal = host => /^(127\.|localhost)/.test(String(host || ''));

async function desk(id, c) {
  const at = c?.label ?? id;
  if (!c?.host) return [item(at, 'problem', 'Address', 'No address yet. Press Find consoles above, or type it in.')];
  if (c.status !== 'online') return [item(at, 'problem', 'Connection', `No answer from ${c.host}. Check it's on, and that this Mac is on the same network (${id === 'foh' ? 'Ethernet' : 'the VoxNet2.4GHz Wi-Fi'}).`)];
  const out = [item(at, 'ok', 'Connection', `${c.info?.name ?? 'Connected'} (${c.info?.model ?? '?'}, firmware ${c.info?.version ?? '?'}) at ${c.host}${isLocal(c.host) ? ': this is the simulator, not a desk' : ''}.`)];
  const missing = [...c.params.keys()].filter(p => !c.values.has(p));
  out.push(!c.filled && missing.length ? item(at, 'warn', 'Settings read', `Still reading: ${missing.length} to go. Run this again in a few seconds.`)
    : missing.length ? item(at, 'problem', 'Settings read', `${missing.length} of ${c.params.size} didn't answer, for example ${missing[0]}. On Wi-Fi, move closer or restart the bridge.`)
      : item(at, 'ok', 'Settings read', `All ${c.params.size}.`));
  // How quickly the desk answers, and whether answers get lost: this is what makes an Apply fail.
  const times = [];
  for (let i = 0; i < 20; i++) {
    const t = Date.now();
    if (await c.readBack('/main/st/mix/on', 500) !== undefined) times.push(Date.now() - t);
  }
  const worst = Math.max(0, ...times);
  out.push(item(at, times.length < 18 ? 'problem' : times.length < 20 || worst > 200 ? 'warn' : 'ok', 'Answers', `${times.length} of 20 came back${times.length ? `, the slowest in ${worst} ms` : ''}.${times.length < 20 ? ' Lost answers mean a weak network.' : ''}`));
  c.watchMeters(5000);
  let live = false;
  for (let i = 0; i < 15 && !live; i++) { live = c.mainLevelDb() !== null; if (!live) await wait(100); }
  out.push(item(at, live ? 'ok' : 'problem', 'Meters', live ? 'Levels are coming in.' : 'No levels came in, so the signal checks won\'t work.'));
  return out;
}

/** Whether the two desks are the right way round and cabled the way the bridge expects. */
function link(foh, mon) {
  if (foh?.status !== 'online' || mon?.status !== 'online') return [];
  const g = 'Between the desks';
  const out = [];
  if (foh.host === mon.host) return [item(g, 'problem', 'Two desks', 'Both addresses are the same desk.')];
  const takes = Array.from({ length: 32 }, (_, i) => channelInput(mon, i + 1).via?.kind).filter(k => k === AES50_LINK.mon).length;
  const swapped = Array.from({ length: 32 }, (_, i) => channelInput(foh, i + 1).via?.kind).filter(k => k === AES50_LINK.foh).length > 16 && takes < 8;
  out.push(swapped ? item(g, 'problem', 'The right way round', 'The FOH address looks like the monitor desk, and the other way round. Swap the two addresses.')
    : takes >= 24 ? item(g, 'ok', 'Monitor inputs', `${takes} of its 32 channels come from FOH over AES50 ${AES50_LINK.mon}.`)
      : item(g, 'warn', 'Monitor inputs', `Only ${takes} of its 32 channels come from FOH over AES50 ${AES50_LINK.mon}. The bridge was set up for nearly all of them: check the patch, or tell whoever looks after the bridge.`));
  const tb = channelInput(mon, 7).via;
  out.push(tb?.kind === AES50_LINK.mon && tb.n === 40 ? item(g, 'ok', 'Booth talkback', "Monitor channel 7 is FOH's talkback, as expected. The bridge never touches it.")
    : item(g, 'warn', 'Booth talkback', `Monitor channel 7 is fed by ${tb?.label ?? 'something else'}, not AES50 A 40. The bridge leaves channel 7 alone; check that's still where the talkback is.`));
  const first = aes50Slot(foh, AES50_LINK.foh, 1);
  out.push(first?.kind === 'AN' ? item(g, 'ok', 'FOH sends its inputs', `Slot 1 carries ${first.label}.`) : item(g, 'warn', 'FOH sends its inputs', `Slot 1 carries ${first?.label ?? 'unknown'}, not local input 1.`));
  return out;
}

/**
 * @param {object} o
 * @param {Map<string, object>} o.clients
 * @param {object} o.config
 * @param {string} o.dataDir
 * @param {() => Array<{id: string, label: string, test: () => Promise<{model: string, ms: number}>}>} o.providers  the AI services with a key
 * @param {{on: boolean, why: string}} o.lock
 * @param {Date} o.now
 */
export async function selfTest({ clients, config, dataDir, providers, lock, now, mac = macChecks, companion = checkCompanion }) {
  const foh = clients.get('foh');
  const mon = clients.get('mon');
  const ais = providers();
  const [f, m, comp, macs, ai] = await Promise.all([
    desk('foh', foh), desk('mon', mon),
    companion(config.companion.url, config.companion.buttons).catch(e => ({ ok: false, message: e.message, buttons: {} })),
    mac().catch(e => [{ title: 'The Mac checks', status: 'problem', detail: e.message }]),
    Promise.all(ais.map(p => p.test().then(r => item('AI for Ask', 'ok', p.label, `Answered in ${(r.ms / 1000).toFixed(1)} s (${r.model}).`), e => item('AI for Ask', 'problem', p.label, e.message))))
  ]);
  const own = [];
  own.push(config.pins.team ? item('The bridge', 'ok', 'Team PIN', 'Set.') : item('The bridge', 'problem', 'Team PIN', 'Not set: nobody can apply a change yet.'));
  try {
    const t = path.join(dataDir, `.selftest-${process.pid}`);
    fs.writeFileSync(t, 'ok');
    fs.unlinkSync(t);
    own.push(item('The bridge', 'ok', 'History and undo', 'The data folder can be written to.'));
  } catch (e) { own.push(item('The bridge', 'problem', 'History and undo', `The data folder can't be written to (${e.code ?? e.message}), so nothing can be logged or undone.`)); }
  own.push(item('The bridge', 'check', "This Mac's clock", `${now.toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. The Sunday lock goes by it (now ${lock.on ? 'on' : 'off'}), so check it's right.`));
  own.push(config.email?.user && config.email.pass && config.email.to?.length ? item('The bridge', 'ok', 'Weekly email', `Set up for ${config.email.to.length} address${config.email.to.length === 1 ? '' : 'es'}. Use Send a test email to be sure.`) : item('The bridge', 'warn', 'Weekly email', 'Not set up. The summary is still on History.'));
  const unset = Object.entries(comp.buttons).filter(([, b]) => b.ok === null).length;
  const bad = Object.values(comp.buttons).filter(b => b.ok === false).length;
  const items = [
    ...f, ...m, ...link(foh, mon),
    item('Companion', comp.ok ? 'ok' : 'problem', 'Connection', comp.message),
    ...(bad || unset ? [item('Companion', bad ? 'problem' : 'warn', 'Buttons', bad ? `${bad} button location${bad === 1 ? ' is' : 's are'} written wrong: use page/row/column.` : `${unset} of ${Object.keys(comp.buttons).length} aren't set, so people press them on the Stream Deck.`)] : [item('Companion', 'check', 'Buttons', 'All have a location. Press each once from Start up to be sure it is the right one.')]),
    ...macs.map(x => item('Waves on this Mac', x.status === 'unknown' ? 'warn' : x.status, x.title, x.detail)),
    ...(ai.length ? ai : [item('AI for Ask', 'warn', 'Keys', 'No AI key is saved, so the simple reader answers.')]),
    ...own
  ];
  return { items, problems: items.filter(x => x.status === 'problem').length };
}
