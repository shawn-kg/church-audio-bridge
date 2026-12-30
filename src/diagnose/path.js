// The signal-path engine: follow one channel from its input to where it should be heard,
// stage by stage, and say what was found at each stage.
//
// It reads the live copy of a console (and the input meters while someone is troubleshooting)
// and never writes. When a stage is a setting the bridge may change (a mute, a fader, a send,
// 48V), its step carries the change that would fix it; the caller turns those into a plan that
// goes through the same rules, PIN, read-back and Undo as everything else. Patch, gate,
// compressor and insert stages are only ever reported: they are left to the desk.
//
// A step:
//   { stage, title, status, detail, fix?, change? }
//   status: ok | problem (checked, wrong, very likely the cause) | check (by hand) | unknown
// A finding (for the AI tools): { stage, issue, severity, suggestedFix, change? }
import { faderToDb, dbToFader, gainToDb, formatDb } from '../x32/law.js';
import { dcaList, muteGroupList } from '../x32/params.js';
import { SIGNAL_THRESHOLD_DB } from '../x32/meters.js';
import { channelInput, channelsOnHeadamp, aes50Slot, physicalOut, TAPS, POST_FADER_TAPS, OUT_POS, posFollowsMute, posFollowsFader, insertName, gateThrDb, outSrcName } from '../x32/patch.js';
import { CHANNELS, AES50_LINK } from '../knowledge/setup.js';

export const two = n => String(n).padStart(2, '0');
const three = n => String(n).padStart(3, '0');
export const SILENT_DB = -60; // a fader or send at or below this counts as off
export const isOnline = c => !!c && c.status === 'online';
export const CONSOLE_LABEL = { foh: 'FOH X32', mon: 'monitor X32' };

/**
 * The buses that carry a channel on to main L/R (its subgroups). A send set to "subgroup" on the
 * desk is only on or off: it has no level of its own, so its level isn't looked at.
 */
export function subgroupsOf(c, ch) {
  const out = [];
  for (let b = 1; b <= 16; b++) {
    const send = `/ch/${two(ch)}/mix/${two(b)}`;
    if (!c.get(`/bus/${two(b)}/mix/st`) || !c.get(`${send}/on`)) continue;
    const tap = c.get(`/ch/${two(ch)}/mix/${two(b % 2 ? b : b - 1)}/type`);
    if (TAPS[tap] === 'subgroup' || faderToDb(c.get(`${send}/level`) ?? 0) > SILENT_DB) out.push(b);
  }
  return out;
}

