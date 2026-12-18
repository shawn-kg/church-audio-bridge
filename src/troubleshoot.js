// Guided troubleshooting, phase 2: no AI. Each problem walks the signal chain in order,
// using the live copy of both consoles and the input meters, and says what it found.
//
// When a problem is a setting on a console (a mute, a fader, a send, 48V), the step carries
// the change that would fix it. The bridge never applies it from here: Troubleshoot hands the
// changes to the same plan, rules, PIN and read-back as Start up and Levels.
//
// A step's status:
//   ok       checked on the console and fine
//   problem  checked on the console and wrong: this is very likely the cause
//   check    can only be checked by hand (a cable, a battery, a pack)
//   unknown  couldn't be checked (console not answering, meters not available yet)
import { faderToDb, dbToFader, gainToDb, formatDb } from './x32/law.js';
import { dcaList, muteGroupList } from './x32/params.js';
import { SIGNAL_THRESHOLD_DB } from './x32/meters.js';
import { CHANNELS, IN_EARS, WEDGES, MATRICES } from './knowledge/setup.js';

const two = n => String(n).padStart(2, '0');
const three = n => String(n).padStart(3, '0');
const SILENT_DB = -60; // a fader or send at or below this counts as off

export const PROBLEMS = [
  { id: 'scan', title: 'Check for hidden mutes (DCAs, mute groups, masters)' },
  { id: 'channel', title: 'A channel has no sound in the room', asks: 'channel' },
  { id: 'inear', title: "Someone can't hear themselves in their in-ear", asks: 'person' },
  { id: 'room', title: 'Nothing is coming out of the speakers' },
  { id: 'stream', title: 'The livestream has no sound' },
  { id: 'wedge', title: 'A floor wedge is silent', asks: 'wedge' }
];

const step = (title, status, detail, fix, change) => ({ title, status, detail, ...(fix ? { fix } : {}), ...(change ? { change } : {}) });
const isOnline = c => c && c.status === 'online';
// "Channel 13" -> "channel 13", but "DCA 3 (Keys)" and "Main L/R" keep their capitals where they matter.
const lowerFirst = t => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);

// Which console a flow is looking at, and how to find the level a fader had before it was pulled down.
let ctx = { cid: 'foh', lastLevel: () => undefined };

/** The level to bring a silent fader or send back to: the last one in the history, or a safe default. */
function restoreLevel(path) {
  const isSend = /\/mix\/\d\d\/level$/.test(path);
  const top = /^\/(main|mtx)\//.test(path) ? 0 : 5;
  const last = ctx.lastLevel(ctx.cid, path);
  if (typeof last === 'number' && faderToDb(last) > SILENT_DB) {
    const db = Math.min(top, faderToDb(last));
    return { value: dbToFader(db), note: `back to ${formatDb(db)}, where it was before` };
  }
  const db = isSend ? -10 : 0;
  return { value: dbToFader(db), note: `to ${formatDb(db)} (no earlier level in the history; adjust it on Levels after)` };
}

function levelStep(c, ch, where) {
  const db = c.channelLevelDb(ch);
  if (db === null) return step(`Signal arriving at the ${where}`, 'unknown', 'Meters are starting; check again in a second.');
  if (db > SIGNAL_THRESHOLD_DB) return step(`Signal arriving at the ${where}`, 'ok', `Channel ${ch} is reading ${formatDb(db).replace(' dB', ' dBFS')}.`);
  return step(`Signal arriving at the ${where}`, 'problem', `Channel ${ch} shows no signal (below ${SIGNAL_THRESHOLD_DB} dBFS).`, 'The problem is before the console: work through the checks by hand below.');
}

function onStep(c, path, title, what) {
  const v = c.get(path);
  if (v === undefined) return step(title, 'unknown', 'Not read from the console yet.');
  if (v) return step(title, 'ok', `${what} is on.`);
  const isSend = /\/mix\/\d\d\/on$/.test(path);
  return step(title, 'problem', `${what} is ${isSend ? 'off' : 'muted'}.`, `${isSend ? 'Turn on' : 'Unmute'} ${lowerFirst(what)}.`,
    { console: ctx.cid, path, value: 1, what: `${title}: ${isSend ? 'turn on' : 'unmute'}` });
}

