// Guided troubleshooting: no AI. Each problem walks the signal chain in order, using the
// live copy of both consoles and the input meters, and says what it found. A channel's own path
// (patch, preamp, gate, mutes, DCAs, sends, masters, output patch) comes from diagnose/path.js;
// this file adds what is particular to the church: the PA and stream matrices, the in-ear packs,
// the amps.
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
import { walk, checker, step, isOnline, listText, two, p16Source, busAtOtherConsole } from './diagnose/path.js';
import { IN_EARS, WEDGES, MATRICES, P16S, P16_CONSOLE, AES50_LINK } from './knowledge/setup.js';

export const PROBLEMS = [
  { id: 'scan', title: 'Check for hidden mutes (DCAs, mute groups, masters)' },
  { id: 'channel', title: 'A channel has no sound in the room', asks: 'channel' },
  { id: 'inear', title: "Someone can't hear themselves in their in-ear", asks: 'person' },
  { id: 'room', title: 'Nothing is coming out of the speakers' },
  { id: 'stream', title: 'The livestream has no sound' },
  { id: 'wedge', title: 'A floor wedge is silent', asks: 'wedge' },
  { id: 'p16', title: 'A P16 is silent, or missing something', asks: 'p16' },
  { id: 'trace', title: 'Follow one channel to where it should be heard', asks: 'trace' }
];

/** The choices for "Follow one channel": each console's destinations, with names where known. */
export function traceChoices(consoles) {
  const busName = (cid, n) => {
    const ear = cid === 'mon' && Object.values(IN_EARS).find(p => p.bus === n);
    if (ear) return `${ear.label}'s in-ear`;
    const w = cid === 'mon' && Object.values(WEDGES).find(x => x.bus === n);
    if (w) return w.label;
    const name = isOnline(consoles[cid]) ? consoles[cid].get(`/bus/${two(n)}/config/name`) : '';
    return name || '';
  };
  const dests = {};
  for (const cid of ['foh', 'mon']) {
    const list = [{ id: 'main', label: 'Main L/R' }];
    for (let n = 1; n <= 16; n++) { const nm = busName(cid, n); list.push({ id: `bus:${n}`, label: `Mix bus ${n}${nm ? `: ${nm}` : ''}` }); }
    if (cid === 'foh') for (let n = 1; n <= 6; n++) list.push({ id: `mtx:${n}`, label: `Matrix ${n}` });
    if (cid === P16_CONSOLE) for (let n = 1; n <= 16; n++) list.push({ id: `p16:${n}`, label: `P16 channel ${n}` });
    dests[cid] = list;
  }
  return { consoles: [{ id: 'foh', label: 'FOH X32' }, { id: 'mon', label: 'Monitor X32' }], dests };
}

/** "Follow one channel": the signal-path walk itself, from any channel to any destination. */
function traceFlow(q, consoles, lastLevel) {
  if (!['foh', 'mon'].includes(q.console)) throw new Error('Pick a console');
  const ch = Number(q.channel);
  if (!Number.isInteger(ch) || ch < 1 || ch > 32) throw new Error('Pick a channel from 1 to 32');
  const m = String(q.dest || 'main').match(/^(?:main|(bus|mtx|p16):(\d{1,2}))$/);
  const n = m && Number(m[2]);
  if (!m || (m[1] && (n < 1 || n > (m[1] === 'mtx' ? 6 : 16))) || (m[1] === 'mtx' && q.console !== 'foh') || (m[1] === 'p16' && q.console !== P16_CONSOLE)) throw new Error('Pick where it should be heard');
  const dest = m[1] ? { [m[1]]: n } : 'main';
  return walk(consoles, { console: q.console, channel: ch, dest, lastLevel }).steps;
}

/** The choices for the P16 question, with what each P16 channel carries right now. */
export function p16Choices(consoles) {
  const c = consoles[P16_CONSOLE];
  const out = [{ id: 'all', label: 'Every P16 is silent', group: 'A whole P16' }];
  for (const [id, p] of Object.entries(P16S)) out.push({ id: `player:${id}`, label: `${p.label} P16 is silent`, group: 'A whole P16' });
  for (let n = 1; n <= 16; n++) {
    const src = isOnline(c) ? p16Source(c, n) : null;
    out.push({ id: `slot:${n}`, label: `P16 channel ${n}${src ? `: ${src.label}` : ''}`, group: 'One thing missing on the P16s' });
  }
  return out;
}

