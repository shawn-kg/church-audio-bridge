// The fallback parser (phase 4.2): plain English to the assistant's tools, with no AI.
// It is used when no LLM is set up or the LLM can't be reached, and it only knows the
// common asks: faders, mutes and sends, and the guided troubleshooting checks.
//
//   "mute channel 8"                         → FOH ch 8 muted
//   "keys up 3 and bass down 2"              → FOH faders, relative
//   "in Red's ears: more keys, less bass"    → monitor X32 sends from ch 17/18 and 23 to bus 5
//   "Joji's in-ear up 2"                     → monitor X32 bus 2 master
//   "left wedge: take out the click"         → monitor X32 send from ch 4 to bus 11 off
//   "Blue can't hear herself"                → the in-ear check for Blue
//   "rename channel 5 to Choir"              → FOH ch 5 name (12 characters at most)
//   "make the keys blue", "colour dca 3 red" → scribble-strip colours
//   "recall the Sunday scene on the FOH"     → a scene recall (the server finds the slot)
//   "save the monitor scene as Youth night"  → a scene save
//   "rename ch 13 to Alexa and ch 14 to Matt" → several names at once
//   "link the keys", "unlink 17 and 18"       → a stereo pair (the server checks it can be linked)
//   "What's in Yellow's mix?"                 → what is sent into that mix (read only)
//
// It never builds a console path itself: what it understands goes to propose_changes (or
// troubleshoot) like any other caller, so the same checks, rules, PIN and read-back apply.
import { IN_EARS, WEDGES, P16S } from '../knowledge/setup.js';

/** Things on stage, by the words people use for them. Longest phrases are matched first. */
const THINGS = [
  [['malayalam keys', 'malayalam keyboard', 'malayalam'], { label: 'Malayalam keys', ch: [31, 32] }],
  [['aux keys', 'aux keyboard', 'second keys'], { label: 'Aux keys', ch: [21, 22] }],
  [['booth talkback', 'booth mic'], { label: 'Booth talkback', booth: true }],
  [['main talkback'], { label: 'Main talkback', ch: [1] }],
  [['band talkback'], { label: 'Band talkback', ch: [2] }],
  [['drum talkback', 'drums talkback'], { label: 'Drum talkback', ch: [3] }],
  [['talkbacks', 'talkback'], { label: 'Talkbacks', ch: [1, 2, 3] }],
  [['room mics', 'room mic', 'audience mics'], { label: 'Room mics', ch: [5, 6] }],
  [['snare top'], { label: 'Snare top', ch: [25] }],
  [['snare bottom'], { label: 'Snare bottom', ch: [26] }],
  [['snare'], { label: 'Snare', ch: [25, 26] }],
  [['hi tom', 'high tom', 'rack tom'], { label: 'Hi tom', ch: [27] }],
  [['low tom', 'floor tom'], { label: 'Low tom', ch: [28] }],
  [['toms'], { label: 'Toms', ch: [27, 28] }],
  [['overheads', 'overhead', 'cymbals'], { label: 'Overheads', ch: [29, 30] }],
  [['kick drum', 'kick', 'bass drum'], { label: 'Kick', ch: [24] }],
  [['drums', 'drum kit', 'kit'], { label: 'Drums', ch: [24, 25, 26, 27, 28, 29, 30] }],
  [['bass guitar', 'bass'], { label: 'Bass', ch: [23] }],
  [['electric guitar', 'electric', 'guitar'], { label: 'Electric guitar', ch: [19, 20] }],
  [['keyboard', 'keys', 'piano'], { label: 'Keys', ch: [17, 18] }],
  [['click track', 'click', 'metronome'], { label: 'Click', ch: [4] }],
  [['spd', 'sample pad', 'pad'], { label: 'SPD', ch: [7] }],
  [['wireless 1', 'pastor', 'purple mic', 'purple'], { label: 'Wireless 1, pastor', ch: [8] }],
  [['wireless 2', 'white mic', 'white'], { label: 'Wireless 2', ch: [9] }],
  [['wireless 3', 'gray mic', 'grey mic', 'gray', 'grey'], { label: 'Wireless 3', ch: [10] }],
  [['wireless 4'], { label: 'Wireless 4', ch: [11] }],
  [['spotify', 'background music', 'walk-in music', 'visual computer', 'visuals computer'], { label: 'Spotify', auxin: [5, 6] }],
  ...Object.entries(IN_EARS).map(([id, p]) => [[id, `${id} mic`, `${id} vocal`], { label: p.label, ch: [p.channel] }])
].flatMap(([words, t]) => words.map(w => [w, t])).sort((a, b) => b[0].length - a[0].length);

const PEOPLE = Object.keys(IN_EARS).join('|');
/** An aux input by number, however it's written: "aux 5", "aux in 5", "auxiliary channel 5". */
const AUX = String.raw`aux[a-z]*(?: ?(?:in(?:put)?s?|channels?|chs?))?`;
const EARS = "(?:in[- ]?ears?|ears?|iems?|mix|monitors?|pack)";
const NUM = '([+-]?\\d+(?:\\.\\d+)?)';

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The desk's strip names for the parse in progress (lower case, longest first), set by parse(). */
let deskNames = [];
const deskLabel = n => n.replace(/\b\w/g, c => c.toUpperCase());

const THING_RE = new RegExp(`\\b(${THINGS.map(([w]) => esc(w)).join('|')})\\b`, 'g');
const STAGE = new Map(THINGS);
const phraseRe = words => new RegExp(`\\b(${words.map(esc).join('|')})\\b`, 'g');

/** The stage list's words with the desk's names laid over them, as one longest-first pattern. */
function withDeskNames() {
  const lookup = new Map(STAGE);
  for (const [n, ch, shown, more = {}] of deskNames) {
    const label = shown || deskLabel(n);
    const found = [
      ...(ch.length ? [{ label, ch }] : []),
      ...(more.auxin?.length ? [{ label, auxin: more.auxin }] : []),
      ...['bus', 'dca', 'mtx'].filter(k => more[k]?.length).map(k => ({ label, group: k, strips: more[k].map(x => `${k}/${x}`) }))
    ];
    const inputs = found.filter(t => !t.group);
    // A DCA or bus often has the same name as what it carries ("Keys"): the name means the input.
    // It takes "the keys DCA" to mean the group, so those are kept as `also`.
    if (!inputs.length && lookup.has(n)) { lookup.set(n, { ...lookup.get(n), also: found }); continue; }
    const first = inputs.length ? inputs : found;
    lookup.set(n, first.length === 1 ? { ...first[0], also: found.slice(1) } : { label, clash: first, also: found });
  }
  return { re: phraseRe([...lookup.keys()].sort((a, b) => b.length - a.length)), lookup };
}

const KIND_WORDS = [['auxin', /\baux/], ['dca', /\bdcas?\b/], ['mtx', /\b(?:matrix|matrices|mtx)\b/], ['bus', /\b(?:bus(?:es)?|sub-?groups?)\b/], ['ch', /\b(?:channels?|ch)\b/]];
const kindOf = t => (t.ch ? 'ch' : t.auxin ? 'auxin' : t.group);
const KIND_SAID = { ch: 'channel', auxin: 'aux in', bus: 'bus', dca: 'DCA', mtx: 'matrix' };

