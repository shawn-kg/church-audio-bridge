# Sound assistant: design doc

Written Dec 16, 2026, before the bridge was built. This file is the master copy; the Claude Doc "Sound assistant: design doc" it came from is no longer updated.

## What changed since this was written

The sections below are the original design. Where they disagree with this table, the table is right. `docs/phase4.md` describes Ask as built, and the README lists the code.

| Original design | As built (December 2026) |
| --- | --- |
| Claude answers typed requests, through a paid Claude Console account | Google Gemini, with Groq as backup, both on free keys. Without a key, the simple reader answers |
| The AI conversation runs as a Managed Agent, or on the bridge | It runs on the bridge (`src/ai/agent.js`) |
| The AI key is in the Mac's keychain | Keys are in `config.json` in the bridge's data folder, readable only by the Mac mini's user |
| A team PIN and an audio-team override PIN | One team PIN for everything. It unlocks a browser for 5 hours from when it's entered |
| Main L/R, matrices, DCAs and scenes are refused during a service without the override PIN | During the Sunday lock (9 am–1 pm), every change and undo needs the extra confirmation tick |
| Gain and 48V can be changed after asking twice | Gain is never changed. 48V is offered only by Troubleshoot, for inputs marked as needing it |
| Channels are never renamed | Names and colours can be changed (phase 4.6) |
| The page and the bridge talk over a WebSocket | Plain HTTP requests, with live updates as server-sent events |
| Modules live in `bridge/` | They live in `src/`, `web/` and `sim/` |
| A private repository with releases | A public repository, cloned and updated with git |
| The weekly summary is written by Claude | A plain list of changes, with no AI, emailed to the team |
| A chat page with a History tab | Four sections in a side menu: Ask (a conversation, with Start up and Something wrong? as folding panels), Status (with Levels), History, Settings (2026-12-26) |

## Summary

The sound assistant lets anyone on the team type what they need (“set up for Wednesday night: pastor mic, keys, two singers”) or what is wrong (“Blue’s in-ear is silent”). It then sets up both X32s or walks through the fix.

It needs both a backend and a front end:

- **Backend:** a small app on the audio computer in the FOH booth, called the bridge here. That computer is already on both networks: Ethernet to the FOH X32 and VoxNet2.4GHz Wi-Fi to the monitor X32. The bridge talks to both consoles, holds the Claude API key, and enforces the safety rules.
- **Front end:** a chat page served by the bridge itself, opened on the audio computer or the booth iPad. The public GitHub Pages site stays a learning site and links to it.

The public website cannot do this on its own. Browsers cannot send the network messages the X32 listens for, and a public page cannot reach devices on the church network.

Every change is shown as a plan first and applied only after a person taps **Apply**. A backup is saved first so one tap undoes it.

## What it can do

It has two jobs: setting up the consoles for a meeting, and finding out why something isn’t working.

| Someone types | The assistant |
| --- | --- |
| Set up for Wednesday night: pastor mic, keys, Red and Green singing | Starts from the Sunday scene, unmutes the pastor mic, keys and the two vocals, mutes everything else, sets their in-ear sends. Shows the list of changes, then applies it on **Apply**. |
| Practice tonight, English set, Waves on | Loads the Sunday scene and English Ears, turns on the Waves routing, and lists what to line-check. |
| Saturday meeting, just two wireless mics and Spotify | Unmutes Wireless 1–2 and Aux In 5–6 (Spotify), and mutes the band and drums. |
| Blue says she can’t hear herself | Checks Blue’s in-ear bus on the monitor X32, her own channel’s send into it and the output to her transmitter. Then says what it found, or which physical check to make (pack on, channel matches). |
| Channel 23 has no signal | Reads the channel’s meter. Nothing on the meter means the problem is before the console (bass, DI, sub snake, main snake), so it lists those checks in order. Signal on the meter means it checks the mute, fader, DCA and subgroup. |
| Bring the vocals up a bit in Red’s ears | Raises the vocal sends into Red’s mix by a few dB, within limits, after confirmation. |

It explains its answers in the same plain terms as the rest of the site, and links to the matching stop on the stage map or strip in the mixer view.

## Architecture

A small bridge app on the audio computer sits between the chat page, Claude and the two consoles; nothing else can change a console.