function faderStep(c, path, title, what) {
  const v = c.get(path);
  if (v === undefined) return step(title, 'unknown', 'Not read from the console yet.');
  const db = faderToDb(v);
  if (db <= SILENT_DB) {
    const r = restoreLevel(path);
    return step(title, 'problem', `${what} is at ${formatDb(db)}.`, `Bring ${lowerFirst(what)} up ${r.note}.`,
      { console: ctx.cid, path, value: r.value, what: `${title}: ${formatDb(db)} → ${formatDb(faderToDb(r.value))}` });
  }
  return step(title, 'ok', `${what} is at ${formatDb(db)}.`);
}

// A mix meter is a clue, not proof: silence may just mean nothing is playing right now.
function meterStep(db, title, what) {
  if (db === null) return step(title, 'unknown', 'Meters are starting; check again in a second.');
  if (db > SIGNAL_THRESHOLD_DB) return step(title, 'ok', `${what} is reading ${formatDb(db).replace(' dB', ' dBFS')}.`);
  return step(title, 'check', `${what} shows no sound right now.`, 'If something is playing, look at the steps above; otherwise play something and check again.');
}

const listText = (xs, max = 4) => (xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} and ${xs.length - max} more`);

/** Name a strip for people: "Ch 13 (Red Vox)", "Aux in 5", "Bus 6 (Vocal Subgrp)". */
function stripName(c, kind, n) {
  const word = { ch: 'Ch', auxin: 'Aux in', bus: 'Bus' }[kind];
  const name = c.get(`/${kind}/${two(n)}/config/name`);
  const plain = `${word} ${n}`;
  return name && name.replace(/\s+/g, '').toLowerCase() !== plain.replace(/\s+/g, '').toLowerCase() ? `${plain} (${name})` : plain;
}

/** Every channel, aux in and bus assigned to DCA n (group 'dca') or mute group n (group 'mute'). */
function membersOf(c, group, n) {
  const out = [];
  for (const [kind, count] of [['ch', 32], ['auxin', 8], ['bus', 16]]) {
    for (let i = 1; i <= count; i++) if ((c.get(`/${kind}/${two(i)}/grp/${group}`) || 0) & (1 << (n - 1))) out.push(stripName(c, kind, i));
  }
  return out;
}

const dcaLabel = (c, d) => {
  const name = c.get(`/dca/${d}/config/name`);
  return `DCA ${d}${name ? ` (${name})` : ''}`;
};

function muteGroupStep(c, g, title = `Mute group ${g}`) {
  const on = c.get(`/config/mute/${g}`);
  if (on === undefined) return step(title, 'unknown', 'Not read from the console yet.');
  const members = membersOf(c, 'mute', g);
  if (!on) return step(title, 'ok', `Mute group ${g} is off.`);
  if (!members.length) return step(title, 'ok', `Mute group ${g} is on, but nothing is assigned to it.`);
  return step(title, 'problem', `Mute group ${g} is on, muting ${listText(members)}. Its own mute buttons won't show it.`,
    `Turn mute group ${g} off${members.length > 1 ? ` (that unmutes all ${members.length})` : ''}.`,
    { console: ctx.cid, path: `/config/mute/${g}`, value: 0, what: `Mute group ${g}: turn off (unmutes ${members.length === 1 ? members[0] : `${members.length} strips`})` });
}

/**
 * The DCAs and mute groups a strip belongs to: ways it can be muted or turned down
 * while its own mute button and fader look fine.
 */
function groupSteps(c, prefix, { dcaFaders = true } = {}) {
  const steps = [];
  for (const d of dcaList(c.get(`${prefix}/grp/dca`) || 0)) {
    const label = dcaLabel(c, d);
    steps.push(onStep(c, `/dca/${d}/on`, `${label} mute`, label));
    if (dcaFaders) steps.push(faderStep(c, `/dca/${d}/fader`, `${label} fader`, label));
  }
  for (const g of muteGroupList(c.get(`${prefix}/grp/mute`) || 0)) steps.push(muteGroupStep(c, g));
  return steps;
}