/** Channel → room, on the FOH X32: the signal-path walk, then the PA matrices. */
function channelFlow(ch, consoles, lastLevel) {
  const r = walk(consoles, { console: 'foh', channel: ch, dest: 'main', lastLevel });
  if (r.stopped) return r.steps;
  return [...r.steps, ...matrixSteps(checker('foh', consoles.foh, lastLevel))];
}

function matrixSteps(k) {
  const steps = [];
  for (const m of [...MATRICES.pa, ...MATRICES.subs]) {
    const name = k.c.get(`/mtx/${two(m)}/config/name`);
    const label = `Matrix ${m}${name ? ` (${name})` : ''}`;
    steps.push(k.on('matrix', `/mtx/${two(m)}/mix/on`, `${label} mute`, `Matrix ${m}`));
    steps.push(k.fader('matrix', `/mtx/${two(m)}/mix/fader`, `${label} fader`, `Matrix ${m}`));
  }
  return steps;
}

/** Main mix → PA. */
function roomFlow({ foh }, lastLevel) {
  if (!isOnline(foh)) return [step('console', 'FOH X32 connected', 'unknown', 'The FOH X32 is not answering.')];
  const k = checker('foh', foh, lastLevel);
  return [
    step('console', 'FOH X32 connected', 'ok', 'Checking the main mix and the PA matrices.'),
    k.on('main', '/main/st/mix/on', 'Main L/R mute', 'Main L/R'),
    k.fader('main', '/main/st/mix/fader', 'Main L/R fader', 'The main fader'),
    ...matrixSteps(k),
    k.meter('main', foh.mainLevelDb(), 'Sound on the main mix', 'Main L/R'),
    step('amps', 'Amps on: Mains (3), Subs (4), Floors (5)', 'check', 'Check by hand at the amp rack below the FOH X32.'),
    step('amps', 'Power conditioner (1) on', 'check', 'Check by hand.')
  ];
}

function streamFlow({ foh }, lastLevel) {
  if (!isOnline(foh)) return [step('console', 'FOH X32 connected', 'unknown', 'The FOH X32 is not answering.')];
  const k = checker('foh', foh, lastLevel);
  const steps = [step('console', 'FOH X32 connected', 'ok', 'Checking the livestream matrices (3 and 4).')];
  for (const m of MATRICES.stream) {
    steps.push(k.on('matrix', `/mtx/${two(m)}/mix/on`, `Matrix ${m} mute`, `Matrix ${m}`));
    steps.push(k.fader('matrix', `/mtx/${two(m)}/mix/fader`, `Matrix ${m} fader`, `Matrix ${m}`));
    steps.push(k.meter('matrix', foh.matrixLevelDb(m), `Sound leaving matrix ${m}`, `Matrix ${m}`));
  }
  steps.push(step('route', 'Subgroups are up', 'check', 'The stream is built from the subgroups, not the main mix: check the Band, Drums and Vocals subgroups are up.'));
  steps.push(step('output', "Stream encoder's audio input", 'check', 'Check by hand that the encoder is receiving FOH outputs 7 and 8.'));
  return steps;
}

/** A singer's in-ear: their mic on the monitor X32 → their mix → their transmitter. */
function inEarFlow(person, consoles, lastLevel) {
  const who = IN_EARS[person];
  if (!who) return [step('console', 'Pick a person', 'unknown', 'Unknown in-ear mix.')];
  const r = walk(consoles, { console: 'mon', channel: who.channel, dest: { bus: who.bus }, person: who.label, output: who.output, lastLevel });
  if (r.stopped) return r.steps;
  return [
    ...r.steps,
    step('output', `Transmitter on (monitor X32 output ${who.output})`, 'check', 'Check by hand in the side space, with the other Xvives.'),
    step('output', 'Pack switched on and charged', 'check', 'Check by hand.'),
    step('output', 'Pack and transmitter on the same channel', 'check', 'Check by hand; pick a new channel on both if it keeps cutting out.'),
    step('output', 'Pack volume up', 'check', 'Check by hand.')
  ];
}