/** The strip a name stands for: the kind of strip the request says, or the only one there is; else ask. */
function pickKind(t, others) {
  if (!t.also?.length && !t.clash) return t;
  const { also = [], clash, ...own } = t;
  const all = clash ? also : [own, ...also];
  const said = KIND_WORDS.find(([, re]) => re.test(others));
  const hit = said && all.find(x => kindOf(x) === said[0]);
  if (hit) return hit;
  if (!clash) return own;
  const where = clash.map(x => `${KIND_SAID[kindOf(x)]} ${(x.ch || x.auxin || x.strips.map(y => y.split('/')[1])).join(' and ')}`);
  return { bad: t.label, ask: `Which "${t.label}": ${where.join(', or ')}? Say it by number.` };
}

const LIST_WORD = `(${AUX}|channels?|ch\\.?|dcas?)`;
const LIST_RE = new RegExp(`\\b${LIST_WORD} ?(\\d{1,2})((?:(?: ?, ?(?:and )?| ?& ?| and | ?- ?)\\d{1,2}(?![\\d.]| ?(?:db|decibel)))+)`, 'g');
/**
 * "aux 5 and 6" → "aux 5 aux 6", "channels 13 and 15" → "channel 13 channel 15", so a list isn't cut
 * at its "and". A dash is a range ("ch 1-3"), and "channel 8 and 3 dB more bass" is one channel.
 */
function spellOutLists(s) {
  return s.replace(LIST_RE, (all, word, first, more) => {
    const one = word.startsWith('aux') ? 'aux in' : word.startsWith('dca') ? 'dca' : 'channel';
    const out = [+first];
    for (const [, sep, n] of more.matchAll(/( ?, ?(?:and )?| ?& ?| and | ?- ?)(\d{1,2})/g)) {
      const from = out[out.length - 1];
      if (sep.includes('-')) {
        if (+n < from) return all;
        for (let i = from + 1; i <= +n; i++) out.push(i);
      } else out.push(+n);
    }
    return out.map(n => `${one} ${n}`).join(' ');
  });
}

/** Where a clause's changes go: FOH (the room) or a mix on the monitor X32. */
function contextOf(s) {
  let m = s.match(new RegExp(`\\b(?:in |into |to |for )?(${PEOPLE})(?:'s|s|’s)? ${EARS}\\b`));
  if (!m) m = s.match(new RegExp(`\\b(?:in|into|for) (${PEOPLE})(?:'s|’s)\\b`));
  if (!m) m = s.match(new RegExp(`\\bfor (${PEOPLE})\\b(?! ${EARS})`));
  if (m) {
    const p = IN_EARS[m[1]];
    return { ctx: { console: 'mon', bus: p.bus, label: `${p.label}'s in-ear` }, rest: s.replace(m[0], ' ') };
  }
  m = s.match(/\b(?:in |into |to |on )?(?:the )?(left|right) (?:floor )?(?:wedge|monitor)s?\b/);
  if (m) {
    const w = WEDGES[m[1]];
    return { ctx: { console: 'mon', bus: w.bus, label: w.label }, rest: s.replace(m[0], ' ') };
  }
  m = s.match(/\b(?:in |into |to |on )?(?:the )?(?:floor )?wedges\b/);
  if (m) return { ctx: { console: 'mon', bus: [WEDGES.left.bus, WEDGES.right.bus], label: 'the wedges' }, rest: s.replace(m[0], ' ') };
  m = s.match(/\b(?:in |on |for )?(?:the )?(?:room|house|front of house|foh|main mix|mains|pa|speakers)\b/);
  if (m) return { ctx: { console: 'foh', label: 'the room' }, rest: s.replace(m[0], ' ') };
  m = s.match(new RegExp(`\\bmonitor (?:x32 )?(?:bus|mix) (\\d{1,2})\\b`));
  if (m && +m[1] >= 1 && +m[1] <= 16) return { ctx: { console: 'mon', bus: +m[1], label: `monitor mix ${m[1]}` }, rest: s.replace(m[0], ' ') };
  return { ctx: null, rest: s };
}

/** What a clause acts on: named things, channel numbers, DCAs, buses, matrices, main. */
function targetsOf(s) {
  const out = [];
  let rest = s;
  const take = (re, f) => { rest = rest.replace(re, (...a) => { const t = f(...a); if (t) out.push(t); return ' '; }); };
  // Before channels: "aux channel 5" is an aux in, not input channel 5.
  take(new RegExp(`\\b${AUX} ?(\\d{1,2})\\b`, 'g'), (_, n) => (+n >= 1 && +n <= 8 ? { label: `Aux in ${n}`, auxin: [+n] } : { bad: `aux in ${n}` }));
  take(/\b(?:channels?|ch\.?) ?(\d{1,2})(?: ?(?:and|&|-|to) ?(\d{1,2}))?\b/g, (_, a, b) => {
    const from = +a;
    const to = b ? +b : from;
    if (from < 1 || to > 32 || to < from || to - from > 31) return { bad: `channel ${a}${b ? `-${b}` : ''}` };
    const ch = [];
    for (let n = from; n <= to; n++) ch.push(n);
    return { label: ch.length > 1 ? `Channels ${from}-${to}` : `Channel ${from}`, ch };
  });
  take(/\bdca ?(\d)\b/g, (_, n) => (+n >= 1 && +n <= 8 ? { label: `DCA ${n}`, dca: +n } : { bad: `DCA ${n}` }));
  take(/\bmute group ?(\d)\b/g, (_, n) => (+n >= 1 && +n <= 6 ? { label: `Mute group ${n}`, muteGroup: +n } : { bad: `mute group ${n}` }));
  take(/\b(?:matrix|mtx) ?(\d)\b/g, (_, n) => (+n >= 1 && +n <= 6 ? { label: `Matrix ${n}`, mtx: +n } : { bad: `matrix ${n}` }));
  take(/\b(?:bus|mix) ?(\d{1,2})\b/g, (_, n) => (+n >= 1 && +n <= 16 ? { label: `Bus ${n}`, bus: +n } : { bad: `bus ${n}` }));
  take(/\b(?:main (?:l\/?r|left right|fader|mix|out)|master fader|the master|main(?! talkback))\b/g, () => ({ label: 'Main L/R', main: true }));
  // The desk's names and the stage list's words in one pass, longest phrase first, so "band talkback"
  // isn't split by a strip called "Talkback". On the same words the desk's name wins: a scribble
  // strip says what is there today.
  const { re, lookup } = deskNames.length ? withDeskNames() : { re: THING_RE, lookup: STAGE };
  const others = rest.replace(re, ' ');
  rest = rest.replace(re, w => { out.push(pickKind(lookup.get(w), others)); return ' '; });
  return { targets: out, rest };
}