function handChecks(ch) {
  const info = CHANNELS[ch];
  return (info?.path || ['Check the source, its cable and the snake input']).map(t => step(t, 'check', 'Check by hand, in this order.'));
}

/** Channel → room, on the FOH X32. */
function channelFlow(ch, { foh }) {
  const p = `/ch/${two(ch)}`;
  const name = CHANNELS[ch]?.name || `Channel ${ch}`;
  const steps = [];
  if (!isOnline(foh)) return [step('FOH X32 connected', 'unknown', 'The FOH X32 is not answering, so nothing can be checked on it.', 'Check the Mac mini is on the FOH network and the console is on.')];
  steps.push(step('FOH X32 connected', 'ok', `Checking channel ${ch}: ${name}.`));

  const signal = levelStep(foh, ch, 'FOH X32');
  steps.push(signal);
  if (signal.status === 'problem') {
    const need = CHANNELS[ch]?.phantom;
    const phantom = foh.get(`/headamp/${three(ch - 1)}/phantom`);
    if (need && phantom === 0) {
      steps.push(step('48V phantom power', 'problem', `${name} needs 48V and it is off.`, `Turn on 48V for channel ${ch} on the FOH X32.`,
        { console: 'foh', path: `/headamp/${three(ch - 1)}/phantom`, value: 1, what: `48V for channel ${ch} (${name}): turn on` }));
    }
    else if (need && phantom === 1) steps.push(step('48V phantom power', 'ok', '48V is on.'));
    const gain = foh.get(`/headamp/${three(ch - 1)}/gain`);
    if (gain !== undefined) steps.push(step('Preamp gain', 'ok', `Gain is ${formatDb(gainToDb(gain))}; a silent meter isn't a gain problem.`));
    steps.push(...handChecks(ch));
    return steps;
  }

  steps.push(onStep(foh, `${p}/mix/on`, 'Channel mute', `Channel ${ch}`));
  steps.push(faderStep(foh, `${p}/mix/fader`, 'Channel fader', `Channel ${ch}'s fader`));

  steps.push(...groupSteps(foh, p));

  // The channel reaches the main mix directly, or through subgroups (buses that feed main).
  const direct = foh.get(`${p}/mix/st`);
  const subgroups = [];
  for (let b = 1; b <= 16; b++) {
    if (foh.get(`/bus/${two(b)}/mix/st`) && foh.get(`${p}/mix/${two(b)}/on`) && faderToDb(foh.get(`${p}/mix/${two(b)}/level`) ?? 0) > SILENT_DB) subgroups.push(b);
  }
  if (direct) steps.push(step('Route to the main mix', 'ok', 'The channel goes straight to main L/R.'));
  for (const b of subgroups) {
    const bname = foh.get(`/bus/${two(b)}/config/name`);
    const label = `Bus ${b}${bname ? ` (${bname})` : ''}`;
    steps.push(onStep(foh, `/bus/${two(b)}/mix/on`, `${label} mute`, label));
    steps.push(faderStep(foh, `/bus/${two(b)}/mix/fader`, `${label} fader`, label));
    steps.push(...groupSteps(foh, `/bus/${two(b)}`));
  }
  if (!direct && !subgroups.length) {
    steps.push(step('Route to the main mix', 'problem', 'The channel is not assigned to main L/R or to any bus that feeds it.', 'Assign it to its subgroup, or to main L/R, on the FOH X32. The bridge leaves routing to the desk.'));
  }

  steps.push(...roomFlow({ foh }, false));
  return steps;
}