![Only the bridge on the audio computer talks to the consoles](images/architecture.png)

The public website keeps teaching and links to the chat page; it never controls the consoles.

**Why the public site can’t do it.** The X32s are controlled with OSC messages over UDP on port 10023. Web pages cannot send UDP, and a public HTTPS page cannot reach devices on the church network. So something on the church network has to do the talking, and the audio computer is already on both console networks.

**Bridge (backend).** A Node.js app, the same language as the site. It:

- talks to both X32s, reading their state and meters and sending approved changes
- runs the safety rules, backups, undo and the log
- sends requests to Claude with the setup knowledge and a fixed list of console tools
- serves the chat page on the church network, protected by a PIN
- can press Companion buttons where a Stream Deck action already exists (Load Sunday Scene, ears scenes)

**Chat page (front end).** One page in the same style as the site, served by the bridge: a chat box, the proposed changes with **Apply** and **Undo**, and a status strip for both consoles. It works on the audio computer and the booth iPad.

**Claude.** Two ways to run the conversation:

| Option | How it works | Trade-offs |
| --- | --- | --- |
| Managed Agent (recommended) | Anthropic runs the agent loop; Claude asks for console tools and the bridge answers each one locally | In beta; session time billed on top of tokens; conversation history kept until deleted |
| Loop on the bridge | The bridge runs the conversation itself with the Messages API | More code for us to own; no session-time charge |

Either way, the console tools run only on the bridge, so the safety rules hold in both.

## How the code works

The bridge is split into five main modules, plus a small Mac module for the Waves checks (see Getting the Mac mini ready for Waves). Only one, the console link, sends anything to the X32s, and only after the rules module has checked a plan a person approved.

![Every console change passes the rules module before the console link](images/modules.png)

| Module | Folder | Job |
| --- | --- | --- |
| server | `bridge/server/` | Serves the chat page, checks the PIN, runs the WebSocket |
| assistant | `bridge/assistant/` | Runs the Claude conversation, describes the tools, builds the system prompt from the site files |
| plans and rules | `bridge/safety/` | Turns proposed changes into a plan, refuses anything outside the allowed list or limits, enforces the live-service lock |
| backup and log | `bridge/safety/` | Saves old values before applying, keeps undo records, writes the change log |
| console link | `bridge/x32/` | One OSC connection per console: keeps a live copy, reads meters, sends approved changes and reads them back |
| chat page | `bridge/web/` | The front end, reusing the site’s CSS |
| simulator | `bridge/sim/` | A fake X32 for tests, so every command is tried without the real desks |

The bridge can also press Companion buttons over Companion’s local HTTP connection for actions the Stream Deck already has, such as Load Sunday Scene.

### Talking to the X32s

The bridge speaks to each X32 with OSC messages over UDP on port 10023, the same protocol Companion and Mixing Station use. That means the bridge, Companion and the iPad can all be connected at once.

It keeps one connection per console:

- **FOH X32** through the computer’s Ethernet port.
- **Monitor X32** through its Wi-Fi on VoxNet2.4GHz.

Each connection is the same code with a different address. This works only if the two networks use different address ranges (see Open questions).

**Keeping a live copy of each console.** On connect, the bridge reads every setting it cares about and keeps a copy in memory. It sends `/xremote` every few seconds; while that holds, the console reports every change made anywhere (a fader moved on the desk, a Stream Deck button, the iPad). So the bridge’s copy, and the status strip on the chat page, always match the desk.

**Meters.** The bridge subscribes to the console’s meter feed (renewed every few seconds) only while someone is troubleshooting. It turns the raw values into dB per channel, bus and output.

**Addresses used.** A name table built from the site’s data turns names into addresses, so “Red” becomes channel 13. Fader values are converted between dB and the X32’s 0–1 scale with the same fader law the mixer view already draws.

