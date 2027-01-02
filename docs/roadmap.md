# Sound assistant: planned features

_This file is the master copy. Update it in the same pull request as any change of plan. The Claude Doc "Sound assistant: planned features" it came from is no longer updated._

Four new features are planned for the sound assistant, in the order below. Waves is first because every piece of it already exists. None starts until the bridge has been tested at church against the real X32s. Each will be its own pull request against `main`.

**Going through the roadmap with the owner, for the new page (started 2026-12-26):** done: the common pattern (below), 1, Waves, and 2, linking (built). Next: 3, scenes with routing, 4, processing, flows, and the other open items. Each item gets a line on how it looks in Ask and its panels, and its decision.

The safety rules stay as they are unless a decision at the end of this doc changes them. The AI only proposes plans, and a person applies them with the team PIN.

## Direction: Ask at the centre

Ask becomes the main feature of the bridge, on the page and in the code. Everything else becomes a predefined flow that runs through Ask, and new flows can be added over time.

**On the page (built 2026-12-26).** Four sections in a side menu: **Ask, Status, History, Settings**. Ask opens first and is a conversation. Start up and Something wrong? (the old Troubleshoot) are folding panels above it, and Levels is on Status.

**How every feature fits the page (agreed 2026-12-26).** Each feature below follows the same pattern:

- It can be typed in Ask (with the AI, and with the simple reader where the phrase is simple). Routine things also get a button in a panel.
- Every plan appears in the conversation, with the PIN and Apply inside the reply, whether it was typed or came from a button.
- Steps that take time report back as messages in the thread as they happen (for example "Waves button pressed ✓ · SuperRack running ✓ · USB card at 48 kHz ✓ · signal on 8–16 …").

**In the code.** Ask is the engine: understand the request, look at both desks, build a plan, check it against the safety rules, show it, apply it with the PIN, read it back and keep an undo. Today Start up, Levels, Troubleshoot and Ask each build plans their own way; they would all go through this one path.

**Flows.** A flow is a saved, named recipe that runs through Ask, shown as a button. Examples:

- Sunday start up (English or Malayalam): mute and unmute the right channels, press the Stream Deck buttons
- Turn on Waves: press the Stream Deck button, check the Mac, check channels 8–16
- Each Troubleshoot problem: “someone can’t hear themselves”, “no livestream sound” and the rest
- After-service snapshot and the weekly summary

A flow can ask for what it needs first (which service, which person), then makes one plan like any typed request, under the same safety rules. Because flows are defined steps rather than free text, they give the same plan every time, with no AI needed.

**How flows get added: Ask recommends them, or a section’s Add flow button.** Flows come from Ask, not from code or a settings form. Mostly, Ask suggests them:

1. Ask notices a request worth keeping, for example one made several Sundays in a row, or a multi-step plan that applied cleanly and read back correctly.
2. After that plan is applied, Ask suggests saving it as a flow, with a name and the questions it would ask next time (for example “which person?” in place of “Joji”).
3. A person reviews the proposed flow, its steps and its button, and saves it with the team PIN. Nothing is saved without that.
4. The flow appears as a button in the panel it belongs to (Start up or Something wrong?). Running it builds a plan in the conversation the usual way, under the same safety rules.

The panels that hold flows also get an **Add flow** button, for adding one on purpose rather than waiting for a suggestion:

- Start up: a new service setup, e.g. “youth night” or “Christmas with the choir”
- Something wrong?: a new problem to check for, e.g. “the choir mics are quiet”
- Levels (on Status): a saved mix setup, e.g. “acoustic set”

The button starts a conversation in Ask with that panel already chosen. You describe the flow in plain words, Ask drafts its steps and questions, and it is reviewed and saved with the team PIN, exactly like a recommended one. The new button then appears in that section.

Flows can be renamed, changed or retired the same way, by asking.

**Decided and built 2026-12-26 (owner; simulator only so far), the first step:** the page has four sections in a side menu: **Ask, Status, History, Settings**. Ask is a conversation (plans show inside replies, with PIN and Apply). Start up and Troubleshoot keep their controls as two folding panels on the Ask page ("Start up", "Something wrong?"), and plans built there appear in the conversation. Levels moves onto Status and keeps its hands-on faders. Ask uses the desk's channel names; the stage list only says what each input is. Design: `docs/superpowers/specs/2026-12-26-ask-at-centre-design.md`.

**Flows built 2027-01-02, simulator only** (`src/flows.js`, saved in `data/flows.json`). On the page they're called buttons, under "Your buttons" in Start up, Something wrong? and Levels.