/** Main mix → PA. `standalone` adds the connection step. */
function roomFlow({ foh }, standalone = true) {
  const steps = [];
  if (standalone) {
    if (!isOnline(foh)) return [step('FOH X32 connected', 'unknown', 'The FOH X32 is not answering.')];
    steps.push(step('FOH X32 connected', 'ok', 'Checking the main mix and the PA matrices.'));
  }
  steps.push(onStep(foh, '/main/st/mix/on', 'Main L/R mute', 'Main L/R'));
  steps.push(faderStep(foh, '/main/st/mix/fader', 'Main L/R fader', 'The main fader'));
  for (const m of [...MATRICES.pa, ...MATRICES.subs]) {
    const name = foh.get(`/mtx/${two(m)}/config/name`);
    const label = `Matrix ${m}${name ? ` (${name})` : ''}`;
    steps.push(onStep(foh, `/mtx/${two(m)}/mix/on`, `${label} mute`, `Matrix ${m}`));
    steps.push(faderStep(foh, `/mtx/${two(m)}/mix/fader`, `${label} fader`, `Matrix ${m}`));
  }
  if (standalone) {
    steps.push(meterStep(foh.mainLevelDb(), 'Sound on the main mix', 'Main L/R'));
    steps.push(step('Amps on: Mains (3), Subs (4), Floors (5)', 'check', 'Check by hand at the amp rack below the FOH X32.'));
    steps.push(step('Power conditioner (1) on', 'check', 'Check by hand.'));
  }
  return steps;
}

function streamFlow({ foh }) {
  if (!isOnline(foh)) return [step('FOH X32 connected', 'unknown', 'The FOH X32 is not answering.')];
  const steps = [step('FOH X32 connected', 'ok', 'Checking the livestream matrices (3 and 4).')];
  for (const m of MATRICES.stream) {
    steps.push(onStep(foh, `/mtx/${two(m)}/mix/on`, `Matrix ${m} mute`, `Matrix ${m}`));
    steps.push(faderStep(foh, `/mtx/${two(m)}/mix/fader`, `Matrix ${m} fader`, `Matrix ${m}`));
    steps.push(meterStep(foh.matrixLevelDb(m), `Sound leaving matrix ${m}`, `Matrix ${m}`));
  }
  steps.push(step('Subgroups are up', 'check', 'The stream is built from the subgroups, not the main mix: check the Band, Drums and Vocals subgroups are up.'));
  steps.push(step("Stream encoder's audio input", 'check', 'Check by hand that the encoder is receiving FOH outputs 7 and 8.'));
  return steps;
}

/** A singer's in-ear: their mic on the monitor X32 → their mix → their transmitter. */
function inEarFlow(person, { foh, mon }) {
  const who = IN_EARS[person];
  if (!who) return [step('Pick a person', 'unknown', 'Unknown in-ear mix.')];
  if (!isOnline(mon)) return [step('Monitor X32 connected', 'unknown', 'The monitor X32 is not answering.', 'Check the Mac mini is on VoxNet2.4GHz and the monitor X32 is on.')];
  const steps = [step('Monitor X32 connected', 'ok', `Checking ${who.label}'s in-ear: their mic (channel ${who.channel}) in mix ${who.bus}.`)];

  const atMon = mon.channelLevelDb(who.channel);
  const atFoh = isOnline(foh) ? foh.channelLevelDb(who.channel) : null;
  if (atMon === null) steps.push(step(`${who.label}'s mic arriving at the monitor X32`, 'unknown', 'Meters are starting; check again in a second.'));
  else if (atMon > SIGNAL_THRESHOLD_DB) steps.push(step(`${who.label}'s mic arriving at the monitor X32`, 'ok', `Channel ${who.channel} is reading ${formatDb(atMon).replace(' dB', ' dBFS')}.`));
  else if (atFoh !== null && atFoh > SIGNAL_THRESHOLD_DB) {
    steps.push(step(`${who.label}'s mic arriving at the monitor X32`, 'problem', 'The FOH X32 hears the mic but the monitor X32 does not.', "Check the AES50 cable between the consoles and the monitor X32's User In patch for this channel."));
    return steps;
  } else {
    steps.push(step(`${who.label}'s mic arriving at the monitor X32`, 'problem', 'Neither console hears the mic.', 'The problem is the mic itself: work through the checks below.'));
    steps.push(...handChecks(who.channel));
    return steps;
  }

  const sp = `/ch/${two(who.channel)}/mix/${two(who.bus)}`;
  steps.push(onStep(mon, `${sp}/on`, `${who.label}'s mic sent to their mix`, 'The send'));
  steps.push(faderStep(mon, `${sp}/level`, `${who.label}'s mic level in their mix`, 'The send level'));
  steps.push(onStep(mon, `/ch/${two(who.channel)}/mix/on`, `Channel ${who.channel} on the monitor X32`, `Channel ${who.channel}`));
  // In-ear sends are before the fader, so a DCA's fader doesn't matter here, but its mute does.
  steps.push(...groupSteps(mon, `/ch/${two(who.channel)}`, { dcaFaders: false }));
  steps.push(onStep(mon, `/bus/${two(who.bus)}/mix/on`, `Mix ${who.bus} master mute`, `Mix ${who.bus}`));
  steps.push(faderStep(mon, `/bus/${two(who.bus)}/mix/fader`, `Mix ${who.bus} master`, `Mix ${who.bus}'s master`));
  steps.push(...groupSteps(mon, `/bus/${two(who.bus)}`));
  steps.push(meterStep(mon.busLevelDb(who.bus), `Sound leaving mix ${who.bus}`, `Mix ${who.bus}`));
  steps.push(step(`Transmitter on (monitor X32 output ${who.output})`, 'check', 'Check by hand in the side space, with the other Xvives.'));
  steps.push(step('Pack switched on and charged', 'check', 'Check by hand.'));
  steps.push(step('Pack and transmitter on the same channel', 'check', 'Check by hand; pick a new channel on both if it keeps cutting out.'));
  steps.push(step('Pack volume up', 'check', 'Check by hand.'));
  return steps;
}