| What | OSC address (example) | Value |
| --- | --- | --- |
| Channel on or muted | `/ch/13/mix/on` | 1 = on, 0 = muted |
| Channel fader | `/ch/13/mix/fader` | 0–1 (fader law) |
| Send to a bus | `/ch/13/mix/05/level` | 0–1 |
| Bus master | `/bus/05/mix/fader`, `/bus/05/mix/on` | 0–1, 1/0 |
| DCA | `/dca/1/fader`, `/dca/1/on` | 0–1, 1/0 |
| Main and matrix | `/main/st/mix/fader`, `/mtx/03/mix/fader` | 0–1 |
| Preamp gain and 48V | `/headamp/012/gain`, `/headamp/012/phantom` | dB, 1/0 |
| Recall a scene | `/-action/goscene` | scene number |

The exact addresses and value ranges are checked against the X32 OSC reference and the simulator in phase 1, before anything is sent to the real consoles.

**Backups and undo.** Before applying a plan, the bridge records the current value of every setting the plan touches. It applies the changes, reads each one back to confirm it landed, and stores the old values as an undo record. **Undo** writes those values back. Only touched settings change, so anything moved on the desk in the meantime is left alone.

### Getting the Mac mini ready for Waves

Before any plan that turns Waves on, the bridge checks the Mac mini first. The console routing only works if SuperRack Performer is running on the X-Live card at 48 kHz with a 32-sample buffer.

The plan shows these checks as a short checklist above the console changes. **Apply** stays off until each check passes, or until the person confirms the ones only they can see on screen.

| Check | How the bridge checks | If it fails |
| --- | --- | --- |
| SuperRack Performer is open | Looks for its running app on the Mac | Opens it, waits for it to load, and checks again |
| The latest session is loaded | Compares the open session with the expected one (how SuperRack shows this is to confirm in phase 1) | Asks the person to open the latest session |
| The X-Live card is connected | Asks macOS’s audio system which audio devices are present | Says to check the USB cable from the X32’s card |
| Sample rate is 48 kHz | Reads the X-Live device’s sample rate from macOS | Proposes setting it to 48 kHz, as part of the plan |
| Buffer size is 32 | Reads SuperRack’s saved settings if it can; otherwise the person confirms Setup → Buffer Size on screen | Shows the step to change it |
| SuperRack hears the X-Live inputs | After the Waves routing is applied, reads the meters on channels 8–16, which come back from SuperRack | Silent meters mean the Waves path is broken, so it offers Undo to go back to the X32’s own processing |

The last check is the real proof: if channels 8–16 show signal after the switch, audio is making the round trip through SuperRack.

In code this is one more module, `bridge/mac/`, with small helpers that call macOS’s own tools: the app list, the audio system for devices and sample rate, and opening SuperRack. Claude gets one more read tool, `get_mac_status`, so it can explain what’s not ready. Turning Waves on itself stays an approved plan: the bridge can press Companion’s existing **Waves** button, or send the same routing changes.

### Installing and starting up

The bridge is a download for the church computer from the private repository’s releases. Each time it starts, it confirms it can reach each console before anything else turns on.

**Install, once:**

1. Download the latest release from the private repository and run the installer. It sets the bridge to start by itself when the computer logs in.
2. A setup page opens in the browser. It asks for the two console addresses, or finds the X32s on each network by itself, and shows each one’s name and firmware to pick FOH and monitor.
3. Set the team PIN and the audio-team override PIN.
4. Sign in the church’s Claude account; the key is stored in the Mac’s keychain, never in a file.

**Start-up checks, every launch:**

| Check | How | Until it passes |
| --- | --- | --- |
| FOH X32 answers | Asks the console for its info over Ethernet and checks it’s the X32 picked at setup | No console changes; status shows FOH offline |
| Monitor X32 answers | The same over VoxNet2.4GHz Wi-Fi | No monitor changes; in-ear troubleshooting limited |
| Live updates flow | Starts `/xremote` and confirms the console reports a change back | Status shows stale data |
| Claude reachable | One small test request | The typed assistant is off; status, Companion’s buttons and Undo still work |
| Mac ready for Waves | The Mac checks above | Waves plans wait for the checklist |

The chat page opens on a start-up screen with each check green or red, and what to do for any red one (“Join VoxNet2.4GHz”, “Is the monitor X32 on?”). After start-up the bridge keeps checking every few seconds. If a console drops off, its part of the page greys out and Apply is disabled for it until it’s back.

**Updates:** a new release is downloaded the same way. The bridge shows when one is available but never updates itself during a service.