/** What to do: mute, unmute, a relative change or an absolute level. */
function actionOf(s) {
  const amount = () => {
    const m = s.match(new RegExp(`${NUM} ?(?:db|decibels?)?`));
    if (m) return Math.abs(+m[1]);
    if (/\b(?:a (?:little|bit|touch|tad)|slightly|a hair)\b/.test(s)) return 2;
    if (/\b(?:a lot|lots|way|much)\b/.test(s)) return 6;
    return 3;
  };
  let m = s.match(new RegExp(`\\b(?:to|at) ${NUM} ?(?:db|decibels?)?\\b`)) || s.match(new RegExp(`\\b(?:set|put)\\b.*?${NUM} ?(?:db|decibels?)`));
  if (m && !/\b(?:up|down|by)\b/.test(s)) return { set: +m[1] };
  m = s.match(/(?:^|\s)([+-]\d+(?:\.\d+)?) ?(?:db)?\b/);
  if (m) return { change: +m[1] };
  const hasAmount = new RegExp(`\\d ?(?:db|decibels?)\\b|\\bby \\d`).test(s);
  const up = /\b(?:up|more|louder|raise|boost|increase|turn up|bring up|push|higher|add)\b/;
  const down = /\b(?:down|less|quieter|softer|lower|reduce|decrease|turn down|bring down|pull|cut|drop)\b/;
  if (hasAmount && up.test(s) && !/\b(?:down|less|lower|cut|drop)\b/.test(s)) return { change: amount() };
  if (hasAmount && down.test(s)) return { change: -amount() };
  // "on" and "off" say the opposite for a mute group (on = muting), so they're marked.
  if (/\bun-?mute\b/.test(s)) return { unmute: true };
  if (/\bmute\b/.test(s) && !/\bmute group\b/.test(s)) return { mute: true };
  if (/\b(?:turn on|switch on|engage|enable)\b|\bon$/.test(s)) return { unmute: true, onOff: 'on' };
  if (/\b(?:turn off|switch off|disengage|disable)\b|\boff$/.test(s)) return { mute: true, onOff: 'off' };
  if (/\b(?:bring back|put back)\b/.test(s) || /\badd\b/.test(s) && !hasAmount) return { unmute: true };
  if (/\b(?:kill|take out|take away|remove|silence)\b/.test(s) || /\b(?:cut|drop)\b/.test(s) && !hasAmount) return { mute: true };
  if (up.test(s)) return { change: amount() };
  if (down.test(s)) return { change: -amount() };
  return null;
}

/** What the bridge never changes, and what is planned for later. */
const NOT_HERE = [
  [/\b(?:phantom|48 ?v)\b/, '48V stays at the desk; do it there.'],
  [/\b(?:insert|reverb|delay|effects?|fx)\b/, "The bridge can't change inserts or effects; do it at the desk."],
  [/\b(?:route|routing|patch|repatch)\b/, 'Routing without the AI: say one change like "patch channel 13 to input 5" or "feed output 3 from bus 7".'],
  [/\b(?:delete|erase|clear) (?:the |a |that )?(?:scene|snapshot)\b/, 'The bridge never deletes scenes; do it at the desk.']
];

/** One patch change in a fixed form: a channel's input, or what an output plays. Nothing else is guessed at. */
function routingOf(raw, s0) {
  const c = consoleOf(s0);
  const s = c.rest.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const N = '(\\d{1,2})';
  let m = s.match(new RegExp(`^(?:please )?(?:re)?(?:patch|feed|route) (?:channel|ch) ${N} (?:to|from) (?:input|in) ${N}$`));
  let point;
  let from;
  if (m) [point, from] = [`ch/${+m[1]}`, `In ${m[2]}`];
  else if ((m = s.match(new RegExp(`^(?:please )?(?:re)?(?:patch|feed) output ${N} (?:to|from) (bus|matrix) ${N}$`)))) [point, from] = [`out/${+m[1]}`, `${m[2]} ${m[3]}`];
  else return null;
  const title = raw.trim().replace(/\s+/g, ' ').slice(0, 70);
  return { kind: 'changes', title, input: { title, routing: EACH(c.console).map(con => ({ console: con, point, from, reason: title })) }, understood: [`${title} (${ON(c.console)})`], notUnderstood: [] };
}

const PROC_WORDS = /\b(?:eq|equali[sz]\w*|treble|bass boost|high ?pass(?: filter)?|hpf|low ?cut|gain|trim|preamp|gates?|compressors?|comp)\b/;
const PROC_HELP = 'For gain, EQ, gates and compressors without the AI, say one of: "gain on channel 13 up 2", "low cut on channel 13 at 100 Hz", "turn off the gate on channel 24", "EQ off on channel 5".';

/** The plain forms of gain, trim, low cut, and EQ, gate or compressor on/off. Anything finer needs the AI or the desk. */
function processingOf(raw, s0, unnamed) {
  if (!PROC_WORDS.test(unnamed)) return null;
  const no = why => ({ kind: 'unknown', understood: [], notUnderstood: [why] });
  const c = consoleOf(s0);
  const s = c.rest.replace(/\s+/g, ' ').trim();
  const said = s.match(new RegExp(PROC_WORDS.source, 'g'));
  if (said.length !== 1) return no(PROC_HELP);
  const w = said[0];
  const id = /gain|preamp/.test(w) ? 'gain' : w === 'trim' ? 'trim' : /high|hpf|low/.test(w) ? 'low_cut' : /gate/.test(w) ? 'gate' : /comp/.test(w) ? 'comp' : w === 'eq' ? 'eq' : null;
  if (!id) return no(PROC_HELP);
  let rest = s.replace(w, ' ').replace(/\s+/g, ' ');
  // "channels 13 to 24" is a range, not a value. "Channels 13 and 15 to 18" could be either, so ask.
  const some = '(?:channels|chans|chs|inputs|mics)';
  const either = rest.match(new RegExp(`\\b${some} \\d+(?:(?:,| and|,? and) ?\\d+)*(?:,| and) ?(\\d+) to (\\d+)\\b(?! ?(?:db|decibels?|hz|hertz))`));
  if (either && Number(either[2]) > Number(either[1]) && Number(either[2]) <= 32) return no(`Is "${either[1]} to ${either[2]}" channels ${either[1]} to ${either[2]}, or a value? List the channels one by one, or give the unit (dB or Hz).`);
  rest = rest.replace(new RegExp(`\\b(${some} \\d+) (?:to|through|thru) (\\d+)\\b(?! ?(?:db|decibels?|hz|hertz))`, 'g'), '$1-$2');
  const set = {};
  const take = re => { const m = rest.match(re); if (m) rest = rest.replace(m[0], ' '); return m; };
  if (id === 'gain' || id === 'trim') {
    let m = take(/\b(up|raise|increase|down|lower|drop|reduce|decrease)\b(?: by)?(?: (\d+(?:\.\d+)?) ?(?:db|decibels?)?\b)?/);
    if (m) {
      const n = m[2] ?? take(/\bby (\d+(?:\.\d+)?) ?(?:db|decibels?)?\b/)?.[1];
      if (n === undefined) return no(`By how much? Say "${id} on channel 13 up 2".`);
      set.change_db = (/up|raise|increase/.test(m[1]) ? 1 : -1) * Number(n);
    } else if ((m = take(/\b(?:to|at) ([+-]?\d+(?:\.\d+)?) ?(?:db|decibels?)?(?=\W|$)/))) set.value = Number(m[1]);
    else return no(PROC_HELP);
  } else {
    const hz = id === 'low_cut' ? take(/\b(?:at|to) (\d+) ?(?:hz|hertz)?\b/) : null;
    if (hz) set.hz = Number(hz[1]);
    else {
      const m = take(/\b(off|disable|remove|on|enable|add|put)\b/);
      if (!m) return no(PROC_HELP);
      // "turn off the gate on channel 5": the other "on" is only where.
      set.choice = /off|disable|remove/.test(m[1]) || take(/\boff\b/) ? 'off' : 'on';
    }
  }
  const { targets, rest: left } = targetsOf(spellOutLists(rest.replace(/\s+/g, ' ').trim()));
  const bad = targets.find(t => t.bad);
  if (bad) return no(bad.ask || `${bad.bad} (there's no such channel)`);
  const chans = [...new Set(targets.flatMap(t => t.ch || []))];
  if (!chans.length || targets.some(t => !t.ch)) return no(`Which channel? ${PROC_HELP}`);
  if (left.replace(/\b(?:please|can|could|you|the|a|an|turn|switch|set|on|of|from|for|in|to|by|put|'s|s)\b|['’.,!?]/g, ' ').trim()) return no(PROC_HELP);
  const title = raw.trim().replace(/\s+/g, ' ').slice(0, 70);
  const changes = EACH(c.console).flatMap(con => chans.flatMap(ch => {
    const item = more => ({ console: con, target: `ch/${ch}`, reason: title, ...more });
    return set.hz ? [item({ setting: 'low_cut_hz', value: set.hz }), item({ setting: 'low_cut', choice: 'on' })] : [item({ setting: id, ...set })];
  }));
  if (changes.length > 40) return no('That is more than 40 changes at once; ask for fewer.');
  return { kind: 'changes', title, input: { title, changes }, understood: [`${title} (${targets.map(t => t.label).join(', ')}, ${ON(c.console)})`], notUnderstood: [] };
}