function wedgeFlow(side, consoles, lastLevel) {
  const { mon } = consoles;
  const w = WEDGES[side];
  if (!w) return [step('console', 'Pick a wedge', 'unknown', 'Unknown wedge.')];
  if (!isOnline(mon)) return [step('console', 'Monitor X32 connected', 'unknown', 'The monitor X32 is not answering.')];
  const k = checker('mon', mon, lastLevel);
  return [
    step('console', 'Monitor X32 connected', 'ok', `Checking ${w.label} (monitor mix ${w.bus}).`),
    k.on('bus', `/bus/${two(w.bus)}/mix/on`, `Mix ${w.bus} master mute`, `Mix ${w.bus}`),
    k.fader('bus', `/bus/${two(w.bus)}/mix/fader`, `Mix ${w.bus} master`, `Mix ${w.bus}'s master`),
    ...k.groups(`/bus/${two(w.bus)}`),
    k.meter('bus', mon.busLevelDb(w.bus), `Sound leaving mix ${w.bus}`, `Mix ${w.bus}`),
    ...wedgeReturn(w, consoles),
    step('amps', 'Floors amp (5) on', 'check', 'Check by hand at the amp rack below the FOH X32.')
  ];
}

/** The wedge mixes go back to FOH over AES50 and play from FOH's XLR outputs. */
function wedgeReturn(w, consoles) {
  const title = `Mix ${w.bus} back at FOH`;
  if (!isOnline(consoles.foh)) return [step('link', title, 'unknown', "The FOH X32 isn't answering, so the return over AES50 can't be checked.")];
  const r = busAtOtherConsole(consoles, 'mon', w.bus);
  if (!r.read) return [step('link', title, 'check', 'The wedge mixes go back to FOH over AES50 and out of FOH outputs 2 and 3: check by hand.')];
  if (!r.outs.length) {
    return [step('link', title, 'problem', `No FOH output plays mix ${w.bus} from the monitor X32.`,
      `At FOH check Routing → Out 1-16 (outputs 1-4 play A9-12 at church), and at the monitor X32 Routing → AES50 ${AES50_LINK.mon} (slots 9-16 carry OUT9-16) and that its output plays mix ${w.bus}. The bridge leaves routing to the desk.`)];
  }
  const o = r.outs[0];
  return [step('link', title, 'ok', `Mix ${w.bus} leaves the monitor X32 as its output ${o.monOut}, crosses on AES50 ${AES50_LINK.mon} ${o.slot} and plays from FOH output ${r.outs.map(x => x.fohOut).join(' and ')}.`)];
}