### Front end to backend

The chat page and the bridge talk over one WebSocket, so the assistant’s replies, the proposed changes and the console status all arrive live without refreshing. A few plain HTTP routes handle signing in and loading the page.

| Route | Purpose |
| --- | --- |
| `GET /` | The chat page (HTML, CSS, JS in the site’s style) |
| `POST /api/login` | Checks the team PIN (to apply) or the audio-team override PIN (to unlock service-time changes) and sets a session cookie |
| `GET /ws` | Opens the WebSocket (needs the session cookie) |
| `GET /api/log` | The change log, for review |

Messages over the WebSocket are small JSON objects with a `type`:

| Direction | `type` | Carries |
| --- | --- | --- |
| Page → bridge | `chat` | The typed request |
| Page → bridge | `apply` | The plan id the person approved |
| Page → bridge | `undo` | The change id to roll back |
| Page → bridge | `lock` | Live-service lock on or off |
| Bridge → page | `reply` | The assistant’s text, streamed as it is written |
| Bridge → page | `plan` | Proposed changes: console, what, from, to, why; refused items with the rule that refused them |
| Bridge → page | `applied` | Each change with its read-back result, and the undo id |
| Bridge → page | `status` | Connection state of both consoles, the lock, and meters while troubleshooting |
| Bridge → page | `error` | A console offline, Claude unreachable, a change that didn’t land |

The page holds no secrets and never talks to Claude or the consoles directly. Everything goes through the bridge, which is what makes the PIN, the rules and the log impossible to skip.

### Claude’s tools

Claude can read the consoles and propose changes, but it has no tool that applies anything: only a person’s tap on **Apply** does that. So nothing Claude says or gets wrong can change a console by itself.

| Tool | Kind | What it does |
| --- | --- | --- |
| `get_status` | Read | Both consoles connected? Lock on? Which scene and ears snapshot are loaded |
| `get_channels` | Read | Name, mute, fader, gain, 48V and DCA for chosen channels on either console |
| `get_mix` | Read | Every send into one bus (an in-ear, a wedge, a P16 bus) and the bus master |
| `get_routing` | Read | Subgroups, main and matrix feeds, outputs, User In and AES50 patch |
| `get_meters` | Read | Current levels in dB for chosen channels, buses and outputs |
| `get_setup` | Read | The site’s knowledge: stage map, input list, sub snakes, checklists, troubleshooting |
| `get_history` | Read | Recent changes and weekly summaries from the history |
| `propose_changes` | Propose | A list of changes, each with console, target, setting, new value and reason. The bridge checks them against the rules and shows the result as a plan |

Tools are described to Claude with strict input schemas, so every change arrives in one fixed shape: for example `{console: "mon", target: "bus/05", setting: "send", from: "ch/13", value_db: -5, reason: "Red can't hear herself"}`.

The system prompt is built from the site’s own files (`data.js`, `scenes.js`, `guide-data.js`) plus the safety rules in plain words. When the site is updated, the assistant learns the change too.

**Model and settings:** Claude Opus 5.5 with adaptive thinking, replies streamed to the page, and the setup knowledge cached between requests to keep the cost down.

### One request from start to finish

A request goes through Claude for the thinking, but every console change waits for a person’s **Apply**, and the bridge checks the result on the desk.

![Nothing reaches the consoles until a person taps Apply](images/request-sequence.png)

Claude’s reads come from the bridge’s live copy of each console, so asking questions sends nothing to the X32s. A troubleshooting request follows the same path but stops at the reads and an explanation: no plan, no Apply.

## Safety rules

The assistant never changes a console on its own: it proposes, a person approves, and the bridge checks every change against fixed rules before it goes out.

1. **Propose, then apply.** Every request ends in a list of changes (“Unmute ch 8 Wireless 1, fader to 0 dB”). Nothing reaches the consoles until someone taps **Apply**.
2. **Backup first, one-tap undo.** Before applying, the bridge saves both consoles’ current state. **Undo** puts it back exactly.
3. **The bridge enforces the rules, not Claude.** The assistant can only ask for actions on an allowed list. The bridge refuses anything outside it, even if asked.
4. **Live-service lock.** During a service the assistant can troubleshoot and make small fixes (a mute, a fader, an in-ear send), each with a second confirmation. Changes to the main mix, matrices, DCAs and scenes are refused unless someone enters the audio team’s override PIN.
5. **Read-only by default for troubleshooting.** Looking at meters, mutes and routing never changes anything.
6. **Log.** Every request, plan, approval and change is written to a log on the audio computer.

