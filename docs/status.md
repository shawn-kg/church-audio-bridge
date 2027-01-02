# Status

_Read this first in every session; update it in every pull request. Newest entries at the top of "Recent work"._

## Where things stand (2027-01-02)

- **The rest of the roadmap is a stack of pull requests** (simulator only; no real desk, Companion, SuperRack or hosted AI tried): #12 Start up buttons, #14 Waves, #13 processing, #15 routing, #16 any X32 command, #17 flows, #18 self-test and restore, #19 Ask page polish, #20 SuperRack checked before Waves. #21 fixes from the review of all of them, #PRNUM opening SuperRack. Don't put the bridge on the Mac mini with only part of the stack: #14 is only safe with #20, and #13 to #18 need the review fixes. Merge them in that order with merge commits, not squash, so each one's base stays in the next one's history.
- Not built: the effects racks, stage-box preamps, bus and matrix links, automixer, talkback, snippets (no trusted list of values yet), and the two audio explorer site items (another repository).

- Phases 4.0–4.6 are done: live view, Start up, Levels, Troubleshoot, Ask (simple reader plus Gemini/Groq), names, colours, scenes, one plan for both consoles, 5-hour PIN session, Muted/Unmuted wording.
- **First church test done (2026-12-19), with the real X32s.** It found the problems fixed in "Church test fixes" below; those fixes are tested against the simulator only and need trying at church again.
- The repo is public. `main` is protected by the "Protect Main" ruleset: pull request required, five CI checks required.
- **Ask uses the names on the desk** (2026-12-26, simulator only): the AI's setup lookup gives each channel's scribble-strip name first and the stage list's name only as `stage_name`; the simple reader finds channels by their desk names ("mute Alexa" after renaming ch 13). At church Ask had said the red mic was "Red" while the strip said something else.
- **The page is now four sections** (2026-12-26, simulator only): a side menu (a Menu button on phones) with **Ask, Status, History, Settings**. Ask opens first and is a conversation: every reply is a message, a plan sits inside its reply with PIN and Apply, the result and Undo come back as the next message, and the conversation survives a reload (plans don't). Start up and Something wrong? (the old Troubleshoot) are folding panels above the conversation; plans built there go into the conversation. Status has the console cards, the channel list (folded by default) and Levels with its faders. The header always shows both consoles and the lock state. Design `docs/superpowers/specs/2026-12-26-ask-at-centre-design.md`, plan `docs/superpowers/plans/2026-12-26-ask-at-centre.md`.
- **Linking two channels from Ask** (2026-12-26, simulator only): "link the keys", "unlink 17 and 18". The plan says what the desk will overwrite, from its own link preferences, and always needs the tick. Both channels are saved first and Undo puts them back (never 48V or inserts). Levels shows a linked pair once.
- **Ask knows every named strip and each channel's route to the mains** (2026-12-30, simulator only, no hosted AI tried): at church it muted the aux keys when asked for the aux inputs "Visual Comp", and said the keys didn't reach the mains when they go through a subgroup. Causes: `get_setup` listed no aux ins, buses, DCAs or matrices, and `get_channels` gave only the direct main L/R switch. Both now carry them (`main_route`), and the simple reader finds those strips by name, reads "aux 5 and 6" as aux ins, and asks when a name is on two kinds of strip.
- 182 tests pass locally on Node 22 (CI runs Node 20 and 22 on Linux, Node 22 on macOS).

## Church test fixes (2026-12-21), to try at church

What the owner saw at church on 2026-12-19, and what changed:

| Seen at church | Cause | Fix |
| --- | --- | --- |
| Gemini: error 400 "Function call is missing a thought_signature" | Gemini's thinking models sign each tool call; the bridge rebuilt the turn without the signature | The assistant turn goes back with Gemini's own parts, unchanged |
| Groq: 404 "llama-3.3-70b-versatile does not exist" | Groq retired it (2026-08-16) | Default is now `openai/gpt-oss-120b`; Gemini's is `gemini-flash-latest` |
| (both) | Models will keep being retired | On "not found"/"deprecated" the bridge lists the provider's models, picks one, retries, saves it and says so |
| "Rename ch 13 to X and ch 14 to Y" not understood by the simple reader | It read one name per request | Several renames in one sentence (`namesOf` in `src/ai/parse.js`) |
| "What's in Yellow's mix?" (an Ask example) not understood | Only the AI could answer questions | The simple reader answers it from `get_mix`; a test checks every Ask example is understood |
| A rename changed the desk but said it couldn't confirm, and the Status channel list kept the old name | **Not known for sure.** The bridge read the name back once (1.5 s) and the reply either didn't come or was the old name. The X32 doesn't report a change back to whoever made it, so the bridge's copy stayed old | Reads back up to 3 times over a few seconds, ignores padding on names, and reads unconfirmed settings again 3 s and 8 s later |
| Undo didn't work (the list still said "undone") | Same stale copy: Undo checked the bridge's copy, saw the old value, decided someone had changed it since and skipped it, then marked it undone anyway | Undo asks the desk first; it's only marked undone when nothing failed; the message says what was put back, left alone or didn't land |
| Levels showed the old name | Levels put the stage list's name ("Red") before the desk's own name | The desk's name first; the stage list only fills a blank or "Ch 13" |
| Stream Deck presses didn't work; Companion asked for a certificate | Companion's **HTTPS** server was turned on; the bridge needs only the **HTTP API** (on by default, same port as Companion's page). Also, Companion answers 204 "No control" for an empty location and the bridge took that as success | Plain errors for: no button there, HTTP API off, wrong address, https. **Test Companion** button in Settings (presses nothing). Setup guide corrected |

At church next time:
- **Start with Settings → Check everything**, and write down anything it marks Problem or Look.
- **Going back to a snapshot:** take one on History, move a spare channel's fader and mute it, then restore levels from that snapshot and check the desk. Undo.
- **Settings on mixes:** ask "what's the EQ on bus 5?", compare with the desk, then a small change and Undo. Check one pan and one delay time as well: their scales come from the protocol notes too.
- **The backup AI (Groq):** ask it a question with Gemini's key taken out. The bridge now sends about 6,000 tokens with every step, and Groq's free limit per minute may be too small for that.
- **Routing, with the speakers down and no one on stage:** "patch channel 11 to input 12", check the desk, Undo. Then try to change AES50 A from Ask and check it's refused.
- **Gain and EQ, on a spare channel first:** note channel 11's EQ and gain, ask for "EQ band 2 on channel 11 down 3 dB at 400 Hz", "low cut on channel 11 at 100 Hz" and "gain on channel 11 up 2", and check the desk shows exactly those numbers. Then Undo each. The value scales come from the published protocol notes, not from a real desk.
- **Names and routes, with the AI on and then off:** "mute Visual Comp" and "mute aux 5 and 6" should plan aux ins 5 and 6 only; "do the keys go to the mains?" (AI only) should name the subgroup. Read each plan before Apply.
- **Linking, on a spare pair first** (two channels nobody uses): note both channels' EQ and gain, link them from Ask, and check at the desk that the even channel now matches the odd one; then Undo and check both are back. Also see whether 48V, pan or names were copied. If the link is refused because a setting couldn't be read, note the address it names. Don't link real channels until this has worked.
- Rename a channel on the desk itself, then ask about it by its new name in Ask (with the AI, and with the AI off in Settings so the simple reader answers). Both should use the new name.
- Rename one channel from Ask and see it confirm, then Undo it and see the old name come back. If it still says it couldn't confirm, copy that change's file from the `undo` folder in the data folder: its `readBack` shows whether the desk answered with the old name or not at all. Also `bridge.log`.
- Settings → Companion → **Test Companion**, then press each Start up button once.
- Settings → Test on Gemini and Groq.

## Next

1. **Merge the stack** (order above), then update the Mac mini outside a service.
2. **Church test again** (owner, at church): the new page on a phone at the desk (Ask, both panels, Levels on Status, the Menu button), the fixes above, plus what wasn't reached last time:
   - moving a fader and pressing a mute on each desk shows on the page within a few seconds (the monitor desk is on Wi-Fi);
   - the bridge reports SuperRack as running when it's open (it looks for a process named "SuperRack Performer");
   - the Waves button in Settings points at the right Stream Deck button, and Turn on Waves, with SuperRack closed, opens it and presses nothing until applied again.
3. After church: fix what differs on the real desks before adding more. Then flows with several steps and moving Start up and Troubleshoot onto flows (`docs/roadmap.md`, Flows).

Also at church: set up the weekly summary email (`docs/church-setup.md`, Weekly summary email) and check the test email arrives. It has only been tested against a fake mail server.

Small things noticed: on the laptop, the "Find consoles" button in Settings sits tight against the text above it.

## Recent work

| Date | Change | Pull request / commit |
|---|---|---|
| 2027-01-02 | Turn on Waves opens SuperRack when it's closed, then waits for a person to check the session and apply again | shawn-kg/church-audio-bridge#PRNUM |
| 2027-01-02 | Fixes from the review of #12 to #20: channel ranges read as values, stored make-up gain when a compressor is switched on, stale EQ after a dropout, gain with a repatch, aux outs on the link, restoring gates and linked pairs, unanswered Stream Deck presses, button names | shawn-kg/church-audio-bridge#21 |
| 2027-01-02 | Waves: SuperRack and the USB card are checked before the button is pressed, and nothing is pressed while they aren't ready (the button doesn't open SuperRack). Aux In 5–6 "Visual Comp" confirmed as Spotify | shawn-kg/church-audio-bridge#20 |
| 2027-01-02 | Ask page polish: lock line above the question box, phone keyboard and menu, waiting fixes put away by themselves, a quieter status line for screen readers | shawn-kg/church-audio-bridge#19 |
| 2027-01-02 | Settings → Check everything (install-day self-test) and History → Go back to a snapshot (a plan, by parts, within the usual limits) | shawn-kg/church-audio-bridge#18 |
| 2027-01-02 | Flows: a request applied 3 times is offered as a button; Add a button in Start up, Something wrong? and Levels. A button builds the same plan each time, without AI, and can ask whose in-ear or which channel | shawn-kg/church-audio-bridge#17 |
| 2027-01-02 | The catalogue behind "any X32 command": EQ and compressors on mixes, pan, delay, polarity, DCA and mute group membership, effects returns, matrix sends | shawn-kg/church-audio-bridge#16 |
| 2027-01-02 | Routing from Ask, the input patch included, with the signal before and after in the plan; scenes with routing are saved only once everything read back. The link between the desks and monitor channel 7 stay refused | shawn-kg/church-audio-bridge#15 |
| 2027-01-02 | Turn on Waves from Ask or Start up: one plan, then messages on SuperRack, the USB card and channels 8–16 | shawn-kg/church-audio-bridge#14 |
| 2027-01-02 | Preamp gain, trim, low cut, EQ, gate and compressor from Ask, with the owner's limits, and copying between channels. They're also mirrored now, so EQ changes made at the desk show in History, snapshots and the weekly summary | shawn-kg/church-audio-bridge#13 |
| 2027-01-02 | Start up's Stream Deck buttons ask first (and again under the Sunday lock), say what they replace, and are logged; what the desk changes in the 10 s after a press is put down to it in History. The owner's decisions on routing, processing, flows and any X32 command recorded | shawn-kg/church-audio-bridge#12 |
| 2026-12-30 | Ask finds aux ins, buses, DCAs and matrices by their desk names, knows routes through subgroups, reads lists ("channels 13 and 15", "mute keys and bass"), and asks rather than guessing | shawn-kg/church-audio-bridge#11 |
| 2026-12-26 | Linking two channels from Ask, with a full Undo; EQ, gain, gate and compressor no longer ruled out for the AI (not editable yet) | shawn-kg/church-audio-bridge#10 |
| 2026-12-26 | Roadmap gone through for the new page as far as Waves (decided: the Stream Deck button opens SuperRack); linking's question recorded | shawn-kg/church-audio-bridge#9 |
| 2026-12-26 | The page is four sections (Ask, Status, History, Settings): Ask is a conversation with plans inside replies, Start up and Something wrong? fold above it, Levels is on Status | shawn-kg/church-audio-bridge#8 |
| 2026-12-26 | Ask uses the desk's channel names (AI setup lookup and the simple reader); design and plan for Ask as a conversation with four sections | shawn-kg/church-audio-bridge#7 |
| 2026-12-21 | Church test fixes: Gemini thought signatures, current default models and self-healing model choice, several renames and "what's in X's mix" in the simple reader, read-back retries, desk names on Levels, Companion errors and Test button | shawn-kg/church-audio-bridge#6 |
| 2026-12-19 | The installer keeps settings and history in `~/Library/Application Support/church-audio-bridge`, outside the app folder; install and update with git. CI installs, updates and uninstalls on macOS | shawn-kg/church-audio-bridge#5 |
| 2026-12-19 | `docs/` is now the master copy of the roadmap, design and church setup guide; the Claude Docs are no longer updated. The design doc lists what changed since it was written | shawn-kg/church-audio-bridge#4 |
| 2026-12-19 | Weekly summary emailed through Gmail after each Sunday's snapshot; Settings section, test button, History button | shawn-kg/church-audio-bridge#3 |
| 2026-12-18 | CLAUDE.md, this status file, the roadmap in the repo, handoff skill | shawn-kg/church-audio-bridge#2 |
| 2026-12-18 | CI: tests on Linux and macOS, house-rule checks, UI taste check; Node 20 test fix | shawn-kg/church-audio-bridge#1 |
| 2026-12-18 | Mutes worded Muted / Unmuted | dd415af |
| 2026-12-18 | Taste skill and the fixes it found (44px tap targets, compact console cards on phones) | 8767fd8 |
| 2026-12 | Phase 4.6: names, colours, scenes; one plan for both consoles; plain wording | de7bfa7 … 656d17a |

## Things learned

- Settings that only make sense together (a gate and its threshold) carry a `unit` in a plan; `checkPlan` leaves the whole unit out when part of it is refused.
- Aux In 5–6, "Visual Comp" on the desk, is the visuals computer, which plays Spotify (owner, 2027-01-02). Start up muting it when Spotify isn't ticked is right.
- Mirroring the processing adds 30 settings a channel (960 a desk), and they're read after the desk is online, so connecting is as quick as before. For the next few seconds a plan that changes EQ is refused as not read yet. The first weekly summary after this update can't compare EQ, because the older snapshot doesn't have it.
- The Start up buttons were the one way the bridge could change a desk with a single tap and no trace: the owner saw Waves go off and FX go back after renaming channels from the bridge (reported 2027-01-02, cause not confirmed). A rename only changes the live desk: loading a scene that was saved before it brings back the old names, FX and routing. History doesn't see FX settings or snippet loads, and recalling the scene that is already selected isn't reported as a scene change.

- `node --test` runs files side by side but the tests in one file in turn, and each simulated desk takes about 4 s to read. Tests with their own simulator go in a `describe(..., { concurrency: true })` (`test/link.test.js`).
- How a real X32 copies settings when linked over OSC isn't documented anywhere we found; the simulator's copy (odd onto even, by link preference) is our assumption.

- Chrome keeps layout boxes for the content of a folded `<details>`, so the taste check now asks the browser (`checkVisibility()`) whether something is drawn. The taste check runs with `NODE_PATH=$(npm root -g)` once Playwright 1.63.0 is installed globally (`npx playwright@1.63.0 install chromium`; `--with-deps` needs sudo and wasn't needed in WSL).
- The plan, result and "Recently applied" cards on the page are single shared elements that move to where they're needed (`renderPlan`). In the conversation a moved-on result leaves a copy behind; clearing the conversation first puts the cards back (`parkCards`).
- The simulator's (and an unnamed X32's) default channel name is "Ch 13"; the bridge treats blank and "Ch NN" names as no name. The simple reader only knows FOH's names; a name that exists only on the monitor desk reaches the AI (as `mon_name`) but not the reader.
- Companion's HTTP API (Settings → Protocols, on by default) answers on the same port as its web page. 200 "ok" = pressed, **204 "No control" = nothing at that location**, 403 = the API is off. Its `/style` route is a POST that changes the button, so it can't be used to check one; the Test button reads a custom variable instead. The HTTPS server is separate and not needed.
- Gemini thinking models return `thoughtSignature` on function-call parts and refuse the next turn without it. AI model names get retired every few months (Groq's `llama-3.3-70b-versatile` on 2026-08-16).

- Gmail only accepts an app password over SMTP, and only offers app passwords once 2-Step Verification is on for the account.

- Node 20's test runner doesn't expand glob patterns; `npm test` lets the shell expand `test/*.test.js`.
- Repo settings (visibility, rulesets) can't be changed from a Claude Code cloud session; the owner does those in GitHub.
- The X32 reports changes only while `/xremote` is renewed (every 8 s here); the page updates Status every 2 s and Levels about 2 s after a fader stops moving.
