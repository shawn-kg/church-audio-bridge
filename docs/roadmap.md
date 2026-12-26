# Sound assistant: planned features

_This file is the master copy. Update it in the same pull request as any change of plan. The Claude Doc "Sound assistant: planned features" it came from is no longer updated._

Four new features are planned for the sound assistant, in the order below. Waves is first because every piece of it already exists. None starts until the bridge has been tested at church against the real X32s. Each will be its own pull request against `main`.

The safety rules stay as they are unless a decision at the end of this doc changes them. The AI only proposes plans, and a person applies them with the team PIN.

## Direction: Ask at the centre

Ask becomes the main feature of the bridge, on the page and in the code. Everything else becomes a predefined flow that runs through Ask, and new flows can be added over time.

**On the page.** Ask sits at the top of the first screen, the first thing anyone sees. Status, Start up, Levels, Troubleshoot, History and Settings sit below it as sections, not as equal tabs.

**In the code.** Ask is the engine: understand the request, look at both desks, build a plan, check it against the safety rules, show it, apply it with the PIN, read it back and keep an undo. Today Start up, Levels, Troubleshoot and Ask each build plans their own way; they would all go through this one path.

**Flows.** A flow is a saved, named recipe that runs through Ask, shown as a button. Examples:

- Sunday start up (English or Malayalam): mute and unmute the right channels, press the Stream Deck buttons
- Turn on Waves: open SuperRack, check the Mac, press the button, check channels 8–16
- Each Troubleshoot problem: “someone can’t hear themselves”, “no livestream sound” and the rest
- After-service snapshot and the weekly summary

A flow can ask for what it needs first (which service, which person), then makes one plan like any typed request, under the same safety rules. Because flows are defined steps rather than free text, they give the same plan every time, with no AI needed.

**How flows get added: Ask recommends them, or a section’s Add flow button.** Flows come from Ask, not from code or a settings form. Mostly, Ask suggests them:

1. Ask notices a request worth keeping, for example one made several Sundays in a row, or a multi-step plan that applied cleanly and read back correctly.
2. After that plan is applied, Ask suggests saving it as a flow, with a name and the questions it would ask next time (for example “which person?” in place of “Joji”).
3. A person reviews the proposed flow, its steps and its button, and saves it with the team PIN. Nothing is saved without that.
4. The flow appears as a button under Ask. Running it builds a plan the usual way, under the same safety rules.

Sections that hold flows also get an **Add flow** button, for adding one on purpose rather than waiting for a suggestion:

- Start up: a new service setup, e.g. “youth night” or “Christmas with the choir”
- Troubleshoot: a new problem to check for, e.g. “the choir mics are quiet”
- Levels: a saved mix setup, e.g. “acoustic set”

The button opens Ask with that section already chosen. You describe the flow in plain words, Ask drafts its steps and questions, and it is reviewed and saved with the team PIN, exactly like a recommended one. The new button then appears in that section.

Flows can be renamed, changed or retired the same way, by asking.

**Decided and built 2026-12-26 (owner; simulator only so far), the first step:** the page has four sections in a side menu: **Ask, Status, History, Settings**. Ask is a conversation (plans show inside replies, with PIN and Apply). Start up and Troubleshoot keep their controls as two folding panels on the Ask page ("Start up", "Something wrong?"), and plans built there appear in the conversation. Levels moves onto Status and keeps its hands-on faders. Ask uses the desk's channel names; the stage list only says what each input is. Design: `docs/superpowers/specs/2026-12-26-ask-at-centre-design.md`.

Open questions:

- When should Ask recommend a flow: after a request repeats a set number of times, after any multi-step plan, or only when asked?
- Does Ask stay usable without an AI key, using the simple reader plus flows?

## 1. Turn on Waves from Ask

Typing “turn on Waves” in Ask should make a plan that, once applied with the PIN, brings Waves up and proves it works. Today Ask doesn’t understand the phrase; only the Start up tab can turn Waves on.

The plan’s steps:

1. If SuperRack Performer isn’t running, open it and wait for it to start. SuperRack reopens the last session on its own, so the bridge doesn’t pick a session.
2. Check that the Mac sees the X32 USB card at 48 kHz. If not, stop and say what to fix.
3. Press the Waves button on the Stream Deck through Companion.
4. Watch FOH channels 8–16, which come back from SuperRack, and report which have signal. Silence means Waves or the session isn’t working.

New work: open SuperRack if it isn’t running (Start up currently refuses instead); teach the simple reader and the AI the phrase; give the AI a Waves tool that builds this plan.

Already built: the Mac checks, the Companion button press and the channel 8–16 signal check.

Check at church first:

- [ ] The bridge reports SuperRack as running when it’s open (it looks for a program named “SuperRack Performer”)
- [ ] The Waves button in Settings points at the right Stream Deck button
- [ ] Whether that Stream Deck button opens SuperRack itself

One limit: the bridge can’t see which session SuperRack loaded. Leave the Sunday session loaded when closing SuperRack after a service.

## 2. Link two channels together

Saying “link channels 13 and 14” (or a pair of buses) should make a plan that links them as a stereo pair on the chosen console. Today the reader doesn’t understand it, and the AI has no linking tool.