function wedgeFlow(side, { mon }) {
  const w = WEDGES[side];
  if (!w) return [step('Pick a wedge', 'unknown', 'Unknown wedge.')];
  if (!isOnline(mon)) return [step('Monitor X32 connected', 'unknown', 'The monitor X32 is not answering.')];
  return [
    step('Monitor X32 connected', 'ok', `Checking ${w.label} (monitor mix ${w.bus}).`),
    onStep(mon, `/bus/${two(w.bus)}/mix/on`, `Mix ${w.bus} master mute`, `Mix ${w.bus}`),
    faderStep(mon, `/bus/${two(w.bus)}/mix/fader`, `Mix ${w.bus} master`, `Mix ${w.bus}'s master`),
    ...groupSteps(mon, `/bus/${two(w.bus)}`),
    step('Mix returns to FOH and out to the amps', 'check', 'The wedge mixes go back to FOH over AES50 and out of FOH outputs 2 and 3: check the Floors amp (5) is on.')
  ];
}

/**
 * Look over both consoles for things that silence a lot at once and are easy to miss:
 * DCAs (that have something assigned), mute groups, and the masters sound leaves through.
 */
function scanFlow(consoles) {
  const steps = [];
  for (const [cid, label] of [['foh', 'FOH X32'], ['mon', 'Monitor X32']]) {
    const c = consoles[cid];
    ctx.cid = cid;
    if (!isOnline(c)) { steps.push(step(`${label} connected`, 'unknown', `The ${label} is not answering, so it can't be checked.`)); continue; }
    steps.push(step(`${label} connected`, 'ok', 'Checking its DCAs, mute groups and masters.'));

    const unused = [];
    for (let d = 1; d <= 8; d++) {
      const members = membersOf(c, 'dca', d);
      if (!members.length) { unused.push(d); continue; }
      const l = dcaLabel(c, d);
      for (const st of [onStep(c, `/dca/${d}/on`, `${label} · ${l} mute`, l), faderStep(c, `/dca/${d}/fader`, `${label} · ${l} fader`, l)]) {
        st.detail += ` It controls ${listText(members)}.`;
        steps.push(st);
      }
    }
    if (unused.length) steps.push(step(`${label} · unused DCAs`, 'ok', `${unused.length === 8 ? 'No DCA has' : `DCA ${unused.join(', ')} ${unused.length === 1 ? 'has' : 'have'}`} nothing assigned, so ${unused.length === 1 ? "it isn't" : "they aren't"} checked.`));

    const groups = [1, 2, 3, 4, 5, 6].map(g => muteGroupStep(c, g, `${label} · mute group ${g}`));
    const active = groups.filter(st => st.status !== 'ok');
    steps.push(...active);
    if (!active.length) steps.push(step(`${label} · mute groups`, 'ok', 'No mute group is muting anything.'));

    const masters = [];
    if (cid === 'foh') {
      masters.push(['/main/st/mix', 'Main L/R']);
      for (let b = 1; b <= 16; b++) if (c.get(`/bus/${two(b)}/mix/st`)) masters.push([`/bus/${two(b)}/mix`, stripName(c, 'bus', b)]);
      for (const m of [...MATRICES.pa, ...MATRICES.subs, ...MATRICES.stream]) {
        const name = c.get(`/mtx/${two(m)}/config/name`);
        masters.push([`/mtx/${two(m)}/mix`, `Matrix ${m}${name ? ` (${name})` : ''}`]);
      }
    } else {
      const buses = [...new Set([...Object.values(IN_EARS), ...Object.values(WEDGES)].map(x => x.bus))].sort((a, b) => a - b);
      for (const b of buses) masters.push([`/bus/${two(b)}/mix`, `Mix ${b}`]);
    }
    for (const [p, l] of masters) {
      steps.push(onStep(c, `${p}/on`, `${label} · ${l} mute`, l));
      steps.push(faderStep(c, `${p}/fader`, `${label} · ${l} fader`, l));
    }
  }
  // The fixes list already says which console; don't say it twice.
  for (const s of steps) if (s.change) s.change.what = s.change.what.replace(/^(FOH|Monitor) X32 · /, '');
  return steps;
}