| Area | Allowed | Asks twice first | Never |
| --- | --- | --- | --- |
| Channels | Mute, fader, pan, in-ear and P16 sends | Preamp gain, phantom power | Delete or rename |
| Buses and DCAs | Mute, fader | Main and matrix faders | Bus routing |
| Scenes | Recall a scene or ears snapshot | Save over the Sunday scene or an ears scene | Delete scenes |
| Routing | Read only | — | User In / User Out, AES50, outputs, card |
| Limits | Faders up to +5 dB, sends up to +5 dB | Main fader above 0 dB | Steps over 10 dB at once |

Gain and phantom ask twice because a wrong change can cause feedback or a loud pop through the PA.

## Setting up from a request

There are no fixed presets: the person says what they’re starting up, and the assistant builds the setup from the Sunday scene each time.

1. Loads the Sunday scene and the ears snapshot that fits (English or Malayalam) by pressing Companion’s existing buttons.
2. Unmutes what was asked for and mutes everything else, by name: “keys” means channels 17–18, “Red” means channel 13.
3. Turns Waves on or off as asked, after the Mac mini checks.
4. Lists anything to do by hand, such as handing out mics or powering on the amps.

It knows every channel by name from the site’s own data (stage map, input list, scene files). Because each setup starts from the Sunday scene, it never inherits leftovers from the last meeting.

## Troubleshooting

The assistant finds problems by following the signal the way the stage map does, and the console meters tell it which half of the chain to look at.

![The meter tells it whether to check cables or console settings](images/troubleshooting.png)

When the meter shows signal, the problem is in the console settings. The assistant can see it there and propose the fix. When the meter is silent, the problem is in something physical. The assistant can only guide the checks, in signal order, with links to each stop on the stage map.

In-ear problems follow the same chain on the monitor X32:

1. **The channel arrives.** Its meter on the monitor X32 moves (it comes from FOH over AES50).
2. **It is sent to the right mix.** Its send into that singer’s bus is up and not muted.
3. **The mix is up.** The bus master is up and not muted, and the right ears snapshot is loaded.
4. **The mix leaves the console.** The bus goes to the right output, for example output 1 for Red.
5. **The pack receives it.** Checked by hand: the pack is on and charged, and the transmitter and pack are on the same channel.

The assistant also uses the Troubleshoot list from the checklists, so its answers match what the team already uses.

## Change history and weekly summary

The bridge records every change to both consoles, whoever made it, and writes a plain-language summary of what changed each week.

**Every change, as it happens.** The live copy already hears about every change: from the desk, the iPad, the Stream Deck or the assistant. Each one goes into a history file on the Mac mini with the time, the console, what changed, from and to, and where it came from. The source is either “assistant” (with the request and who applied it) or “desk, iPad or Stream Deck”; the X32 doesn’t say which of those three.

**Snapshots.** The bridge saves a full copy of both consoles’ settings:

- every time it starts
- before and after every applied plan
- after each Sunday service, between 1:05 and 1:15 pm, or whenever someone taps Take snapshot

Changes made while the Mac mini was off still show up, because the next start-up snapshot is compared with the last one.

**Weekly summary.** Each week the bridge compares this week’s after-service snapshot with last week’s and asks Claude to summarise the differences, grouped by what matters to the team:

- gain changes (“ch 23 bass gain +4 dB”)
- in-ear and P16 mixes (“vocals up 3 dB in Red’s ears”)
- EQ, compression and SuperRack changes
- scenes saved and Waves on or off

The summary and the full list appear on a **History** tab of the chat page, kept for at least a year. The summary is also sent to the audio team as a message.

**Keeping the site current.** The same snapshot can be turned into the site’s scene data (with names removed, as the importer does now) and offered each week as a pull request to the public site. The mixer view then shows the current settings without anyone exporting scene files by hand. Nothing is published until someone approves the pull request.

