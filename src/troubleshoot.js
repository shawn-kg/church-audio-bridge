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
import { walk, checker, step, isOnline, listText, two } from './diagnose/path.js';
import { IN_EARS, WEDGES, MATRICES } from './knowledge/setup.js';

export const PROBLEMS = [
  { id: 'scan', title: 'Check for hidden mutes (DCAs, mute groups, masters)' },
  { id: 'channel', title: 'A channel has no sound in the room', asks: 'channel' },
  { id: 'inear', title: "Someone can't hear themselves in their in-ear", asks: 'person' },
  { id: 'room', title: 'Nothing is coming out of the speakers' },
  { id: 'stream', title: 'The livestream has no sound' },
  { id: 'wedge', title: 'A floor wedge is silent', asks: 'wedge' }
];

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

function wedgeFlow(side, { mon }, lastLevel) {
  const w = WEDGES[side];
  if (!w) return [step('console', 'Pick a wedge', 'unknown', 'Unknown wedge.')];
  if (!isOnline(mon)) return [step('console', 'Monitor X32 connected', 'unknown', 'The monitor X32 is not answering.')];
  const k = checker('mon', mon, lastLevel);
  return [
    step('console', 'Monitor X32 connected', 'ok', `Checking ${w.label} (monitor mix ${w.bus}).`),
    k.on('bus', `/bus/${two(w.bus)}/mix/on`, `Mix ${w.bus} master mute`, `Mix ${w.bus}`),
    k.fader('bus', `/bus/${two(w.bus)}/mix/fader`, `Mix ${w.bus} master`, `Mix ${w.bus}'s master`),
    ...k.groups(`/bus/${two(w.bus)}`),
    step('output', 'Mix returns to FOH and out to the amps', 'check', 'The wedge mixes go back to FOH over AES50 and out of FOH outputs 2 and 3: check the Floors amp (5) is on.')
  ];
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