/** "turn on Waves", "Waves on", "start SuperRack": the Stream Deck button. */
function wavesOf(s) {
  const W = '(?:the )?(?:waves|super ?rack)';
  const all = re => new RegExp(`^(?:please |can you |could you |let's )?${re}(?: please)?[.!?]*$`).test(s);
  if (all(`(?:(?:turn|switch) off ${W}|(?:turn|switch) ${W} off|${W} off|(?:stop|disable) ${W})`)) {
    return { kind: 'unknown', understood: [], notUnderstood: ["The bridge can turn Waves on but not off. Do it on the Stream Deck."] };
  }
  if (!all(`(?:(?:turn|switch) on ${W}|(?:turn|switch) ${W} on|${W} on|(?:start|enable|use|load|open) ${W})`)) return null;
  return { kind: 'button', button: 'waves', understood: ['Turn on Waves'], notUnderstood: [] };
}

/** "on the monitor X32" / "FOH": which console a request names, if any, and the text without it. */
function consoleOf(s) {
  let m = s.match(/\b(?:on |for |in |to )?(?:both (?:the )?(?:consoles|desks|x32s|mixers|boards|sides)|both|the two (?:consoles|desks|x32s)|(?:foh|front of house) and (?:the )?monitors?(?: x32| desk| console)?|monitors? and (?:the )?foh)\b/);
  if (m) return { console: 'both', rest: s.replace(m[0], ' ') };
  m = s.match(/\b(?:on |from |for |of |in )?(?:the )?(?:monitor|mon|monitors|stage) ?(?:x32|desk|console|mixer|board)?\b/);
  if (m) return { console: 'mon', rest: s.replace(m[0], ' ') };
  m = s.match(/\b(?:on |from |for |of |in )?(?:the )?(?:foh|front of house|main|house) ?(?:x32|desk|console|mixer|board)\b|\b(?:on |from |for |of |in )?(?:the )?(?:foh|front of house)\b/);
  if (m) return { console: 'foh', rest: s.replace(m[0], ' ') };
  return { console: undefined, rest: s };
}

const ON = cid => (cid === 'both' ? 'both X32s' : cid === 'mon' ? 'the monitor X32' : 'the FOH X32');
const EACH = cid => (cid === 'both' ? ['foh', 'mon'] : [cid || 'foh']);

const COLOR_WORDS = { red: 'red', green: 'green', yellow: 'yellow', blue: 'blue', magenta: 'magenta', purple: 'magenta', pink: 'magenta', cyan: 'cyan', 'light blue': 'cyan', white: 'white', none: 'off', 'no colour': 'off', 'no color': 'off', off: 'off' };