## Phases and testing

Build it in four phases, starting read-only and with no AI, so nothing can change a console until the earlier parts have been trusted for a few weeks, and no account is needed until phase 4.

1. **Bridge, read-only.** The bridge connects to both X32s and shows live status: what’s muted, fader positions, meters. It starts the change history and snapshots. No AI. This proves the two network connections work from the Mac mini.
2. **Guided troubleshooting, no AI.** Pick a problem (“no signal on a channel”, “an in-ear is silent”) and the bridge reads the meters and walks the signal chain step by step.
3. **Setups by buttons, no AI.** “What are you starting up?” with checkboxes for mics, instruments, in-ears and Waves, turned into the same propose, Apply and Undo plan, plus the Mac mini checks. The weekly summary is a tidy list of changes.
4. **Typed requests with an AI model (optional, later).** The bridge’s console tools are built so a model can be plugged in later: Claude through a Console account or the Claude desktop app, or a free API tier. Nothing in phases 1–3 depends on it.

Testing before it touches the real consoles:

- **Simulator first.** Build and test against an X32 simulator running on the same computer, so every command can be checked without the real desks.
- **Real consoles, outside service times.** Try each phase on a weekday with nobody on stage, starting from a saved scene that can be restored.
- **Practice before Sunday.** Use each new phase at practice for a few weeks before relying on it on a Sunday.

## Costs and accounts

The consoles, the bridge and the front end cost nothing to run; the only running cost is Claude, paid per use through a Claude Console account.

- **Account:** Claude never runs on the Mac mini; it runs at Anthropic and the bridge reaches it over the internet. A personal claude.ai plan doesn’t cover this. It needs a Claude Console account (the developer account, billed by use), created for the church or by someone willing to be billed, with a monthly spend limit set in the Console. Its key is stored only in the Mac mini’s keychain, never in a repository or on the website.
- **Model:** Claude Opus 5.5, at $4 per million input tokens and $20 per million output tokens. The setup knowledge sent with every request is cached, which cuts its cost to $0.20 per million tokens after the first use.
- **Estimate:** roughly tens of cents per conversation, up to about a dollar for a long troubleshooting session. This is an estimate to measure in phase 2, not a quote.
- **If Claude is hosted as a Managed Agent** (see Architecture), session running time is billed on top of tokens, and conversation history is kept by Anthropic until deleted.
- **Internet:** the audio computer needs an internet connection to reach Claude. Without it, the bridge still shows status and undo, and Companion’s buttons keep working; only the typed assistant stops.

## Open questions

Decided:

- **Who can use it:** anyone on the church network can ask questions and troubleshoot; applying a change needs the team PIN.
- **During services:** troubleshooting and small fixes with a second confirmation. During the Sunday lock every change also needs the confirmation tick. (The override PIN was dropped on 2026-12-18.)
- **PINs:** one team PIN applies every change the rules allow.
- **Where it runs:** the bridge runs on the church audio computer, the same Mac mini that runs SuperRack and Companion. The AI (Gemini or Groq) is reached over the internet through the Mac mini’s Ethernet, which has internet.
- **Console addresses:** not fixed in the code; entered or discovered on the setup page the first time the bridge starts on the Mac mini.
- **Where the code lives:** a separate repository, public since 2026-12-18, cloned to the Mac mini and updated with `git pull`.
- **Setups:** no fixed presets; each setup is built from the Sunday scene and what the person asks for.
- **Companion:** stays in use; the bridge presses its buttons where they exist.
- **History:** every change to both consoles is logged. After-service snapshots are taken between 1:05 and 1:15 pm unless someone takes one by hand. The weekly summary goes to the History tab and to the audio team by email. A weekly pull request to keep the public site’s mixer view current is planned, not built (`docs/roadmap.md`).

Settled since:

- [x] **AI account:** no paid Claude account. Free Gemini and Groq keys under the church's shared Google account (decided 2026-12-18).
- [x] **The AI's conversation:** run by the bridge itself (`src/ai/agent.js`).
- [x] **Audio team message:** the weekly summary is emailed to the team through the church's Gmail with an app password, after each Sunday's snapshot (decided and built 2026-12-19; `src/email.js`, a small SMTP client with no packages).