export const step = (stage, title, status, detail, fix, change) => ({ stage, title, status, detail, ...(fix ? { fix } : {}), ...(change ? { change } : {}) });
// "Channel 13" -> "channel 13", but "DCA 3 (Keys)" and "Main L/R" keep their capitals where they matter.
export const lowerFirst = t => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
export const listText = (xs, max = 4) => (xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} and ${xs.length - max} more`);

/**
 * Checks on one console. `lastLevel(cid, path)` finds the level a fader had before it was pulled
 * down, from the history, so a fix can put it back where it was.
 */
export function checker(cid, c, lastLevel = () => undefined) {
  /** The level to bring a silent fader or send back to: the last one in the history, or a safe default. */
  function restoreLevel(path) {
    const isSend = /\/mix\/\d\d\/level$/.test(path);
    const top = /^\/(main|mtx)\//.test(path) ? 0 : 5;
    const last = lastLevel(cid, path);
    if (typeof last === 'number' && faderToDb(last) > SILENT_DB) {
      const db = Math.min(top, faderToDb(last));
      return { value: dbToFader(db), note: `back to ${formatDb(db)}, where it was before` };
    }
    const db = isSend ? -10 : 0;
    return { value: dbToFader(db), note: `to ${formatDb(db)} (no earlier level in the history; adjust it on Levels after)` };
  }

  const on = (stage, path, title, what) => {
    const v = c.get(path);
    if (v === undefined) return step(stage, title, 'unknown', 'Not read from the console yet.');
    if (v) return step(stage, title, 'ok', `${what} is on.`);
    const isSend = /\/mix\/\d\d\/on$/.test(path);
    return step(stage, title, 'problem', `${what} is ${isSend ? 'off' : 'muted'}.`, `${isSend ? 'Turn on' : 'Unmute'} ${lowerFirst(what)}.`,
      { console: cid, path, value: 1, what: `${title}: ${isSend ? 'turn on' : 'unmute'}` });
  };

  const fader = (stage, path, title, what) => {
    const v = c.get(path);
    if (v === undefined) return step(stage, title, 'unknown', 'Not read from the console yet.');
    const db = faderToDb(v);
    if (db <= SILENT_DB) {
      const r = restoreLevel(path);
      return step(stage, title, 'problem', `${what} is at ${formatDb(db)}.`, `Bring ${lowerFirst(what)} up ${r.note}.`,
        { console: cid, path, value: r.value, what: `${title}: ${formatDb(db)} → ${formatDb(faderToDb(r.value))}` });
    }
    return step(stage, title, 'ok', `${what} is at ${formatDb(db)}.`);
  };

  // A mix meter is a clue, not proof: silence may just mean nothing is playing right now.
  const meter = (stage, db, title, what) => {
    if (db === null || db === undefined) return step(stage, title, 'unknown', 'Meters are starting; check again in a second.');
    if (db > SIGNAL_THRESHOLD_DB) return step(stage, title, 'ok', `${what} is reading ${formatDb(db).replace(' dB', ' dBFS')}.`);
    return step(stage, title, 'check', `${what} shows no sound right now.`, 'If something is playing, look at the steps above; otherwise play something and check again.');
  };

  /** Name a strip for people: "Ch 13 (Red Vox)", "Aux in 5", "Bus 6 (Vocal Subgrp)". */
  const stripName = (kind, n) => {
    const word = { ch: 'Ch', auxin: 'Aux in', bus: 'Bus' }[kind];
    const name = c.get(`/${kind}/${two(n)}/config/name`);
    const plain = `${word} ${n}`;
    return name && name.replace(/\s+/g, '').toLowerCase() !== plain.replace(/\s+/g, '').toLowerCase() ? `${plain} (${name})` : plain;
  };

  /** Every channel, aux in and bus assigned to DCA n (group 'dca') or mute group n (group 'mute'). */
  const membersOf = (group, n) => {
    const out = [];
    for (const [kind, count] of [['ch', 32], ['auxin', 8], ['bus', 16]]) {
      for (let i = 1; i <= count; i++) if ((c.get(`/${kind}/${two(i)}/grp/${group}`) || 0) & (1 << (n - 1))) out.push(stripName(kind, i));
    }
    return out;
  };

  const dcaLabel = d => {
    const name = c.get(`/dca/${d}/config/name`);
    return `DCA ${d}${name ? ` (${name})` : ''}`;
  };

  const muteGroup = (g, title = `Mute group ${g}`) => {
    const v = c.get(`/config/mute/${g}`);
    if (v === undefined) return step('groups', title, 'unknown', 'Not read from the console yet.');
    const members = membersOf('mute', g);
    if (!v) return step('groups', title, 'ok', `Mute group ${g} is off.`);
    if (!members.length) return step('groups', title, 'ok', `Mute group ${g} is on, but nothing is assigned to it.`);
    return step('groups', title, 'problem', `Mute group ${g} is on, muting ${listText(members)}. Its own mute buttons won't show it.`,
      `Turn mute group ${g} off${members.length > 1 ? ` (that unmutes all ${members.length})` : ''}.`,
      { console: cid, path: `/config/mute/${g}`, value: 0, what: `Mute group ${g}: turn off (unmutes ${members.length === 1 ? members[0] : `${members.length} strips`})` });
  };

  /**
   * The DCAs and mute groups a strip belongs to: ways it can be muted or turned down
   * while its own mute button and fader look fine. A DCA's fader only matters after the fader.
   */
  const groups = (prefix, { dcaFaders = true } = {}) => {
    const out = [];
    for (const d of dcaList(c.get(`${prefix}/grp/dca`) || 0)) {
      const label = dcaLabel(d);
      out.push(on('groups', `/dca/${d}/on`, `${label} mute`, label));
      if (dcaFaders) out.push(fader('groups', `/dca/${d}/fader`, `${label} fader`, label));
    }
    for (const g of muteGroupList(c.get(`${prefix}/grp/mute`) || 0)) out.push(muteGroup(g));
    return out;
  };

  return { cid, c, on, fader, meter, stripName, membersOf, dcaLabel, muteGroup, groups };
}