/** Scene recalls and saves → {kind: 'scene', scenes: [...]}, for the server to look up and plan. */
const RECALL = /\b(?:recall|load|go to|switch to|bring up|open|pull up|run|put on|use)\b/;
const SAVE = /\b(?:save|store|keep)\b/;
const SCENE_FILLER = /\b(?:please|can you|could you|i want to|let's|then|also|recall|load|go to|switch to|bring up|open|pull up|run|put on|use|the|our|a|an|scenes?|snapshots?|one|on|for|in|at)\b/g;

/** "load the Sunday scene on FOH and English Ears on the monitor console": one part per console. */
function sceneParts(s) {
  const bits = s.split(/\s*(?:[;,]|\band then\b|\bthen\b|\band\b|&)\s*/).filter(Boolean);
  const parts = [];
  for (const b of bits) {
    // A part with no console, verb, number or "scene" of its own belongs to the name before it
    // ("Praise and Worship").
    const own = consoleOf(b).console || RECALL.test(b) || SAVE.test(b) || /\b(?:scene|snapshot)s?\b|\d/.test(b);
    // ...and so does one after a part that named neither a console, a number nor "scene"
    // ("load Praise and Worship on FOH").
    const prev = parts[parts.length - 1];
    const prevOpen = prev !== undefined && !consoleOf(prev).console && !/\b(?:scene|snapshot)s?\b|\d/.test(prev);
    if (prev !== undefined && (!own || (prevOpen && !RECALL.test(b)))) parts[parts.length - 1] += ` and ${b}`;
    else parts.push(b);
  }
  return parts;
}

function sceneOf(raw, s) {
  if (!/\b(?:scene|snapshot)s?\b/.test(s) && !/^(?:please )?(?:recall|load)\b/.test(s) && !/^(?:please )?save\b.*\bas\b/.test(s)) return null;
  if (SAVE.test(s) && !RECALL.test(s)) return saveOf(raw, s);
  const scenes = [];
  const understood = [];
  for (const part of sceneParts(s)) {
    const { console: cid, rest } = consoleOf(part);
    const slotM = rest.match(/\b(?:scene|slot|number|no\.?) ?#?(\d{1,2})\b/) || rest.match(/^\D*?\b(\d{1,2})\b\D*$/);
    const slot = slotM ? +slotM[1] : undefined;
    let name;
    if (slot === undefined) {
      const q = part.match(/["'“”‘’]([^"'“”‘’]{1,24})["'“”‘’]/);
      name = (q ? q[1] : rest.replace(SCENE_FILLER, ' ')).replace(/\s+/g, ' ').trim();
      if (!name) {
        // "... and on the monitor console": the same scene on another desk.
        if (scenes.length && cid) { scenes.push({ ...scenes[scenes.length - 1], console: cid }); understood.push(`The same on ${ON(cid)}`); continue; }
        return { kind: 'unknown', understood: [], notUnderstood: ['Which scene? Give its number or its name.'] };
      }
    }
    scenes.push({ action: 'recall', console: cid, slot, name });
    understood.push(`Recall ${slot !== undefined ? `scene ${slot}` : `the scene "${name}"`}${cid ? ` on ${ON(cid)}` : ''}`);
  }
  return { kind: 'scene', scenes, understood, notUnderstood: [] };
}

function saveOf(raw, s) {
  const { console: cid, rest } = consoleOf(s);
  const slotM = rest.match(/\b(?:scene|slot|number) ?#?(\d{1,2})\b/);
  const slot = slotM ? +slotM[1] : undefined;
  const nm = raw.match(/\b(?:as|called|named|name it)\s+["'“”‘’]?([^"'“”‘’]{1,40}?)["'“”‘’]?\s*(?:(?:in|into|to|on)\s+(?:slot|scene)\s*\d{1,2}|(?:on|for)\s+(?:the\s+)?\w+(?:\s+(?:x32|desk|console)s?)?)?\s*[.!]?$/i);
  const name = nm ? nm[1].trim() : '';
  if (!cid) return { kind: 'unknown', understood: [], notUnderstood: ['Save which console: the FOH X32, the monitor X32, or both?'] };
  if (!name) return { kind: 'unknown', understood: [], notUnderstood: ['What should the scene be called? Say "save the FOH scene as Sunday".'] };
  if (name.length > 24) return { kind: 'unknown', understood: [], notUnderstood: ['A scene name is at most 24 characters.'] };
  return { kind: 'scene', scenes: [{ action: 'save', console: cid, slot, name }], understood: [`Save ${ON(cid)} as ${cid === 'both' ? 'they are' : 'it is'} now into ${slot !== undefined ? `scene ${slot}` : 'the first empty scene'}, called "${name}"`], notUnderstood: [] };
}

/** One strip a name or colour goes on, as propose_changes targets. */
function labelTarget(t) {
  if (t.booth) return { error: 'The booth talkback (monitor X32 channel 7) is never changed by the bridge.' };
  if (t.muteGroup) return { error: "Mute groups don't have names or colours." };
  if (t.strips) return { targets: t.strips };
  if (t.ch) return { targets: t.ch.map(n => `ch/${n}`) };
  if (t.auxin) return { targets: t.auxin.map(n => `auxin/${n}`) };
  if (t.dca) return { targets: [`dca/${t.dca}`] };
  if (t.bus) return { targets: [`bus/${t.bus}`] };
  if (t.mtx) return { targets: [`mtx/${t.mtx}`] };
  if (t.main) return { targets: ['main'] };
  return { error: `Couldn't tell which strip ${t.label} is.` };
}

/** "rename channel 5 to Choir", "change channel 13's name on both to Choir" → names. */
const PRE = '^(?:please |can you |could you |i want to |let\'s )?';
const NAME_FORMS = [
  // rename channel 5 to Choir / call DCA 3 Keys (below) / name ch 12 as Lead
  new RegExp(`${PRE}(?:rename|name|call|label|relabel)\\s+(.+?)\\s+(?:to|as)\\s+(.+)$`),
  // change the name of channel 13 (on both) to Choir
  new RegExp(`${PRE}(?:change|set|make|update|switch|put)\\s+(?:the )?name (?:of|for|on)\\s+(.+?)\\s+(?:to|as|into)\\s+(.+)$`),
  // change channel 13's name (on both) to Choir / channel 13 name to Choir
  new RegExp(`${PRE}(?:(?:change|set|make|update|switch|put)\\s+)?(?:the )?(.+?)(?:'s|s)? name((?:\\s+(?:on|for|in)\\s+.+?)?)\\s+(?:to|as|into|=)\\s+(.+)$`),
  new RegExp(`${PRE}(?:rename|name|call|label)\\s+((?:the )?(?:channel|ch\\.?|dca|bus|mix|matrix|mtx|${AUX}) ?\\d{1,2})\\s+(.+)$`)
];
const CONSOLE_TAIL = /\s+(?:on|for|in|at)\s+(?:both(?: (?:the )?(?:consoles|desks|x32s|mixers|boards))?|the two (?:consoles|desks)|(?:the )?(?:foh|front of house|monitors?|mon)(?: (?:x32|desk|console|mixer|board))?)\s*[.!]?$/;

function nameOf(raw, s) {
  let m;
  let target;
  let middle = '';
  let nameText;
  for (const re of NAME_FORMS) {
    m = s.match(re);
    if (!m) continue;
    if (m.length === 4) [, target, middle, nameText] = m;
    else [, target, nameText] = m;
    break;
  }
  if (!m) return null;
  // Which console: said with the strip ("monitor channel 9", "channel 13 on both"),
  // or at the very end, after the name ("... to Choir on both").
  let where = consoleOf(`${target} ${middle}`);
  const tail = nameText.match(CONSOLE_TAIL);
  if (tail) {
    if (!where.console) where = { ...consoleOf(tail[0]), rest: where.rest };
    nameText = nameText.slice(0, tail.index);
  }
  const cid = where.console;
  const { targets } = targetsOf((where.console ? where.rest : target).replace(/\b(\d{1,2})(?:'s|s)\b/g, '$1'));
  const good = targets.filter(t => !t.bad);
  const asks = targets.filter(t => t.ask);
  if (asks.length) return { kind: 'unknown', understood: [], notUnderstood: asks.map(t => t.ask) };
  if (good.length !== 1) return { kind: 'unknown', understood: [], notUnderstood: ['Name one channel, DCA, bus or matrix at a time, like "rename channel 5 to Choir".'] };
  const r = labelTarget(good[0]);
  if (r.error) return { kind: 'unknown', understood: [], notUnderstood: [r.error] };
  if (r.targets.length !== 1) return { kind: 'unknown', understood: [], notUnderstood: [`${good[0].label} is ${r.targets.length} channels; name one at a time.`] };
  // The name keeps the case it was typed in.
  const want = nameText.trim();
  const at = raw.toLowerCase().lastIndexOf(want);
  const name = (at >= 0 ? raw.slice(at, at + want.length) : want).trim().replace(/^["'“”‘’]|["'“”‘’.!]$/g, '').trim();
  if (!name || name.length > 12) return { kind: 'unknown', understood: [], notUnderstood: [`A name is 1 to 12 characters${name ? `; "${name}" is ${name.length}` : ''}.`] };
  const title = raw.trim().replace(/\s+/g, ' ').slice(0, 70);
  return { kind: 'changes', title, input: { title, changes: EACH(cid).map(con => ({ console: con, target: r.targets[0], setting: 'name', name, reason: title })) }, understood: [`${good[0].label} on ${ON(cid || 'foh')}: name it "${name}"`], notUnderstood: [] };
}

const STRIP = String.raw`(?:the )?(?:channel|ch\.?|dca|bus|mix|matrix|mtx|${AUX}) ?\d{1,2}`;
// Where a second rename starts: "... and channel 14 to Matt", ", 14 to Matt", "; then name dca 2 Band".
const NEXT_NAME = new RegExp(`\\s*(?:,|;|\\band\\b|&)\\s*(?:then\\s+)?(?=(?:(?:re)?name\\s+|call\\s+|label\\s+)?(?:${STRIP}|\\d{1,2}(?:'s)?\\s+(?:to|as)\\b))`, 'g');

/**
 * Several renames in one go: "rename channel 13 to Alexa and channel 14 to Matt",
 * "name ch 1 Lead, ch 2 Alto and ch 3 Tenor on both". Each part is read by nameOf; a console
 * said once at the very end goes with every part.
 */
function namesOf(raw, s) {
  if (!/\b(?:re)?name|\bcall\b|\blabel\b/.test(s)) return null;
  const cuts = [...s.matchAll(NEXT_NAME)];
  if (!cuts.length) return null;
  const rawN = raw.replace(/\s+/g, ' ').trim();
  if (rawN.length !== s.length) return null; // can't line the typed case up with the text
  const pieces = [];
  let at = 0;
  for (const c of cuts) { pieces.push([rawN.slice(at, c.index), s.slice(at, c.index)]); at = c.index + c[0].length; }
  pieces.push([rawN.slice(at), s.slice(at)]);
  const tail = s.match(CONSOLE_TAIL);
  const out = { kind: 'changes', understood: [], notUnderstood: [], changes: [] };
  const verb = (s.match(/^(?:please |can you |could you |i want to |let's )?((?:re)?name|call|label)\b/) || [])[1] || 'rename';
  for (let [r, p] of pieces) {
    // "14 to Matt" → "rename channel 14 to Matt"; "channel 14 to Matt" → "rename channel 14 to Matt".
    if (/^\d/.test(p)) { p = `channel ${p}`; r = `channel ${r}`; }
    if (!/^(?:please |can you |could you |i want to |let's )?(?:(?:re)?name|call|label|change|set|make|update)\b/.test(p)) {
      const v = verb === 'name' || verb === 'call' || verb === 'label' ? verb : 'rename';
      p = `${v} ${p}`; r = `${v} ${r}`;
    }
    if (tail && !CONSOLE_TAIL.test(p)) { p += tail[0]; r += tail[0]; }
    const one = nameOf(r, p);
    if (!one) { out.notUnderstood.push(r.trim()); continue; }
    if (one.kind !== 'changes') { out.notUnderstood.push(...one.notUnderstood); continue; }
    out.changes.push(...one.input.changes);
    out.understood.push(...one.understood);
  }
  if (!out.changes.length) return { kind: 'unknown', understood: [], notUnderstood: out.notUnderstood };
  const title = raw.trim().replace(/\s+/g, ' ').slice(0, 70);
  for (const c of out.changes) c.reason = title;
  return { kind: 'changes', title, input: { title, changes: out.changes }, understood: out.understood, notUnderstood: out.notUnderstood };
}

/** "What's in Yellow's mix?", "what is in the left wedge", "show me Joji's in-ear" → a read-only look at a mix. */
function mixQuestionOf(s) {
  if (!/^(?:(?:what'?s|what is|what are|whats|who'?s|who is|show(?: me)?|list|tell me)\b|is there\b|how (?:is|does)\b)/.test(s) && !/\?$/.test(s)) return null;
  if (!/\b(?:in|into|on|of)\b/.test(s) && !/\bshow|list\b/.test(s)) return null;
  const c = contextOf(s.replace(/\?$/, ''));
  if (!c.ctx || c.ctx.console !== 'mon') return null;
  const buses = Array.isArray(c.ctx.bus) ? c.ctx.bus : [c.ctx.bus];
  return { kind: 'mix', console: 'mon', buses, label: c.ctx.label, understood: [`What's in ${c.ctx.label}`], notUnderstood: [] };
}

/** "link the keys", "unlink 17 and 18 on the monitor desk" → two channels to link or unlink. */
function linkOf(s) {
  const m = s.match(new RegExp(`${PRE}(?:stereo )?(un-?)?(?:link|pair)(?: up)?\\b(.*)$`));
  if (!m) return null;
  const on = m[1] ? 0 : 1;
  const word = on ? 'link' : 'unlink';
  const no = why => ({ kind: 'unknown', understood: [], notUnderstood: [why] });
  const where = consoleOf(m[2]);
  if (where.console === 'both') return no(`One desk at a time: say "${word} the keys on FOH", then the monitor desk.`);
  const rest = where.rest.replace(/[.!?]+$/, '');
  if (/\b(?:bus(?:es)?|mix(?:es)?|aux ?in|matrix|mtx|dcas?)\b/.test(rest)) return no('Only input channels can be linked from here; do buses and the rest at the desk.');
  // Numbers are the channels named, not a range: "13 and 15" is two channels.
  const nums = [...rest.matchAll(/\b(\d{1,2})\b/g)].map(x => +x[1]);
  const named = nums.length ? [] : targetsOf(rest).targets.filter(t => t.ch).flatMap(t => t.ch);
  let channels = [...new Set(nums.length ? nums : named)];
  // One channel named: it can only pair with its one neighbour, and the plan names both.
  if (channels.length === 1) channels = channels[0] % 2 ? [channels[0], channels[0] + 1] : [channels[0] - 1, channels[0]];
  if (channels.length !== 2) return no(`Which two channels? Say "${word} 17 and 18" or "${word} the keys".`);
  if (channels.some(c => c < 1 || c > 32)) return no('Channels are 1 to 32.');
  const cid = where.console || 'foh';
  return { kind: 'link', console: cid, channels, on, understood: [`${on ? 'Link' : 'Unlink'} channels ${channels.join(' and ')} on ${ON(cid)}`], notUnderstood: [] };
}

/** "make the keys blue", "colour channel 8 red (inverted)" → scribble-strip colours. */
function colourOf(raw, s0) {
  const where = consoleOf(s0);
  const s = where.console ? where.rest.replace(/\s+/g, ' ').trim() : s0;
  const words = Object.keys(COLOR_WORDS).sort((a, b) => b.length - a.length).map(esc).join('|');
  const m = s.match(new RegExp(`^(?:please |can you |could you )?(?:make|turn|paint|colou?r|set|change)\\b(.+?)\\b(?:to |in |the colou?r )*(${words})(?: (inverted|inverse|solid|full|lit))?(?: colou?r)?[.!]?$`));
  if (!m) return null;
  // "turn channel 5 off" is a mute, not a colour.
  if (m[2] === 'off' && !/\bcolou?r\b/.test(s)) return null;
  const cid = where.console;
  const { targets } = targetsOf(spellOutLists(m[1]).replace(/\b(?:the )?colou?r (?:of|for|on)\b/, ' ').replace(/\b(\d{1,2})(?:'s|s)\b/g, '$1').replace(/(?:'s)? colou?r\b/, ' '));
  const good = targets.filter(t => !t.bad);
  if (!good.length) return null;
  const color = COLOR_WORDS[m[2]] + (m[3] && COLOR_WORDS[m[2]] !== 'off' ? '_inv' : '');
  const title = raw.trim().replace(/\s+/g, ' ').slice(0, 70);
  const changes = [];
  const understood = [];
  const notUnderstood = [];
  for (const t of good) {
    const r = labelTarget(t);
    if (r.error) { notUnderstood.push(r.error); continue; }
    for (const con of EACH(cid)) for (const target of r.targets) changes.push({ console: con, target, setting: 'color', color, reason: title });
    understood.push(`${t.label}${t.ch ? ` (ch ${t.ch.join(', ')})` : ''} on ${ON(cid || 'foh')}: ${color === 'off' ? 'no colour' : `${color.replace('_inv', '')}${m[3] ? ', inverted (the whole strip lit)' : ''}`}`);
  }
  if (!changes.length) return { kind: 'unknown', understood: [], notUnderstood };
  return { kind: 'changes', title, input: { title, changes }, understood, notUnderstood };
}

const say = n => `${n > 0 ? '+' : ''}${n} dB`;

/** One target and action in a context → propose_changes items, plus a line saying what was understood. */
function toChanges(t, a, ctx, clause) {
  if (t.booth) return { error: "The booth talkback (monitor X32 channel 7) is never changed by the bridge." };
  const items = [];
  const reason = clause.trim().replace(/\s+/g, ' ').slice(0, 160);
  const level = a.set !== undefined ? { value_db: a.set } : a.change !== undefined ? { change_db: a.change } : null;
  if (t.muteGroup && a.onOff) a = a.onOff === 'on' ? { mute: true } : { unmute: true };
  const what = t.muteGroup ? (a.mute ? 'turn on (muting)' : 'turn off') : a.mute ? 'mute' : a.unmute ? 'unmute' : a.set !== undefined ? `set to ${a.set} dB` : say(a.change);
  if (ctx?.console === 'mon' && (t.ch || t.auxin)) {
    // A send into a monitor mix.
    const buses = Array.isArray(ctx.bus) ? ctx.bus : [ctx.bus];
    const setting = a.mute ? 'send_off' : a.unmute ? 'send_on' : 'send_level';
    if (t.auxin) return { error: `${t.label} isn't sent to the monitor mixes from here.` };
    for (const bus of buses) for (const n of t.ch) items.push({ console: 'mon', target: `ch/${n}`, setting, bus, ...(setting === 'send_level' ? level : {}), reason });
    const verb = a.mute ? 'take out of' : a.unmute ? 'put into' : `${what} in`;
    return { items, line: `${t.label} (ch ${t.ch.join(', ')}): ${verb} ${ctx.label}` };
  }
  // These names were read from the FOH X32, so they say nothing about the monitor X32's strips.
  if (ctx?.console === 'mon' && t.strips) return { error: `${t.label} is a ${KIND_SAID[t.group]} on the FOH X32, so it can't be changed in ${ctx.label}.` };
  if (ctx?.console === 'mon' && !t.dca && !t.muteGroup && !t.mtx && !t.main && !t.bus) return { error: `Couldn't tell what to change in ${ctx.label}.` };
  if (t.muteGroup && a.onOff) a = a.onOff === 'on' ? { mute: true } : { unmute: true };
  const cid = t.self ? 'mon' : 'foh';
  const setting = a.mute ? 'mute' : a.unmute ? 'unmute' : 'fader';
  if (t.muteGroup && setting === 'fader') return { error: `${t.label} can only be turned on or off.` };
  const where = cid === 'mon' ? 'monitor X32' : ctx?.console === 'mon' ? 'monitor X32' : 'FOH X32';
  const con = where === 'monitor X32' ? 'mon' : 'foh';
  const targets = t.strips ? t.strips : t.ch ? t.ch.map(n => `ch/${n}`) : t.auxin ? t.auxin.map(n => `auxin/${n}`) : t.dca ? [`dca/${t.dca}`] : t.muteGroup ? [`mute_group/${t.muteGroup}`] : t.mtx ? [`mtx/${t.mtx}`] : t.bus ? [`bus/${t.bus}`] : ['main'];
  for (const target of targets) items.push({ console: con, target, setting, ...(setting === 'fader' ? level : {}), reason });
  // A desk name says which strips it is: "Visual Comp (aux in 5, 6)".
  const which = t.ch ? ` (ch ${t.ch.join(', ')})` : t.strips ? ` (${KIND_SAID[t.group]} ${t.strips.map(x => x.split('/')[1]).join(', ')})` : t.auxin && !/^Aux in \d/.test(t.label) ? ` (aux in ${t.auxin.join(', ')})` : '';
  return { items, line: `${t.label}${which} on the ${where}: ${what}` };
}

/** Problems people describe → a guided check. */
function problemOf(s) {
  const trouble = /\b(?:can'?t hear|cannot hear|can not hear|no sound|not working|isn'?t working|doesn'?t work|silent|nothing (?:is |was )?(?:from|in|out of|coming)|not coming|no audio|dead|missing|cutting out|gone)\b/;
  if (/\b(?:hidden mutes?|what'?s muted|anything muted|is something muted|scan)\b/.test(s)) return { query: { problem: 'scan' }, line: 'Check for hidden mutes' };
  if (!trouble.test(s)) return null;
  if (/\bp16s?\b|\bpersonal mixers?\b/.test(s)) {
    const who = Object.entries(P16S).find(([id, p]) => s.includes(p.label.toLowerCase()) || s.includes(id.toLowerCase()));
    const slot = s.match(/\bp16 (?:channel|ch|slot) ?(\d{1,2})\b/);
    if (slot && +slot[1] >= 1 && +slot[1] <= 16) return { query: { problem: 'p16', p16: `slot:${+slot[1]}` }, line: `P16 channel ${+slot[1]}` };
    if (who) return { query: { problem: 'p16', p16: `player:${who[0]}` }, line: `The ${who[1].label} P16` };
    return { query: { problem: 'p16', p16: 'all' }, line: 'The P16s' };
  }
  const w = s.match(/\b(left|right) (?:floor )?(?:wedge|monitor)\b/);
  if (w) return { query: { problem: 'wedge', wedge: w[1] }, line: `The ${w[1]} wedge` };
  if (/\bwedges?\b/.test(s)) return { query: { problem: 'wedge', wedge: 'left' }, line: 'The left wedge (pick the right one under Something wrong? if needed)' };
  if (/\b(?:stream|livestream|live stream|online|youtube|facebook)\b/.test(s)) return { query: { problem: 'stream' }, line: 'The livestream' };
  const person = s.match(new RegExp(`\\b(${PEOPLE})\\b`));
  if (person && (new RegExp(`\\b(?:${EARS}|herself|himself|themselves|themself|their (?:own )?voice|her voice|his voice|hear)\\b`)).test(s) && /\bhear\b|\bear|\biem|\bmix|\bmonitor|\bpack/.test(s)) {
    const p = IN_EARS[person[1]];
    // "Joji can't hear the keys": follow that channel into Joji's mix.
    const other = targetsOf(s.replace(new RegExp(`\\b${person[1]}\\b`, 'g'), ' ')).targets.find(t => t.ch && !t.ch.includes(p.channel));
    if (other) return { query: { problem: 'trace', console: 'mon', channel: other.ch[0], dest: `bus:${p.bus}` }, line: `${other.label} (channel ${other.ch[0]}) into ${p.label}'s in-ear (monitor mix ${p.bus})` };
    return { query: { problem: 'inear', person: person[1] }, line: `${p.label}'s in-ear` };
  }
  const { targets } = targetsOf(s);
  const ch = targets.find(t => t.ch);
  if (ch) return { query: { problem: 'channel', channel: ch.ch[0] }, line: `${ch.label} in the room (channel ${ch.ch[0]})` };
  if (/\b(?:speakers?|pa|room|house|anything|everything|nothing|all sound|the sound)\b/.test(s)) return { query: { problem: 'room' }, line: 'Nothing from the speakers' };
  return null;
}

/**
 * Read one request.
 * @param {string} text
 * @returns {{kind: 'changes', title: string, input: object, understood: string[], notUnderstood: string[]}
 *   | {kind: 'scene', scenes: Array<{action: 'recall'|'save', console?: 'foh'|'mon'|'both', slot?: number, name?: string}>, understood: string[], notUnderstood: string[]}
 *   | {kind: 'troubleshoot', query: object, understood: string[], notUnderstood: string[]}
 *   | {kind: 'link', console: 'foh'|'mon', channels: number[], on: 0|1, understood: string[], notUnderstood: string[]}
 *   | {kind: 'button', button: string, understood: string[], notUnderstood: string[]}
 *   | {kind: 'mix', console: 'mon', buses: number[], label: string, understood: string[], notUnderstood: string[]}
 *   | {kind: 'unknown', understood: string[], notUnderstood: string[]}}
 */
export function parse(text, { names = [] } = {}) {
  deskNames = [...names].filter(([n, ch, , more]) => n && (ch?.length || Object.values(more || {}).some(l => l.length))).sort((a, b) => b[0].length - a[0].length);
  try {
    return parseText(text);
  } finally {
    deskNames = [];
  }
}

function parseText(text) {
  const raw = String(text || '').slice(0, 500);
  const s0 = raw.toLowerCase().replace(/[“”]/g, '"').replace(/’/g, "'").replace(/\s+/g, ' ').trim();
  const help = { kind: 'unknown', understood: [], notUnderstood: s0 ? [raw.trim()] : [] };
  if (!s0) return help;

  // "Visual Comp" is a strip's name, not a compressor. A name that is only such a word ("FX") stays refused.
  const longNames = deskNames.map(([n]) => n).filter(n => /\s/.test(n));
  const unnamed = longNames.length ? s0.replace(phraseRe(longNames), ' ') : s0;
  const route = routingOf(raw, s0);
  if (route) return route;
  for (const [re, why] of NOT_HERE) if (re.test(unnamed)) return { kind: 'unknown', understood: [], notUnderstood: [why] };

  const waves = wavesOf(unnamed);
  if (waves) return waves;

  const asked = mixQuestionOf(s0);
  if (asked) return asked;

  const linked = linkOf(s0);
  if (linked) return linked;

  const labelled = sceneOf(raw, s0) || namesOf(raw, s0) || nameOf(raw, s0) || colourOf(raw, s0);
  if (labelled) return labelled;

  const proc = processingOf(raw, s0, unnamed);
  if (proc) return proc;

  const problem = problemOf(s0);
  if (problem) return { kind: 'troubleshoot', query: problem.query, understood: [problem.line], notUnderstood: [] };

  // Clauses: "in Red's ears: keys up 3, bass down 2 and mute the click".
  const parts = spellOutLists(s0).split(/\s*(?:[;,.!?]|:(?!\d)|\band then\b|\bthen\b|\balso\b|\band\b|&)\s*/).filter(Boolean);
  const items = [];
  const understood = [];
  const notUnderstood = [];
  let ctx = null;
  let waiting = []; // things named before their action: "keys and bass up 3"
  // "mute the keys and bass in Red's ears": the verb came first, so what follows it, up to the next
  // action, is muted too, all in the same place.
  let lead = null;
  const act = (good, a, where) => {
    const inPart = new Set();
    for (const t of good) {
      const r = toChanges(t, a, where, raw);
      if (r.error) { notUnderstood.push(r.error); continue; }
      // "Visual Comp (aux 5 and 6)" names the same strips twice.
      const fresh = r.items.filter(i => !inPart.has(`${i.console}|${i.target}|${i.bus}`));
      if (!fresh.length) continue;
      for (const i of fresh) inPart.add(`${i.console}|${i.target}|${i.bus}`);
      items.push(...fresh);
      understood.push(r.line);
    }
  };
  const flush = () => { if (lead) act(lead.targets, lead.a, lead.ctx); lead = null; };
  for (const part of parts) {
    const c = contextOf(part);
    if (c.ctx) ctx = c.ctx;
    // "in my ears", "the monitors": a mix, but not whose. Never guess the room instead.
    if (!c.ctx && new RegExp(`\\b(?:${EARS.slice(3, -1)}|wedges?)\\b`).test(c.rest) && !/\bmain mix\b/.test(c.rest)) {
      notUnderstood.push(`${part}: whose mix? Say whose in-ear (Red, Green, Blue, Yellow, Joji) or which wedge.`);
      ctx = null;
      waiting = [];
      continue;
    }
    const { targets, rest } = targetsOf(c.rest);
    const bad = targets.filter(t => t.bad);
    for (const b of bad) notUnderstood.push(b.ask || `${b.bad} (there's no such ${b.bad.replace(/ \d.*$/, '')})`);
    let good = targets.filter(t => !t.bad);
    const a = actionOf(rest);
    if (!a) {
      if (lead && (good.length || c.ctx)) { lead.targets.push(...good); if (c.ctx) lead.ctx = c.ctx; }
      else if (good.length) waiting.push(...good);
      else if (!c.ctx && rest.trim()) notUnderstood.push(part);
      continue;
    }
    flush();
    good = [...waiting, ...good];
    waiting = [];
    // "Red's in-ear up 2": no thing named, so the mix itself.
    if (!good.length && ctx?.console === 'mon') {
      const buses = Array.isArray(ctx.bus) ? ctx.bus : [ctx.bus];
      for (const bus of buses) {
        const r = toChanges({ label: `Bus ${bus}`, bus, self: true }, a, ctx, raw);
        items.push(...r.items);
      }
      understood.push(`${ctx.label[0].toUpperCase() + ctx.label.slice(1)} (the whole mix): ${a.mute ? 'mute' : a.unmute ? 'unmute' : a.set !== undefined ? `set to ${a.set} dB` : say(a.change)}`);
      continue;
    }
    if (!good.length) { if (!bad.length) notUnderstood.push(part); continue; }
    if ((a.mute || a.unmute) && /^(?:please |can you |could you )?(?:un-?)?mute\b/.test(part)) lead = { targets: good, a, ctx };
    else act(good, a, ctx);
  }
  flush();
  for (const t of waiting) notUnderstood.push(`${t.label}: what should happen to it?`);
  if (!items.length) return { ...help, understood, notUnderstood: notUnderstood.length ? notUnderstood : [raw.trim()] };
  if (items.length > 40) return { kind: 'unknown', understood: [], notUnderstood: ['That is more than 40 changes at once; ask for fewer.'] };
  const title = raw.trim().replace(/\s+/g, ' ').slice(0, 70);
  return { kind: 'changes', title, input: { title, changes: items }, understood, notUnderstood };
}