- Ask offers one once the same kind of request has been applied 3 times: the same settings on the same strips, whoever's in-ear it is and whatever the amounts. Add a button works at any time.
- A flow keeps the request, not the desk's values, so it builds a fresh plan each time, without AI, through the same rules and PIN.
- It can ask "Whose in-ear?" or "Which channel?". Other questions aren't there yet.
- Renaming and removing are buttons on the page, not something to ask for yet. A removed flow stays in the file, marked retired.
- Not yet: a flow with several plans one after another (a Stream Deck press, then changes), a saved Troubleshoot check, and moving the built-in Start up and Troubleshoot onto flows.

## 1. Turn on Waves from Ask

**Corrected 2027-01-02 (owner): the Waves button on the Stream Deck does not open SuperRack.** The 2026-12-26 decision assumed it did. **Decided the same day: the bridge opens it.** Applying Turn on Waves with SuperRack closed opens it and stops. A person checks that the Sunday session loaded, which the bridge can't see, and applies again; only then is the button pressed.

How it works on the page:

- A **Turn on Waves** button at the top of the Start up panel, always visible beside the other Stream Deck buttons. Today the Waves card only appears after ticking "Use Waves (SuperRack)" at the bottom of the who's-playing list, and the owner couldn't find it. That tick box stays, but only to decide whether the service plan includes the Waves return channels.
- Typing "turn on Waves" in Ask gives the same plan (teach the simple reader the phrase and give the AI a Waves tool).

The plan, shown in the conversation; after Apply each step reports back as a message:

1. Check SuperRack Performer is running and the Mac sees the X32 USB card at 48 kHz. If not, say what's wrong and press nothing; the plan stays so it can be applied again.
2. Press the Waves button on the Stream Deck through Companion.
3. Watch FOH channels 8–16, which come back from SuperRack, and report which have signal. Silence means Waves or the session isn't working.

**Built 2027-01-02, simulator only.** The bridge can't turn Waves off: that stays on the Stream Deck. The Mac checks run before the press (#14 ran them after).

Before that: the Mac checks, the Companion button press and the channel 8–16 signal check. New: the always-visible button, the plan with progress messages in the conversation, the phrase in the reader and the AI tool.

Check at church first:

- [ ] The bridge reports SuperRack as running when it’s open (it looks for a program named “SuperRack Performer”)
- [ ] The Waves button in Settings points at the right Stream Deck button
- [ ] With SuperRack closed, Turn on Waves opens it and presses nothing; applying again once it has loaded presses the button

One limit: the bridge can’t see which session SuperRack loaded. Leave the Sunday session loaded when closing SuperRack after a service.

## 2. Link two channels together

Saying “link channels 13 and 14” (or a pair of buses) should make a plan that links them as a stereo pair on the chosen console. Both the reader and the AI (`propose_link`) understand it. Buses aren't linked from Ask: it could merge two people's in-ear mixes.

**Decided 2026-12-26 (owner):** linking copies preamp settings, EQ, gate and compressor on these desks, and that is accepted. The plan warns, listing what will be overwritten; the bridge saves both channels first so Undo can put them back. Built 2026-12-26, simulator only; what to check at church is in the design: `docs/superpowers/specs/2026-12-26-link-channels-design.md`.

The X32 only links odd–even neighbours (1–2, 13–14, and so on), so the plan refuses other pairs and says why.

## 3. Create a scene with specific routing

Saying “create a scene with this routing for this channel, and this for that one” should set the routing, then save the result as a new scene. Today the bridge can set names, colours, mutes, faders, sends, DCAs and mute groups, and save or recall scenes.

**Built 2027-01-02, simulator only.** Ask takes patch changes (`routing` in `propose_changes`): channel sources, input blocks, user ins and outs, card, AES50 B and XLR blocks, output, aux out and P16 sources, tap points, and channels to main L/R. The plan shows where each channel and XLR output gets its signal before and after.

- Always with the tick, and refused while the service lock is on.
- The link between the desks is judged by what it carries (`linkFault` in `src/x32/routing.js`): all AES50 A blocks, the monitor desk's input blocks and user ins, and anything on FOH that feeds a link slot (its P16 9–16, for one) are refused. So is monitor channel 7.
- The scene is saved only when every routing change was allowed and every change before it read back. Undo restores the routing; the saved scene stays.
- Not offered: the record/playback switch (`routswitch`), because the bridge doesn't read the playback patch and couldn't show what it would change.

## 4. Processing in scenes (EQ, gate, compressor)