/** P16s: the monitor X32's P16 port → P16-D → each P16. `which`: 'all', 'player:keys' or 'slot:3'. */
function p16Flow(which, consoles, lastLevel) {
  const cid = P16_CONSOLE;
  const c = consoles[cid];
  if (!isOnline(c)) return [step('console', 'Monitor X32 connected', 'unknown', "The monitor X32 isn't answering, so what it sends to the P16s can't be checked.", 'Check the Mac mini is on VoxNet2.4GHz and the monitor X32 is on.')];
  const [kind, id] = String(which || 'all').split(':');

  if (kind === 'slot') {
    const n = Number(id);
    if (!(n >= 1 && n <= 16)) return [step('console', 'Pick a P16 channel', 'unknown', 'P16 channels are 1 to 16.')];
    const src = p16Source(c, n);
    const hand = [
      step('p16', `On the P16: channel ${n} up and not muted`, 'check', `Check by hand on the player's P16: channel ${n}'s level, and its mute button isn't lit.`),
      step('p16', 'On the P16: master volume up', 'check', 'Check by hand.')
    ];
    if (!src) return [step('console', 'Monitor X32 connected', 'ok', `Checking P16 channel ${n}.`), step('output', `P16 channel ${n}`, 'unknown', 'Not read from the console yet.'), ...hand];
    if (src.kind === 'off') {
      return [step('console', 'Monitor X32 connected', 'ok', `Checking P16 channel ${n}.`),
        step('output', `P16 channel ${n}`, 'problem', `P16 channel ${n} carries nothing: its source is off on the monitor X32.`, `At the monitor X32, set Routing → P16 Out channel ${n} to the channel it should carry. The bridge leaves routing to the desk.`)];
    }
    if (src.kind === 'ch') {
      const r = walk(consoles, { console: cid, channel: src.ch, dest: { p16: n }, lastLevel });
      return r.stopped ? r.steps : [...r.steps, ...hand];
    }
    const k = checker(cid, c, lastLevel);
    const steps = [step('console', 'Monitor X32 connected', 'ok', `Checking P16 channel ${n}: ${src.label}.`)];
    if (src.kind === 'bus') {
      const b = src.bus;
      steps.push(k.on('bus', `/bus/${two(b)}/mix/on`, `Mix ${b} master mute`, `Mix ${b}`),
        k.fader('bus', `/bus/${two(b)}/mix/fader`, `Mix ${b} master`, `Mix ${b}'s master`),
        ...k.groups(`/bus/${two(b)}`),
        k.meter('bus', c.busLevelDb(b), `Sound leaving mix ${b}`, `Mix ${b}`));
    } else steps.push(step('output', `P16 channel ${n}`, 'ok', `P16 channel ${n} carries ${src.label}.`));
    return [...steps, ...hand];
  }

  const p = kind === 'player' ? P16S[id] : null;
  if (kind === 'player' && !p) return [step('console', 'Pick a P16', 'unknown', 'Unknown P16.')];
  const steps = [step('console', 'Monitor X32 connected', 'ok', p ? `Checking the ${p.label.toLowerCase()} P16.` : 'Checking what the monitor X32 sends to the P16s.')];
  const srcs = Array.from({ length: 16 }, (_, i) => p16Source(c, i + 1));
  if (srcs.every(x => x === null)) steps.push(step('output', 'P16 channels', 'unknown', 'Not read from the console yet.'));
  else {
    const on = srcs.map((x, i) => x && x.kind !== 'off' ? `${i + 1}: ${x.label}` : null).filter(Boolean);
    if (!on.length) steps.push(step('output', 'P16 channels', 'problem', 'Every P16 channel is off on the monitor X32, so the P16s get nothing.', 'At the monitor X32, set Routing → P16 Out (or load the Sunday scene). The bridge leaves routing to the desk.'));
    else steps.push(step('output', 'P16 channels', 'ok', `The monitor X32 sends ${on.length} of 16 channels to the P16s: ${listText(on, 6)}.`));
  }
  if (!p) {
    steps.push(
      step('p16', 'P16-D on, with its Ultranet link light lit', 'check', 'Check by hand: the P16-D is next to the monitor X32 in the snake room.'),
      step('p16', "Cable from the monitor X32's P16 port to the P16-D", 'check', 'Check by hand, both ends: the P16 (Ultranet) port is on the back of the monitor X32.'),
      step('p16', 'If only some P16s are dark', 'check', "Swap a dark one's cable or P16-D port with a working one: whichever stays dark is the cable or the port.")
    );
    return steps;
  }
  if (p.chainedFrom) {
    const up = P16S[p.chainedFrom];
    steps.push(step('p16', `${up.label} P16 on and connected`, 'check', `The ${p.label.toLowerCase()} P16 gets its signal through the ${up.label.toLowerCase()} P16: check that one first.`),
      step('p16', `Cable from the ${up.label.toLowerCase()} P16's thru port`, 'check', 'Check by hand, both ends.'));
  } else {
    steps.push(step('p16', 'Its port on the P16-D', 'check', "Check by hand: the port's link light is lit. If not, swap its cable or port with a working P16's."));
  }
  steps.push(
    step('p16', 'The P16 is powered', 'check', 'Check by hand: its screen and buttons light up.'),
    step('p16', 'On the P16: master volume up, headphones plugged in', 'check', 'Check by hand.'),
    step('p16', 'On the P16: the channels they want are up and not muted', 'check', 'Check by hand: a lit mute button means that channel is muted on the P16 itself. Pick "One thing missing" above to check a channel on the console.')
  );
  return steps;
}