/** The checks to make by hand for a silent channel, in signal order. */
export function handChecks(ch) {
  const info = CHANNELS[ch];
  return (info?.path || ['Check the source, its cable and the snake input']).map(t => step('source', t, 'check', 'Check by hand, in this order.'));
}

/** Where the channel's signal comes from, as a step; null when the patch isn't known. */
function patchStep(c, ch, label, cid) {
  const inp = channelInput(c, ch);
  if (!inp.known) return { inp, step: null };
  if (inp.source === 'off') {
    return { inp, step: step('patch', 'Input patch', 'problem', `Channel ${ch}'s source is set to off on the ${label}, so nothing reaches it.`, `Set channel ${ch}'s source at the desk (Routing, or the channel's Config page). The bridge leaves routing to the desk.`) };
  }
  const where = inp.place ? ` from ${inp.place}${inp.via && !/^local input/.test(inp.via.label) && inp.block?.startsWith('UIN') ? ` (${inp.via.label})` : ''}` : '';
  // A signal over the link between the consoles has its preamp on the other console.
  const overLink = inp.via && inp.via.kind === AES50_LINK[cid];
  const pre = !overLink && inp.headamp !== null && inp.headamp !== undefined ? `, preamp ${three(inp.headamp)}` : '';
  return { inp, step: step('patch', 'Input patch', 'ok', `Channel ${ch} takes ${inp.source}${where}${pre}.`) };
}

/**
 * A channel that comes over the AES50 cable from the other console: what that console sends on
 * the slot. `upstream` is the channel on the other console carrying the same input, so its meter
 * can be compared, or the card when it comes back from SuperRack.
 */
function linkStep(consoles, cid, slot) {
  const other = cid === 'mon' ? 'foh' : 'mon';
  const oc = consoles[other];
  const OL = CONSOLE_LABEL[other];
  const Ol = OL[0].toUpperCase() + OL.slice(1);
  const port = AES50_LINK[other];
  const title = `Over AES50 from the ${OL}`;
  if (!isOnline(oc)) return { step: step('link', title, 'unknown', `The ${OL} isn't answering, so what it sends on AES50 ${port} ${slot} can't be checked.`) };
  const sl = aes50Slot(oc, port, slot);
  if (!sl) return { step: step('link', title, 'unknown', `The ${OL}'s AES50 routing hasn't been read yet.`) };
  if (sl.kind === 'AN') {
    const chans = channelsOnHeadamp(oc, sl.n - 1);
    const at = chans.length ? ` (its channel ${chans[0]}${CHANNELS[chans[0]] ? `, ${CHANNELS[chans[0]].name}` : ''})` : '';
    return { step: step('link', title, 'ok', `${Ol} sends its local input ${sl.n}${at} on AES50 ${port} ${slot}.`), upstream: { console: other, input: sl.n, channel: chans[0] } };
  }
  if (sl.kind === 'CARD') {
    return { step: step('link', title, 'ok', `${Ol} sends card ${sl.n} on AES50 ${port} ${slot}: the signal back from SuperRack. If SuperRack stops, the ${CONSOLE_LABEL[cid]} loses this channel too.`), upstream: { console: other, card: sl.n } };
  }
  if (['A', 'B', 'UIN'].includes(sl.kind)) return { step: step('link', title, 'ok', `${Ol} sends ${sl.label} on AES50 ${port} ${slot}.`), upstream: null };
  return { step: step('link', title, 'problem', `${Ol} sends ${sl.label} on AES50 ${port} ${slot} (block ${sl.block}), not an input.`,
    `At the ${OL}, check Routing → AES50 ${port}: slots ${Math.floor((slot - 1) / 8) * 8 + 1}-${Math.floor((slot - 1) / 8) * 8 + 8} should carry the inputs. The bridge leaves routing to the desk.`) };
}