A scene could also carry each channel’s processing: “make a scene with a high-pass on the vocals” or “copy channel 3’s EQ to channel 4”. **Built 2027-01-02, simulator only**, for input channels: Ask reads and proposes preamp gain (FOH's own inputs), trim, low cut, the four EQ bands, gate and compressor, and copies EQ, low cut, gate or compressor from one channel to another (all of it, or nothing when a step is over the limit). Saving a scene in the same plan captures them. Buses, matrices and main come with "any X32 command".

**Decided 2026-12-26 (owner):** the rule against the AI changing EQ, preamp gain, gate and compressor is dropped, because the app will edit them. Still to design: the limits. The suggestion is: 48V stays off-limits for good (it can damage mics and kit), gain stays off-limits during service hours, and processing changes are shown as before/after values in the plan.

## Other open items

Smaller items from earlier work, not yet started:

- [x] Polish left from the Ask page review (2026-12-26), done 2027-01-02: the phone keyboard goes away after Send; the lock shows above the question box; a waiting fix is put away as soon as its check is clear; the header status line is only rebuilt when it changes; the phone menu has a backdrop and keeps focus; the Start up reply no longer repeats the plan's title; "Check it" loads the list once
- [x] Install-day self-test: Settings → Check everything (`src/selftest.js`), built 2027-01-02, simulator only. Both consoles (connection, settings read, lost answers, meters), the link between them, Companion, the Mac checks, the AI keys and the bridge itself. It changes nothing
- [x] Restore from snapshot: History → Go back to a snapshot (`src/restore.js`), built 2027-01-02, simulator only. Pick levels, names, EQ and dynamics, or routing. The usual limits hold, so big jumps are refused and listed. Gain, trim, 48V, mute groups, inserts and effects are never restored
- [x] Weekly team message: the weekly summary is emailed to the sound team through the church's Gmail (app password), after each Sunday's snapshot. Built 2026-12-19, tested against a fake mail server; the first real send happens at church. Set up in Settings → Weekly summary email
- [ ] Weekly pull request for the audio explorer site with that week’s changes
- [ ] Add the AI account instructions to the audio explorer site

## Long-term goal: any X32 command from Ask

One day, asking the AI for anything the X32 can do over OSC should work: every channel, bus, matrix, DCA, effect, routing and console setting. Features 1–4 are steps toward this, and each one widens what the AI may touch.

**First version built 2027-01-02, simulator only.** `src/x32/catalogue.js` lists about 3,000 more addresses with their words, scale and risk level: EQ on aux ins, effects returns, buses, matrices, main and mono; compressors on mixes; pan, polarity, delay and key filters; DCA and mute group membership; effects returns and their sends; matrix sends; output delay. An address that isn't listed is refused. They're read from the desk when asked for, not mirrored.

Still to add, because there's no list of values to trust yet: the effects racks' own settings, stage-box preamps, bus and matrix links, the automixer, talkback, oscillator, solo, the recorder, cues and snippets. Inserts stay off limits.

How it would work:

1. A catalogue of every X32 OSC address, with its meaning, range and units in plain words. The AI picks addresses from the catalogue and never makes one up; the bridge refuses any address not in it.
2. Every address gets a risk level, and the plan treats it accordingly:
   - Free: shown in the plan, applied with the PIN (levels, mutes, names)
   - Warn: the plan explains the risk in a sentence (EQ, dynamics, effects)
   - Confirm: needs an extra tick, and is refused during service hours (gain, routing, input patch)
   - Never: refused outright (48V, network and console preferences, the AES50 link to the monitor desk, monitor channel 7)
3. Each plan shows every change as before → after in plain words, and the bridge reads it all back after Apply, with undo, as today.
4. Each console’s own safety settings can still only make things stricter.

The bigger the list, the more room the AI has to misread a request, so the review before Apply matters more as this grows. It should open up one area at a time, each tested in the simulator and then at church.

## OSC commands: what the bridge covers today

Plans can change about a dozen kinds of setting, the bridge reads about twenty more, and the rest of the X32 isn’t touched yet. Routing can be changed too, apart from the link between the desks. Taken from the bridge’s safety rules (`src/safety/rules.js`) and its list of mirrored settings (`src/x32/params.js`).

### Can change now, with a plan and the PIN

| Area | OSC addresses | Who can propose it |
| --- | --- | --- |
| Channel 1–32 mute and fader | `/ch/NN/mix/on`, `/ch/NN/mix/fader` | AI, Levels, Start up, Troubleshoot |
| Channel sends to buses 1–16: on/off and level | `/ch/NN/mix/MM/on`, `/ch/NN/mix/MM/level` | AI, Levels, Troubleshoot |
| Aux in 1–8 mute and fader | `/auxin/NN/mix/on`, `/auxin/NN/mix/fader` | AI, Levels, Start up |
| Bus 1–16 mute and fader | `/bus/NN/mix/on`, `/bus/NN/mix/fader` | AI, Levels, Troubleshoot |
| DCA 1–8 mute and fader | `/dca/N/on`, `/dca/N/fader` | AI, Levels, Troubleshoot |
| Main L/R mute and fader (at most 0 dB) | `/main/st/mix/on`, `/main/st/mix/fader` | AI, Levels, Troubleshoot |
| Matrix 1–6 mute and fader | `/mtx/NN/mix/on`, `/mtx/NN/mix/fader` | AI, Levels, Troubleshoot |
| Names and colours (channels, aux ins, buses, matrices, main, DCAs) | `…/config/name`, `…/config/color` | AI |
| Scenes: recall, save, copy to a backup slot | `/load`, `/save`, `/copy` | AI, Scenes card |
| Linking two neighbouring channels (`/config/chlink/N-M`), as a step of its own | `/config/chlink`, preferences read from `/config/linkcfg` | AI |
| Mute groups 1–6 on/off | `/config/mute/N` | Troubleshoot only |
| Preamp gain on FOH's own inputs (`/headamp/000`–`031/gain`), channel trim, low cut, EQ, gate and compressor (`/ch/NN/preamp`, `/eq`, `/gate`, `/dyn`) | see `src/x32/processing.js` | AI, and the plain forms in the simple reader |
| 48V phantom power | `/headamp/NNN/phantom` | Troubleshoot only, for inputs marked as needing it |

Stream Deck buttons (load Sunday, English ears, Malayalam ears, Waves) are pressed through Companion, not OSC.

### Routing: changeable from Ask with the tick, apart from the link, channel 7, inserts and the playback switch

| Routing area | OSC addresses | What it decides |
| --- | --- | --- |
| Input patch, channels 1–32 | `/config/routing/IN/1-8` … `/25-32` | Which inputs (local, AES50 A/B, card, user) feed each block of 8 channels |
| Aux input patch | `/config/routing/IN/AUX` | What feeds aux ins 1–8 |
| Record or playback switch | `/config/routing/routswitch` | Whether channels take the live inputs or the card playback |
| Channel source | `/ch/NN/config/source` | The input each channel actually uses |
| Preamp feeding each channel | `/-ha/NN/index` | Which preamp (local or stage box) is behind channels 1–32 and aux ins |
| AES50 A and B outputs | `/config/routing/AES50A/1-8` … `/41-48`, same for `AES50B` | What goes down each AES50 link, including FOH to the monitor desk on A |
| USB card outputs | `/config/routing/CARD/1-8` … `/25-32` | What goes to the Mac mini (SuperRack) and the recording |
| Local XLR outputs | `/config/routing/OUT/1-4`, `/5-8`, `/9-12`, `/13-16` | What feeds the rear-panel outputs |
| User routing in and out | `/config/userrout/in/NN` (1–32), `/config/userrout/out/NN` (1–48) | The single signals picked for the “user” blocks above |
| Main, aux and P16 output sources | `/outputs/main/NN/src`, `/outputs/aux/NN/src`, `/outputs/p16/NN/src` | Which bus, matrix or channel feeds each output and P16 slot |
| Output tap points | `/outputs/main/NN/pos`, `/outputs/aux/NN/pos`, `/outputs/p16/NN/pos` | Whether each output is taken before or after the fader and mute |
| Send tap points | `/ch/NN/mix/MM/type` | Pre or post fader for each pair of bus sends |
| Stereo send and bus links | `/ch/NN/mix/st`, `/config/buslink/N-M` | Channel to main L/R, and which bus pairs are stereo |
| Channel inserts | `/ch/NN/insert/on`, `/ch/NN/insert/sel` | Whether an effect is inserted on a channel, and which |

Routing not read yet: output delays, the AES/EBU and recorder outputs, bus and matrix inserts, the effects racks’ sources and returns, bus-to-matrix sends and aux-in sends.

### Other settings read but not changeable

- Which DCAs and mute groups each channel belongs to
- The scene list: names, notes and which slots are used

### Not covered yet

- The eight effects racks (type and every parameter)
- Stage-box preamps, bus and matrix links
- Talkback, oscillator, solo and monitoring, the USB recorder, automixer
- Show file cues and snippets

Never: 48V from Ask, console preferences and network settings, the link between the desks, monitor channel 7, inserts.

## Decisions made 2027-01-02 (owner)

| Feature | Decision |
| --- | --- |
| Routing | Ask may propose everything, the input patch included. Always refused: the AES50 link between the desks, and monitor channel 7 (booth talkback). |
| Processing (EQ, gain, gate, compressor) | Careful limits: at most 6 dB of EQ, gain or threshold change per plan. Gain can change "a little" during the service: built as at most 3 dB, with the service tick. 48V stays off-limits. |
| Flows | Ask suggests saving a request as a flow after the same kind of request has been applied 3 times. The Add flow button is there either way. |
| Any X32 command | Everything except Never (48V, network and console preferences, the link between the desks, monitor channel 7). |
| Start up's Stream Deck buttons | Always ask first, follow the Sunday lock, and each press goes into History. |

All of it is built as a chain of pull requests, each on top of the one before, and is tested on the simulator only until it's been tried at church.

## Decisions needed

None open. The next ones come from the church test.
