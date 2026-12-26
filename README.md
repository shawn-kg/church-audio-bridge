# Church audio bridge

A small program for the church audio computer (the FOH Mac mini) that keeps a live copy of both Behringer X32 consoles and shows it on a web page. It logs every change, saves snapshots and writes a weekly summary of what changed.

Phases 1–3 are built: live view, history, guided troubleshooting, and **setups by buttons**. The page has four sections: Ask (a conversation, with Start up and Something wrong? as folding panels), Status (with Levels), History and Settings. The bridge only changes a console from plans made in Ask, Start up, Levels and Something wrong? fixes, after someone has checked the plan and entered the team PIN; everything else is read-only. The full plan is in [docs/design.md](docs/design.md). Phase 4 (asking in plain English) is being built in steps. 4.0 (groundwork) and 4.1 (the tools the assistant will use, with no AI connected yet) are done. See [docs/phase4.md](docs/phase4.md).

## What it does

- **Live status of both consoles.** The FOH X32 over the Mac mini's Ethernet and the monitor X32 over VoxNet2.4GHz Wi-Fi: connected or not, firmware, and every channel's name, source (which input and block it takes), mute, fader, and the gain and 48V of the preamp that actually feeds it. The bridge also mirrors, read-only, the input and output patch, gate and compressor on/threshold, inserts and where each send is taken from (pre or post fader).
- **Change history.** Every change made on the desk, the iPad or the Stream Deck is logged with the time, what changed, and from and to. A fader being dragged is logged once, after it settles.
- **Catches up.** Changes made while the bridge was off, or while a console wasn't answering, are found by comparing settings when it reconnects.
- **Snapshots.** A full copy of both consoles at every start, every Sunday between 1:05 and 1:15 pm, or by hand from History.
- **Weekly summary.** Compares this Sunday's snapshot with last Sunday's and lists what changed, grouped into preamp gain, sends (in-ears, wedges, P16s), mutes, faders and names. It's emailed to the team through the church's Gmail (an app password, set up in Settings) after each Sunday's snapshot, and **Email this summary now** on History sends it any time.
- **Guided troubleshooting.** Pick a problem: a channel with no sound, someone's in-ear, nothing from the speakers, the livestream, a floor wedge, or a P16. The bridge reads both consoles and their level meters in signal order and shows each step as OK, Problem or By hand, with what to do. A silent meter points to the physical checks for that channel (mic, receiver or DI, sub snake input, 48V); a live meter points to the console settings (mute, fader, DCA, subgroup, main, matrices, in-ear sends and mix masters). Meters are only requested while a check is open.
  **Check for hidden mutes** looks over both boards for things that silence a lot at once and are easy to miss: every DCA that has something assigned (mute and fader, with what it controls), mute groups that are on, and the masters (main L/R, subgroups, PA and stream matrices on FOH; in-ear and wedge mixes on the monitor X32). The other flows also check the DCAs and mute groups of each channel and bus on the way. When the scan finds something, a **Heads up** banner shows on every tab. In the Fix it list each change can be unticked, for anything muted on purpose.
  When the cause is a setting on a console (a mute, a fader or send pulled down, a DCA, main L/R, a matrix, or 48V on an input that needs it), a **Fix it** card offers the change. A pulled-down fader goes back to its last level in the history, or to 0 dB (sends: −10 dB) if there is none. Review the fix opens the same plan as Start up and Levels: team PIN, the same limits, read-back and Undo. Routing, gain, gates, inserts, cables and packs stay by hand. 48V and mute groups are only ever proposed here (48V only for inputs listed as needing it, on the preamp the patch says feeds the channel). Each channel's path (patch, preamp, signal, gate, insert, mutes, DCAs and mute groups, sends and their tap, masters, output patch) is walked by one engine, `src/diagnose/path.js`, which phase 4's AI will also use. A gate whose threshold sits above the signal, a source set to off, or an in-ear output patched to the wrong mix are reported, to fix at the desk.
  **Between the consoles:** a monitor X32 channel is followed back through its user in and the AES50 A cable to the FOH input (or the card, when Waves is on) that feeds it, and its meter is compared with the right FOH channel, so a broken link or a wrong AES50 block is told apart from a dead mic. Wedge mixes are followed the other way, from the monitor X32's output over AES50 to the FOH output that plays them.
  **Follow one channel** walks any channel on either console to main, a mix bus, a FOH matrix or a P16 channel, stage by stage.
  **P16s:** pick a whole P16 (or all of them) or one P16 channel. For one channel the bridge reads what the monitor X32 sends on it (a channel's direct out or a mix) and where it is taken from, so it only blames the channel's mute, fader or a DCA when they actually affect that P16 channel, then lists the checks on the P16 itself. For a whole P16 it checks the monitor X32 is sending anything, then the P16-D, the cables, and the aux keys P16's daisy chain through the keys P16.
- **Start up.** Press the Stream Deck's Sunday scene and ears buttons through Companion, tick what's being used (pastor's mic, vocals, keys, drums, Spotify…) and pick English or Malayalam. The bridge builds a plan from the consoles' current values: what to unmute and mute on both X32s, with a reason for each. Nothing changes until someone enters the team PIN and applies it. Each change is read back from the console to confirm it landed, logged as "bridge (approved change)", and can be undone (undo leaves alone anything changed again since). Wireless 4 is always muted and the monitor X32's channel 7 (booth talkback) is never touched.
- **Levels.** Set up any channel or mix on either board: a fader, a dB box and a mute (or send on/off) for every channel, every bus on both X32s (in-ears, wedges, P16s and the rest), the aux inputs and Main L/R. A linked pair of channels shows once too. The bridge reads each board's stereo bus links and shows a linked pair as one mix, writing only the odd bus's sends, which drive both sides. It's for setting up and fixes between songs, not live mixing: changes wait on the page until someone reviews them and enters the team PIN, then each is confirmed on the console and can be undone. Gain, 48V, routing and EQ are not offered. Levels are rounded to the steps the X32 holds (1024 for faders, 161 for sends) so the read-back matches.
- **Ask.** Ask a question or say what you want: "What's in Yellow's mix?", "In Red's ears: more keys, less bass", "Blue can't hear herself". A free hosted AI (Gemini, with Groq as the backup) looks at both consoles through the bridge's tools and answers in words, and makes a plan with Apply when something should change. It can ask a follow-up ("whose in-ear?"). It can also rename and colour strips ("rename channel 5 to Choir", "make the keys blue"), recall or save scenes, set up a new scene from a description, and link two neighbouring channels as a stereo pair ("link the keys"): the plan says what the desk will overwrite, and Undo puts both channels back. A request that covers both consoles ("recall the Sunday scenes on both desks") makes one plan with one Apply. It can't apply anything itself, and EQ, gain, 48V and routing stay on the desk. With no AI set up, no internet or both over their free limits, a simple reader handles faders, mutes, sends and the Troubleshoot checks. Settings has the keys (never sent back to the page) and a Test button for each; see `docs/phase4.md` for setting up the free accounts.
- **Scenes.** The Scenes card under Start up lists each console's scenes with Recall and Save as. A recall always needs the tick box, and Undo after it only puts back mutes, faders, sends, DCAs, names and colours. Saving over a scene backs it up to an empty slot first, and Undo copies it back. The bridge never deletes a scene.
- **Waves checks.** When Waves is ticked, the Mac mini checks that SuperRack Performer is open and the X32 USB card is connected at 48 kHz (buffer size 32 is checked by hand on screen); Turn on Waves is refused if a check fails. The input meters on channels 8–16 then show whether audio is making the round trip.
- **Safety rules.** Only mutes, faders, sends, names, colours, channel links and scene recalls and saves can be changed (and DCAs, mute groups and, from Troubleshoot, 48V); preamp gain, routing, EQ and gates can't be changed directly (linking two channels makes the desk copy them, except routing, and Undo restores them), and scenes are never deleted. Names are at most 12 characters. Faders and sends stop at +5 dB (main and matrices at 0 dB), and no level jumps up more than 10 dB at once (bringing back something that was off doesn't count). The team PIN applies every change, including DCAs, main L/R and matrices. On Sundays 9 am–1 pm the live-service lock is on: every change, and every undo, also needs a tick confirming it was checked with whoever is at the desk. The lock can be turned on or off by hand for the rest of the day with the team PIN (`POST /api/lock`). There is only one PIN, and it's entered once: it unlocks that browser for 5 hours (a fixed time from unlocking, not extended by use), shown at the top of the page with **Lock now** to end it early. Wrong PINs are limited to 5 a minute. Changing the PIN locks every other browser, and restarting the bridge locks them all. Scripts can still send `pin` with each request.
- **Settings page.** Finds the consoles on the network or takes their addresses, and sets the team PIN. Its **Safety** section, per console, can only make the bridge stricter than the built-in limits: lower fader and main limits, a smaller largest raise, channels whose 48V is never changed, and kinds of change that always need the "I've checked this" tick box.

Everything is kept on the Mac mini in `~/Library/Application Support/church-audio-bridge`, outside the app folder, so an update can't lose it: `config.json`, `history/`, `snapshots/`, `summaries/` and `undo/`. Only two things use the internet: Ask, which sends the question and console facts (never PINs) to the AI provider, and the weekly summary email, which goes through Gmail.

## Install on the Mac mini

The full first-day setup at church, with the checks against the desks, is in [`docs/church-setup.md`](docs/church-setup.md).

1. Install Node.js 20 or newer (the LTS version from [nodejs.org](https://nodejs.org)).
2. In Terminal, get the bridge. If the Mac asks to install the command line developer tools, choose **Install**, then run this again:

   ```bash
   git clone https://github.com/shawn-kg/church-audio-bridge.git ~/church-audio-bridge
   ```
3. Install it:

   ```bash
   cd ~/church-audio-bridge && ./scripts/install-macos.sh
   ```

   It starts the bridge now and every time the Mac mini logs in. (If it says "permission denied", run `bash scripts/install-macos.sh`.)
4. Open <http://localhost:8787>. Settings opens first:
   - Click **Find consoles**, then pick which one is FOH and which is the monitor, or type their addresses.
   - Set a team PIN (4 to 8 digits).
   - Optionally, enter the Companion address (usually `http://127.0.0.1:8000`) and the page/row/column of the Load Sunday Scene, English Ears, Malayalam Ears and Waves buttons (for example `1/0/2`). Without them, Start up says to press those on the Stream Deck.
   - Save. Both consoles should turn green within a few seconds.

Other devices on the church network (such as the booth iPad) can open `http://<Mac mini's address>:8787`.

To update it: `cd ~/church-audio-bridge && git pull && ./scripts/install-macos.sh`. Settings and history are kept.

To remove it: `./scripts/install-macos.sh uninstall` (the settings and history are kept).

The two console networks must use different address ranges (for example 192.168.1.x for FOH and 192.168.0.x for monitors) so the Mac mini can reach both at once.

## Try it without the consoles

```bash
npm run dev
```

This starts two simulated X32s (each moves a random fader every few seconds, and Wireless 4 is silent, as at church) and the bridge, using a separate `data-dev/` folder. Open <http://localhost:8787>.

## Tests

```bash
npm test
```

The tests run the bridge's console connection against the simulator. They check that it mirrors every setting, reads meters, reports changes, notices a console going away and catching up, never sends a value unless asked, that each troubleshooting flow finds the planted fault and offers the right console fix, that the safety rules refuse what they should, that a setup mutes and unmutes the right channels, that levels are rounded to the console's steps and only Levels-page faders can be set, and that applying needs the right PINs (and the tick box for a small fix during a service), lands on the simulator and can be undone.

## Making changes

`main` is protected: every change goes in through a pull request, and the pull request can only merge once CI passes. CI (`.github/workflows/test.yml`) runs:

| Check | What it does |
|---|---|
| `test (…)` | `npm test` on Node 20 and 22 on Linux, and Node 22 on macOS (the Mac mini). On macOS it also installs, updates and uninstalls the bridge for real |
| `checks` | no npm dependencies, no config, data or real-looking AI keys committed, `shellcheck` on the install script |
| `ui` | the taste check (`.claude/skills/taste/`): every tab at phone, iPad and laptop widths. Screenshots are saved with the run as `taste-screenshots` |

To make a change:

```bash
git switch -c my-change
```

```bash
npm test
```

Then push the branch and open a pull request against `main`.

## How it talks to the X32s

The X32 is controlled with OSC messages over UDP port 10023, the same way Companion and Mixing Station do it, so all three can be connected at once. When reading, the bridge only sends:

- `/xinfo`: asks the console who it is (also used as a heartbeat)
- `/xremote`: asks the console to report changes for the next 10 seconds (renewed every 8)
- a setting's address with no value, which asks for its current value
- `/meters` with the name of a meter bank (`/meters/1` for the 32 input channels, `/meters/2` for buses, matrices and main L/R), only while someone is troubleshooting

None of these change anything on a console. Changes are only sent by `src/safety/apply.js`, for an applied Start up or Levels plan or an undo, and each one is a setting's address with a value (`/ch/13/mix/on ,i 0`), followed by a query to confirm it.

The addresses, meter format and value conversions (fader law, preamp gain) follow the *Unofficial X32/M32 OSC Remote Protocol* by Patrick-Gilles Maillot (v4.02). They still need checking against the real consoles the first time the bridge runs at church: compare a few faders, gains and meters on the page with the desks, then try a small Start up (one channel) outside a service and undo it. The Companion button presses use Companion 3's HTTP API (`POST /api/location/<page>/<row>/<column>/press`), which also needs a first check there.

## Project layout

| Path | What |
| --- | --- |
| `src/main.js` | Starts everything |
| `src/x32/client.js` | One connection per console (reads, and writes only for apply.js) |
| `src/x32/params.js` | Which settings are mirrored, and how they're described |
| `src/x32/law.js` | Fader and gain conversions |
| `src/x32/discover.js` | Finds consoles on the network |
| `src/x32/meters.js` | Meter banks and decoding |
| `src/troubleshoot.js` | The guided troubleshooting flows |
| `src/ai/providers.js` | The hosted AI (Groq, Gemini) behind one small interface |
| `src/ai/agent.js` | The agent loop: question, tool calls, answer, with step, call and time limits |
| `src/ai/parse.js` | The fallback parser: plain English to `propose_changes`, a scene, or a Troubleshoot check |
| `src/ai/tools.js` | Phase 4 tools for the assistant: reads, and `propose_changes` and `propose_scene`, which only build a plan |
| `src/scenes.js` | Scene lists, and the recall, save and backup steps for a plan |
| `src/diagnose/path.js` | The signal-path engine: one channel from input to mix, stage by stage |
| `src/x32/patch.js` | Reading the patch: sources, blocks, user routing, AES50, preamps, outputs, send and output taps |
| `sim/church.js` | The church's patch from the Sunday scenes, for the simulator and tests |
| `src/setups.js` | Builds a Start up plan from what was ticked |
| `src/levels.js` | The Levels page: every mix on both boards (stereo pairs once), and level plans |
| `src/safety/rules.js` | What may be changed, the limits, and when the tick box is needed |
| `src/safety/limits.js` | The per-console safety settings, clamped to the built-in ceilings |
| `src/safety/apply.js` | Writes an approved plan (scene steps as /save, /load, /copy), confirms it, keeps the undo record |
| `src/companion.js` | Presses Stream Deck buttons through Companion |
| `src/mac.js` | Mac mini checks for Waves (SuperRack, USB card, sample rate) |
| `src/knowledge/setup.js` | What feeds each channel and in-ear mix, from the church-audio-explorer site |
| `src/history.js` | Change log, snapshots, weekly summary |
| `src/schedule.js` | The Sunday after-service snapshot |
| `src/server.js` | Web server and JSON API |
| `src/config.js` | Settings and PINs (stored as salted hashes) |
| `web/` | The status page |
| `.claude/skills/taste/` | UI taste check: screenshots every tab at phone, iPad and laptop widths and flags small tap targets, sideways scrolling, low contrast and missing labels (`node .claude/skills/taste/check.cjs`) |
| `sim/x32-sim.js` | X32 simulator |
| `docs/design.md` | The design document |
| `docs/phase4.md` | Phase 4 plan and decisions |

No packages to install: it uses only what comes with Node.js.