/**
 * Look over both consoles for things that silence a lot at once and are easy to miss:
 * DCAs (that have something assigned), mute groups, and the masters sound leaves through.
 */
function scanFlow(consoles, lastLevel) {
  const steps = [];
  for (const [cid, label] of [['foh', 'FOH X32'], ['mon', 'Monitor X32']]) {
    const c = consoles[cid];
    if (!isOnline(c)) { steps.push(step('console', `${label} connected`, 'unknown', `The ${label} is not answering, so it can't be checked.`)); continue; }
    const k = checker(cid, c, lastLevel);
    steps.push(step('console', `${label} connected`, 'ok', 'Checking its DCAs, mute groups and masters.'));

    const unused = [];
    for (let d = 1; d <= 8; d++) {
      const members = k.membersOf('dca', d);
      if (!members.length) { unused.push(d); continue; }
      const l = k.dcaLabel(d);
      for (const st of [k.on('groups', `/dca/${d}/on`, `${label} · ${l} mute`, l), k.fader('groups', `/dca/${d}/fader`, `${label} · ${l} fader`, l)]) {
        st.detail += ` It controls ${listText(members)}.`;
        steps.push(st);
      }
    }
    if (unused.length) steps.push(step('groups', `${label} · unused DCAs`, 'ok', `${unused.length === 8 ? 'No DCA has' : `DCA ${unused.join(', ')} ${unused.length === 1 ? 'has' : 'have'}`} nothing assigned, so ${unused.length === 1 ? "it isn't" : "they aren't"} checked.`));

    const groups = [1, 2, 3, 4, 5, 6].map(g => k.muteGroup(g, `${label} · mute group ${g}`));
    const active = groups.filter(st => st.status !== 'ok');
    steps.push(...active);
    if (!active.length) steps.push(step('groups', `${label} · mute groups`, 'ok', 'No mute group is muting anything.'));

    const masters = [];
    if (cid === 'foh') {
      masters.push(['/main/st/mix', 'Main L/R', 'main']);
      for (let b = 1; b <= 16; b++) if (c.get(`/bus/${two(b)}/mix/st`)) masters.push([`/bus/${two(b)}/mix`, k.stripName('bus', b), 'bus']);
      for (const m of [...MATRICES.pa, ...MATRICES.subs, ...MATRICES.stream]) {
        const name = c.get(`/mtx/${two(m)}/config/name`);
        masters.push([`/mtx/${two(m)}/mix`, `Matrix ${m}${name ? ` (${name})` : ''}`, 'matrix']);
      }
    } else {
      const buses = [...new Set([...Object.values(IN_EARS), ...Object.values(WEDGES)].map(x => x.bus))].sort((a, b) => a - b);
      for (const b of buses) masters.push([`/bus/${two(b)}/mix`, `Mix ${b}`, 'bus']);
    }
    for (const [p, l, stage] of masters) {
      steps.push(k.on(stage, `${p}/on`, `${label} · ${l} mute`, l));
      steps.push(k.fader(stage, `${p}/fader`, `${label} · ${l} fader`, l));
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
  let steps;
  if (q.problem === 'scan') steps = scanFlow(consoles, lastLevel);
  else if (q.problem === 'channel') steps = channelFlow(Number(q.channel), consoles, lastLevel);
  else if (q.problem === 'inear') steps = inEarFlow(q.person, consoles, lastLevel);
  else if (q.problem === 'room') steps = roomFlow(consoles, lastLevel);
  else if (q.problem === 'stream') steps = streamFlow(consoles, lastLevel);
  else if (q.problem === 'wedge') steps = wedgeFlow(q.wedge, consoles, lastLevel);
  else if (q.problem === 'p16') steps = p16Flow(q.p16, consoles, lastLevel);
  else if (q.problem === 'trace') steps = traceFlow(q, consoles, lastLevel);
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