/**
 * What to check when a channel is silent at its console: 48V and gain on the preamp that
 * actually feeds it, the card (SuperRack) when it comes from there, then the hand checks.
 */
function silentInputSteps(k, ch, inp) {
  const steps = [];
  const name = CHANNELS[ch]?.name || `Channel ${ch}`;
  if (inp?.block?.startsWith('CARD')) {
    steps.push(step('source', 'SuperRack (the card)', 'check', `Channel ${ch} comes from the card, so it passes through SuperRack on the Mac mini.`, 'Check SuperRack is open and passing audio, and the Mac mini sees the X32 as its sound card.'));
  }
  const ha = inp ? inp.headamp : ch - 1;
  if (ha !== null && ha !== undefined) {
    const p = `/headamp/${three(ha)}`;
    const need = CHANNELS[ch]?.phantom;
    const phantom = k.c.get(`${p}/phantom`);
    if (need && phantom === 0) {
      steps.push(step('preamp', '48V phantom power', 'problem', `${name} needs 48V and it is off.`, `Turn on 48V for channel ${ch} on the ${CONSOLE_LABEL[k.cid]}.`,
        { console: k.cid, path: `${p}/phantom`, value: 1, what: `48V for channel ${ch} (${name}): turn on` }));
    } else if (need && phantom === 1) steps.push(step('preamp', '48V phantom power', 'ok', '48V is on.'));
    const gain = k.c.get(`${p}/gain`);
    if (gain !== undefined) steps.push(step('preamp', 'Preamp gain', 'ok', `Gain is ${formatDb(gainToDb(gain))}; a silent meter isn't a gain problem.`));
  }
  steps.push(...handChecks(ch));
  return steps;
}

/** Gate and insert: they can silence a channel that has signal. Reported, never changed. */
function processingSteps(c, ch, levelDb) {
  const p = `/ch/${two(ch)}`;
  const steps = [];
  if (c.get(`${p}/gate/on`)) {
    const thr = c.get(`${p}/gate/thr`);
    if (thr !== undefined && typeof levelDb === 'number' && levelDb > SIGNAL_THRESHOLD_DB && levelDb < gateThrDb(thr)) {
      steps.push(step('gate', 'Gate', 'problem', `The gate is on with its threshold at ${formatDb(gateThrDb(thr))}, above the signal (${formatDb(levelDb).replace(' dB', ' dBFS')}), so it is probably staying closed.`,
        `Lower the gate threshold, or turn the gate off, on channel ${ch} at the desk. The bridge leaves gates to the desk.`));
    } else if (thr !== undefined) steps.push(step('gate', 'Gate', 'ok', `The gate is on, threshold ${formatDb(gateThrDb(thr))}.`));
  }
  if (c.get(`${p}/insert/on`)) {
    const sel = c.get(`${p}/insert/sel`);
    if (sel) steps.push(step('insert', 'Insert', 'ok', `The channel goes through an insert (${insertName(sel)}); if that effect is off or muted, the channel is too.`));
  }
  return steps;
}