The X32 only links odd–even neighbours (1–2, 13–14, and so on), so the plan must refuse other pairs and say why.

The safety question: when a pair is linked, the X32 copies settings from one channel to the other. Depending on the desk’s link settings, that can include EQ, gate and compressor, which the AI is never allowed to change. The plan has to show exactly what the link will copy before Apply, and either:

- allow linking only when the copy touches level, mute and sends, or
- allow it with a clear warning listing the processing it will copy.

Unlinking needs the same care, and undo has to restore both channels as they were.

## 3. Create a scene with specific routing

Saying “create a scene with this routing for this channel, and this for that one” should set the routing, then save the result as a new scene. Today the bridge can set names, colours, mutes, faders, sends, DCAs and mute groups, and save or recall scenes. It can’t set routing.

Routing is the riskiest thing to hand the AI. A wrong input patch or output can silence the room, the livestream or the monitor desk, which is fed from FOH over AES50 A. Before building this, decide how far it may go. Options, safest first:

1. Sends and bus assignments only (what feeds which mix), plus the order of taps (pre/post fader).
2. Also outputs: which bus goes to which output or P16 slot.
3. Also the input patch: which socket feeds which channel.

Whatever is allowed, the plan should show the signal path before and after for each channel touched, refuse changes to the AES50 link to the monitor desk and to monitor channel 7 (booth talkback), and save the scene only after the readback confirms every change landed. Undo restores the routing; the saved scene stays, since scenes are never deleted.

## 4. Processing in scenes (EQ, gate, compressor)

A scene could also carry each channel’s processing: “make a scene with a high-pass on the vocals” or “copy channel 3’s EQ to channel 4”. Today EQ, gain, 48V, gate, compressor and inserts are never changed by the AI. They’re set at the desk, and saving a scene there captures them.

This is the biggest change to the safety rules, so it comes last and only if wanted. If it goes ahead, the suggestion is: 48V stays off-limits for good (it can damage mics and kit), gain stays off-limits during service hours, and processing changes are shown as before/after values in the plan.

## Other open items

Smaller items from earlier work, not yet started:

- [ ] Install-day self-test: one button that checks both consoles, Companion, the Mac and the AI keys, and reports what’s wrong
- [ ] Restore from snapshot: put a console back to an after-service snapshot, as a plan
- [x] Weekly team message: the weekly summary is emailed to the sound team through the church's Gmail (app password), after each Sunday's snapshot. Built 2026-12-19, tested against a fake mail server; the first real send happens at church. Set up in Settings → Weekly summary email
- [ ] Weekly pull request for the audio explorer site with that week’s changes
- [ ] Add the AI account instructions to the audio explorer site

## Long-term goal: any X32 command from Ask

One day, asking the AI for anything the X32 can do over OSC should work: every channel, bus, matrix, DCA, effect, routing and console setting. Features 1–4 are steps toward this, and each one widens what the AI may touch.

Today the bridge reads about 2,700 settings on FOH and 2,500 on the monitor desk, but the AI can only change a short list of them (mutes, levels, sends, names, colours, scenes).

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

Plans can change about a dozen kinds of setting, the bridge reads about twenty more, and the rest of the X32 isn’t touched yet. Routing is read in full but can’t be changed. Taken from the bridge’s safety rules (`src/safety/rules.js`) and its list of mirrored settings (`src/x32/params.js`).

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
| Mute groups 1–6 on/off | `/config/mute/N` | Troubleshoot only |
| 48V phantom power | `/headamp/NNN/phantom` | Troubleshoot only, for inputs marked as needing it |

Stream Deck buttons (load Sunday, English ears, Malayalam ears, Waves) are pressed through Companion, not OSC.

### Routing: read in full, can’t be changed yet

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

- Preamp gain and channel trim
- Gate and compressor on/off and threshold
- Which DCAs and mute groups each channel belongs to
- The scene list: names, notes and which slots are used

### Not read at all yet

- EQ on every channel, bus, matrix and main, and the high-pass filter
- Gate and compressor settings beyond on/off and threshold
- Pan and balance, and sends to the mono/centre bus
- Channel stereo links (`/config/chlink`)
- The eight effects racks (type and every parameter)
- Changing DCA and mute-group membership
- Talkback, oscillator, solo and monitoring, the USB recorder, automixer
- Show file cues and snippets, console preferences and network settings

## Decisions needed

| Feature | Decision | Options |
| --- | --- | --- |
| Ask at the centre | When does Ask recommend saving a request as a flow? (Flows are added by Ask’s recommendation or a section’s Add flow button, and saved with the PIN.) | After a request repeats (e.g. 3 times) · after any multi-step plan that applied cleanly · only when someone asks |
| Waves from Ask | Should the Stream Deck button or the bridge open SuperRack? | Bridge opens it, then presses the button · the button does it all |
| Linking channels | What may a link copy? | Level, mute and sends only · anything, with a warning listing the processing copied |
| Scenes with routing | How far may the AI change routing? | Sends and bus assignments · plus outputs and P16 slots · plus the input patch |
| Processing in scenes | Allow it at all? | No · EQ, gate and compressor only, never 48V |
| Any X32 command | Which risk level does each area get, and what is never allowed? | Start from the four levels above and adjust per area |