/**
 * Run one troubleshooting flow.
 * @param {{problem: string, channel?: number, person?: string, wedge?: string}} q
 * @param {{foh: object, mon: object}} consoles  objects with status, get(path) and channelLevelDb(ch)
 * @param {{lastLevel?: (console: string, path: string) => number|undefined}} [opts]  a level from the history
 * @returns {{title: string, steps: Array, verdict: string, fixes: Array, byHand: string[]}}
 */
export function diagnose(q, consoles, { lastLevel = () => undefined } = {}) {
  ctx = { cid: q.problem === 'inear' || q.problem === 'wedge' ? 'mon' : 'foh', lastLevel };
  let steps;
  if (q.problem === 'scan') steps = scanFlow(consoles);
  else if (q.problem === 'channel') steps = channelFlow(Number(q.channel), consoles);
  else if (q.problem === 'inear') steps = inEarFlow(q.person, consoles);
  else if (q.problem === 'room') steps = roomFlow(consoles, true);
  else if (q.problem === 'stream') steps = streamFlow(consoles);
  else if (q.problem === 'wedge') steps = wedgeFlow(q.wedge, consoles);
  else throw new Error('Unknown problem');
  const first = steps.find(s => s.status === 'problem');
  const found = steps.filter(s => s.status === 'problem').length;
  const verdict = q.problem === 'scan'
    ? found
      ? `Found ${found} thing${found === 1 ? '' : 's'} muted or turned all the way down. Some may be on purpose: untick those before fixing.`
      : steps.some(s => s.status === 'unknown') ? 'Some checks could not be made yet; check again in a moment.' : 'Nothing hidden: every DCA in use, mute group and master is on and up.'
    : first
    ? `Found it: ${first.detail}${first.fix ? ` ${first.fix}` : ''}`
    : steps.some(s => s.status === 'unknown')
      ? 'Some checks could not be made yet; check again in a moment.'
      : steps.some(s => s.status === 'check')
        ? 'Everything on the consoles looks right. Work through the checks by hand.'
        : 'Everything checked looks right.';
  const problems = steps.filter(s => s.status === 'problem');
  return {
    title: PROBLEMS.find(p => p.id === q.problem).title,
    steps,
    verdict,
    // What to do about it: changes the bridge can make, and the rest to do at the desk.
    fixes: problems.filter(s => s.change).map(s => s.change),
    byHand: problems.filter(s => !s.change && s.fix).map(s => s.fix)
  };
}