/** The outputs (main XLR, aux, P16) that carry a bus. */
function outputsOf(c, bus) {
  const want = 3 + bus;
  const out = [];
  let read = false;
  for (const [kind, count, word] of [['main', 16, 'Output'], ['aux', 6, 'Aux out'], ['p16', 16, 'P16']]) {
    for (let n = 1; n <= count; n++) {
      const v = c.get(`/outputs/${kind}/${two(n)}/src`);
      if (v === undefined) continue;
      read = true;
      if (v === want) out.push({ kind, n, label: `${word} ${n}` });
    }
  }
  return { read, out };
}

/** Where a mix bus leaves the console. `expect` is the main output it should be on, if known. */
function outputStep(c, bus, expect) {
  const { read, out } = outputsOf(c, bus);
  if (!read) return null;
  if (expect) {
    // The XLR output may be patched to something other than the console's own output (Routing → Out 1-16).
    const po = physicalOut(c, expect);
    if (po && po.kind !== 'OUT') {
      return step('output', `Output ${expect} patch`, 'problem', `The XLR output ${expect} plays ${po.label} (block ${po.block}), not the console's output ${expect}.`, `At the desk, set Routing → Out 1-16 so output ${expect} plays OUT ${expect}. The bridge leaves routing to the desk.`);
    }
    const v = c.get(`/outputs/main/${two(expect)}/src`);
    if (v !== undefined && v !== 3 + bus) {
      return step('output', `Output ${expect} patch`, 'problem', `Output ${expect} carries ${outSrcName(v)}, not mix ${bus}.`, `Patch output ${expect} back to mix ${bus} at the desk (Routing, Out 1-16). The bridge leaves routing to the desk.`);
    }
    if (v !== undefined) return step('output', `Output ${expect} patch`, 'ok', `Output ${expect} carries mix ${bus}.`);
  }
  if (!out.length) return step('output', 'Output patch', 'check', `No output is patched to mix ${bus}.`, `Check at the desk (Routing) which output mix ${bus} should leave from.`);
  return step('output', 'Output patch', 'ok', `Mix ${bus} leaves from ${listText(out.map(o => o.label))}.`);
}

/**
 * Walk one channel's signal path on one console.
 * @param {{foh?: object, mon?: object}} consoles  objects with status, get(path) and the meter readers
 * @param {object} q
 * @param {'foh'|'mon'} q.console
 * @param {number} q.channel  1–32
 * @param {'main'|{bus: number}|{mtx: number}} [q.dest]  where it should be heard (default main)
 * @param {string} [q.person]  a singer's name, for an in-ear: titles then read "Blue's mic …"
 * @param {number} [q.output]  the main output the bus should leave from, if known
 * @param {Function} [q.lastLevel]
 * @returns {{steps: Array, findings: Array, stopped: boolean}}
 *   stopped: the walk ended early because the signal never reached the console.
 */
export function walk(consoles, q) {
  const cid = q.console || 'foh';
  const ch = Number(q.channel);
  const dest = q.dest || 'main';
  const c = consoles[cid];
  const label = CONSOLE_LABEL[cid];
  const Label = label[0].toUpperCase() + label.slice(1);
  const k = checker(cid, c, q.lastLevel);
  const p = `/ch/${two(ch)}`;
  const steps = [];
  const done = stopped => ({ steps, findings: findingsOf(steps), stopped });

  if (!(ch >= 1 && ch <= 32)) {
    steps.push(step('console', 'Pick a channel', 'unknown', 'Channels are 1 to 32.'));
    return done(true);
  }
  if (!isOnline(c)) {
    steps.push(step('console', `${Label} connected`, 'unknown', `The ${label} is not answering, so nothing can be checked on it.`,
      cid === 'mon' ? 'Check the Mac mini is on VoxNet2.4GHz and the monitor X32 is on.' : 'Check the Mac mini is on the FOH network and the console is on.'));
    return done(true);
  }
  const name = CHANNELS[ch]?.name || `Channel ${ch}`;
  const toWhat = dest === 'main' ? 'the main mix' : dest.bus ? `mix ${dest.bus}` : dest.p16 ? `P16 channel ${dest.p16}` : `matrix ${dest.mtx}`;
  steps.push(step('console', `${Label} connected`, 'ok', q.person ? `Checking ${q.person}'s ${dest.bus ? 'in-ear' : 'mic'}: their mic (channel ${ch}) in ${toWhat}.` : `Checking channel ${ch}: ${name}, to ${toWhat}.`));

  // 1. Input patch.
  const { inp, step: ps } = patchStep(c, ch, label, cid);
  if (ps) {
    steps.push(ps);
    if (ps.status === 'problem') return done(true);
  }
  // Over the AES50 cable from the other console.
  let upstream;
  if (inp.via && inp.via.kind === AES50_LINK[cid] && consoles[cid === 'mon' ? 'foh' : 'mon']) {
    const l = linkStep(consoles, cid, inp.via.n);
    steps.push(l.step);
    if (l.step.status === 'problem') return done(true);
    upstream = l.upstream;
  }

  // 2. Signal at the console.
  const arriving = q.person ? `${q.person}'s mic arriving at the ${label}` : `Signal arriving at the ${label}`;
  const db = c.channelLevelDb(ch);
  if (db === null || db === undefined) steps.push(step('signal', arriving, 'unknown', 'Meters are starting; check again in a second.'));
  else if (db > SIGNAL_THRESHOLD_DB) steps.push(step('signal', arriving, 'ok', `Channel ${ch} is reading ${formatDb(db).replace(' dB', ' dBFS')}.`));
  else {
    // The monitor X32 takes FOH's inputs over AES50: if FOH hears it, the link or patch is the problem.
    const foh = consoles.foh;
    // Which FOH channel carries the same input: from the AES50 routing, or the same number when it isn't read.
    const fohCh = upstream?.channel ?? (upstream === undefined ? ch : null);
    if (cid === 'mon' && upstream?.card) {
      steps.push(step('signal', arriving, 'problem', `Channel ${ch} shows no signal, and it comes back from SuperRack (card ${upstream.card}).`, 'Check SuperRack is open and passing audio, and the Mac mini sees the X32 as its sound card.'));
      return done(true);
    }
    const atFoh = cid === 'mon' && fohCh && isOnline(foh) ? foh.channelLevelDb(fohCh) : null;
    if (cid === 'mon' && typeof atFoh === 'number' && atFoh > SIGNAL_THRESHOLD_DB) {
      steps.push(step('signal', arriving, 'problem', `The FOH X32 hears it on its channel ${fohCh} but the monitor X32 does not.`, "Check the AES50 cable between the consoles (both ends, and the link lights on the back of each X32), and the monitor X32's input patch for this channel."));
      return done(true);
    }
    if (cid === 'mon') {
      steps.push(step('signal', arriving, 'problem', 'Neither console hears it.', 'The problem is before the consoles: work through the checks below.'));
      const fohIn = fohCh && isOnline(foh) ? channelInput(foh, fohCh) : null;
      steps.push(...(fohIn ? silentInputSteps(checker('foh', foh, q.lastLevel), fohCh, fohIn) : handChecks(fohCh || ch)));
    } else {
      steps.push(step('signal', arriving, 'problem', `Channel ${ch} shows no signal (below ${SIGNAL_THRESHOLD_DB} dBFS).`, 'The problem is before the console: work through the checks by hand below.'));
      steps.push(...silentInputSteps(k, ch, inp));
    }
    return done(true);
  }

  // 3. Gate and insert.
  steps.push(...processingSteps(c, ch, db));

  // 4. The channel itself, then where it goes.
  if (dest === 'main') {
    steps.push(k.on('channel', `${p}/mix/on`, 'Channel mute', `Channel ${ch}`));
    steps.push(k.fader('channel', `${p}/mix/fader`, 'Channel fader', `Channel ${ch}'s fader`));
    steps.push(...k.groups(p));
    // The channel reaches the main mix directly, or through subgroups (buses that feed main).
    const direct = c.get(`${p}/mix/st`);
    const subgroups = subgroupsOf(c, ch);
    if (direct) steps.push(step('route', 'Route to the main mix', 'ok', 'The channel goes straight to main L/R.'));
    for (const b of subgroups) {
      const bl = k.stripName('bus', b);
      steps.push(k.on('bus', `/bus/${two(b)}/mix/on`, `${bl} mute`, bl));
      steps.push(k.fader('bus', `/bus/${two(b)}/mix/fader`, `${bl} fader`, bl));
      steps.push(...k.groups(`/bus/${two(b)}`));
    }
    if (!direct && !subgroups.length) {
      steps.push(step('route', 'Route to the main mix', 'problem', 'The channel is not assigned to main L/R or to any bus that feeds it.', `Assign it to its subgroup, or to main L/R, on the ${label}. The bridge leaves routing to the desk.`));
    }
    steps.push(k.on('main', '/main/st/mix/on', 'Main L/R mute', 'Main L/R'));
    steps.push(k.fader('main', '/main/st/mix/fader', 'Main L/R fader', 'The main fader'));
  } else if (dest.bus) {
    const b = dest.bus;
    const sp = `${p}/mix/${two(b)}`;
    // The tap is set per pair of sends, on the odd one.
    const tap = c.get(`${p}/mix/${two(b % 2 ? b : b - 1)}/type`);
    const post = tap === undefined ? false : POST_FADER_TAPS.has(tap);
    const send = k.on('send', `${sp}/on`, q.person ? `${q.person}'s mic sent to their mix` : `Send to mix ${b}`, 'The send');
    steps.push(send);
    const lvl = k.fader('send', `${sp}/level`, q.person ? `${q.person}'s mic level in their mix` : `Send level in mix ${b}`, 'The send level');
    if (tap !== undefined && lvl.status === 'ok') lvl.detail += ` It is taken ${TAPS[tap] || `tap ${tap}`}.`;
    steps.push(lvl);
    steps.push(k.on('channel', `${p}/mix/on`, `Channel ${ch} on the ${label}`, `Channel ${ch}`));
    if (post) steps.push(k.fader('channel', `${p}/mix/fader`, `Channel ${ch}'s fader (the send is after it)`, `Channel ${ch}'s fader`));
    // A DCA's mute silences every send; its fader only those after the fader.
    steps.push(...k.groups(p, { dcaFaders: post }));
    steps.push(k.on('bus', `/bus/${two(b)}/mix/on`, `Mix ${b} master mute`, `Mix ${b}`));
    steps.push(k.fader('bus', `/bus/${two(b)}/mix/fader`, `Mix ${b} master`, `Mix ${b}'s master`));
    steps.push(...k.groups(`/bus/${two(b)}`));
    steps.push(k.meter('bus', c.busLevelDb(b), `Sound leaving mix ${b}`, `Mix ${b}`));
    const out = outputStep(c, b, q.output);
    if (out) steps.push(out);
  } else if (dest.p16) {
    // A P16 channel taken straight from this channel (a direct out).
    const n = dest.p16;
    const pos = c.get(`/outputs/p16/${two(n)}/pos`);
    const known = pos !== undefined;
    const tap = known ? `It is taken ${OUT_POS[pos] || `at tap ${pos}`}` : 'Its tap point isn\'t read yet';
    if (!known || posFollowsMute(pos)) {
      steps.push(k.on('channel', `${p}/mix/on`, `Channel ${ch} on the ${label}`, `Channel ${ch}`));
      steps.push(...k.groups(p, { dcaFaders: known && posFollowsFader(pos) }));
    }
    if (known && posFollowsFader(pos)) steps.push(k.fader('channel', `${p}/mix/fader`, `Channel ${ch}'s fader (P16 ${n} is after it)`, `Channel ${ch}'s fader`));
    steps.push(step('output', `P16 channel ${n}`, 'ok', `P16 channel ${n} carries channel ${ch}. ${tap}${known && !posFollowsMute(pos) ? ", so the channel's mute and fader don't affect it" : ''}.`));
  } else if (dest.mtx) {
    const m = dest.mtx;
    steps.push(k.on('channel', `${p}/mix/on`, 'Channel mute', `Channel ${ch}`));
    steps.push(k.fader('channel', `${p}/mix/fader`, 'Channel fader', `Channel ${ch}'s fader`));
    steps.push(...k.groups(p));
    steps.push(k.on('matrix', `/mtx/${two(m)}/mix/on`, `Matrix ${m} mute`, `Matrix ${m}`));
    steps.push(k.fader('matrix', `/mtx/${two(m)}/mix/fader`, `Matrix ${m} fader`, `Matrix ${m}`));
    steps.push(k.meter('matrix', c.matrixLevelDb(m), `Sound leaving matrix ${m}`, `Matrix ${m}`));
  }
  return done(false);
}

/** Steps that need attention, in the shape the AI tools return. */
export function findingsOf(steps) {
  return steps.filter(s => s.status !== 'ok').map(s => ({
    stage: s.stage,
    issue: `${s.title}: ${s.detail}`,
    severity: s.status === 'problem' ? 'problem' : s.status === 'check' ? 'check-by-hand' : 'unknown',
    suggestedFix: s.fix || null,
    ...(s.change ? { change: s.change } : {})
  }));
}

/** What a P16 channel (1–16) carries: a channel's direct out, a bus, or nothing. */
export function p16Source(c, n) {
  const v = c.get(`/outputs/p16/${two(n)}/src`);
  if (v === undefined) return null;
  if (v === 0) return { kind: 'off', label: 'nothing (off)' };
  if (v >= 26 && v <= 57) {
    const ch = v - 25;
    // The console's own name, unless it is just the default "Ch 13".
    const own = c.get(`/ch/${two(ch)}/config/name`);
    const name = own && !/^ch\s*\d+$/i.test(own.trim()) ? own : CHANNELS[ch]?.name;
    return { kind: 'ch', ch, label: `channel ${ch}${name ? ` (${name})` : ''}` };
  }
  if (v >= 4 && v <= 19) {
    const bus = v - 3;
    const name = c.get(`/bus/${two(bus)}/config/name`);
    return { kind: 'bus', bus, label: `mix ${bus}${name ? ` (${name})` : ''}` };
  }
  return { kind: 'other', label: outSrcName(v) };
}

/**
 * Where a monitor X32 mix comes out at FOH: the FOH XLR outputs that play an AES50 slot carrying
 * one of the monitor X32's outputs, which in turn plays the bus.
 * @returns {{read: boolean, outs: Array<{fohOut: number, slot: number, monOut: number}>}}
 */
export function busAtOtherConsole(consoles, cid, bus) {
  const other = cid === 'mon' ? 'foh' : 'mon';
  const c = consoles[cid];
  const oc = consoles[other];
  const outs = [];
  let read = false;
  if (!isOnline(oc) || !isOnline(c)) return { read, outs };
  for (let n = 1; n <= 16; n++) {
    const po = physicalOut(oc, n);
    if (!po) continue;
    read = true;
    if (po.kind !== AES50_LINK[other]) continue;
    const sl = aes50Slot(c, AES50_LINK[cid], po.n);
    if (sl && sl.kind === 'OUT' && c.get(`/outputs/main/${two(sl.n)}/src`) === 3 + bus) outs.push({ fohOut: n, slot: po.n, monOut: sl.n });
  }
  return { read, outs };
}
