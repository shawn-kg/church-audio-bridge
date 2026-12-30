# Phase 4: asking in plain English

Phase 4 lets someone type what they want or what's wrong ("Blue can't hear herself", "bring the keys up a bit in Red's ears") and get back either an answer or a plan to review. It is built in steps. Each step works on its own and is tested against the simulator before the next one starts.

## Decisions

- **JavaScript, no new packages.** It runs in the same Node program as the rest of the bridge.
- **The AI never changes a console by itself.** Whatever it wants to change becomes a plan, shown with Apply, and goes through the same path as Start up, Levels and Troubleshoot: the rules, the team PIN, the Sunday lock, read-back and Undo.
- **What the AI can propose:** mutes, faders and sends; DCA mutes and faders; main L/R and matrices; mute groups; names and colours; scene recalls and saves (from 4.6). All within the limits.
- **What it can't propose, even though the bridge can read it:**
  - EQ
  - preamp gain
  - 48V (Troubleshoot can still offer 48V for an input listed as needing it)
  - routing and the patch
  - gate, compressor and inserts
  - deleting a scene

  It can explain these and say what to do at the desk.
- **Names, colours and scenes come later (4.6), all three kinds of scene work.** Decided in December 2026, after 4.1:
  - typed name and colour changes ("call channel 5 Choir", "make the vocals green"): 12 characters at most, the X32's 16 colours;
  - building a new scene from a description and saving it into a free slot;
  - recalling a known scene, outside the lock or with an extra confirmation. The bridge can't preview what a scene holds before it loads, and Undo after a recall is partial;
  - editing the Sunday and ears scenes: the bridge copies the scene to a backup slot first and never deletes one.

  Names live in the scene, so a rename only lasts once the scene is saved. All of it goes through plans, the team PIN and the lock, like every other change.
- **One PIN, entered once.** The team PIN applies every change, including DCAs, main L/R and matrices. There is no override PIN. Entering it unlocks that browser for 5 hours (from December 2026); the plan's Apply button still has to be pressed for each change. During the Sunday live-service lock (9 am–1 pm) every change and every undo also needs a tick confirming it was checked with whoever is at the desk.
- **The per-console safety settings can only make it stricter.** The built-in ceilings stay in the code: faders and sends +5 dB, main and matrices 0 dB, a raise of no more than 10 dB at once. The Settings page can lower these, lock 48V on chosen channels, and ask for the tick box on chosen kinds of change.
- **No DL16 on Sundays.** FOH channels 1–32 come from the main snake into the console's own inputs; the monitor X32 gets them from FOH over AES50. The bridge reads the patch rather than assuming it, so 48V and gain follow whichever preamp feeds a channel.
- **Light on the Mac mini.**
  - No local model.
  - Meters are only requested while someone is troubleshooting or asking.
  - The AI is a free hosted model (Groq or Gemini) that can call tools, behind a small provider interface so another can be swapped in.
- **What leaves the building.** Only the question and the console facts the tools return are sent to the hosted model: channel names, levels, mutes and routing. PINs, the history file and snapshots are never sent. The Ask box needs the team PIN and is rate-limited.
- **When the AI isn't available.** No internet, no key or a provider error falls back to a simple parser. It handles faders, mutes and sends ("mute channel 8", "Blue's in-ear: keys up 3"), and points to Troubleshoot for everything else.

## Steps

| Step | What | State |
| --- | --- | --- |
| 4.0 | Groundwork, no AI. One PIN. The bridge mirrors the patch, sources, preamp mapping, gate/compressor, inserts, send taps and output patch (read-only). Per-console safety settings. The signal-path engine (`src/diagnose/path.js`), with Troubleshoot rebuilt on it | Done |
| 4.1 | The tool layer (`src/ai/tools.js`): read tools and `propose_changes`, which returns a plan instead of writing | Done |
| 4.2 | The fallback parser, the Ask tab running on it, and a diagnose form that uses the engine directly | Done |
| 4.3 | The LLM provider interface (Groq, Gemini) and the agent loop, with a step limit and a time limit | Done |
| 4.4 | The Ask tab on the LLM: answers in words as well as plans, with the parser kept as the fallback | Done |
| 4.5 | First check at church (paste the keys, Test each, then the checks below): compare the patch, gate and tap readings with the desks; a small asked-for change outside a service, then Undo | |
| 4.6 | Names, colours and scenes (see Decisions and below) | Done |

## The tools (4.1)

`src/ai/tools.js` has no AI provider in it. Each tool has a name, a description and a strict JSON schema: unknown fields are refused and numbers are range-checked. `runTool(name, input, ctx)` checks the input against the schema, then runs the tool on the bridge's live copy of the consoles.

| Tool | Kind | What it returns |
| --- | --- | --- |
| `get_status` | Read | Both consoles connected and read, the lock, each console's safety limits |
| `get_setup` | Read | The church's channels (and which need 48V), in-ears, wedges, matrices, P16s, the link between the consoles, and each desk's named aux ins, buses, DCAs and matrices |
| `get_channels` | Read | Per channel: source, the preamp feeding it (or "on the FOH X32" over AES50), gain, 48V, mute, fader, DCAs, mute groups, gate, compressor, insert, and `main_route`: how it reaches main L/R (direct, or which subgroups). Over 12 channels it's a short form, so the last channels aren't cut off |
| `get_mix` | Read | One bus: every send (on, level, tap point), the master, its DCAs and mute groups, which outputs carry it, stereo pair |
| `get_routing` | Read | Input blocks, user ins, AES50 A/B, what plays on each XLR output, what each P16 channel carries and its tap point |
| `get_meters` | Read | Levels in dBFS (asks the console for meters for 30 seconds) |
| `get_history` | Read | Recent changes, filtered by console or text |
| `diagnose_signal_path` | Read | The engine's walk for one channel to main, a bus, a matrix or a P16 channel: steps and findings |
| `troubleshoot` | Read | Any Troubleshoot check, including the P16 and hidden-mutes checks |
| `propose_changes` | Propose | A plan built through the same rules as everything else. Its ID is returned for a person to apply |

`propose_changes` takes changes as `{console, target, setting, bus?, value_db | change_db, reason}`:
- targets: `ch/N`, `auxin/N`, `bus/N`, `dca/N`, `mtx/N`, `main`, `mute_group/N`;
- settings: mute, unmute, fader, send on/off, send level.

There is no way to say EQ, gain, 48V, routing or processing. A relative change is worked out from the current level and rounded to the console's steps. A send to the even bus of a stereo pair goes to the odd bus. The monitor X32's channel 7 (booth talkback) is refused. The safety rules now refuse it too, whoever asks. Changes that are already so are reported, not planned.

For testing, the same tools are reachable at `GET /api/tools` and `POST /api/tools/<name>` `{pin, input}`. These need the team PIN and are limited to 60 calls a minute.

## The fallback parser and the Ask tab (4.2)

`src/ai/parse.js` reads a request with no AI. It knows the church's words for things (the pastor, Red, keys, aux keys, Malayalam keys, the click, the SPD, Spotify, drums and each drum, talkbacks, room mics), channel numbers and ranges, DCAs, buses, matrices, mute groups and main.

- **Where:** "in Red's ears", "Joji's mix", "for Green", "left wedge", "the wedges" mean sends on the monitor X32. "In the room", or nothing said, means the FOH X32. The place carries across the sentence until another is named: "In Red's ears: more keys, less bass" is two sends into bus 5.
- **What:** mute, unmute, on/off, take out, bring back; up, down, more, less, by a number of dB (3 if none is given, 2 for "a little", 6 for "a lot"); "to −5 dB". For a mute group, "on" mutes.
- **A mix with nothing named** ("Joji's in-ear up 2") changes the mix's master.
- **Problems** become a Troubleshoot check: "Blue can't hear herself" is the in-ear check; "Joji can't hear the keys" follows channel 17 into Joji's mix; the stream, the speakers, a wedge, a P16 (a whole one or one channel), "what's muted?".
- **It never guesses.** "More keys in my ears" asks whose mix, rather than changing the room. EQ, gain, 48V, gates and routing are answered with why not; names, colours and scenes with "later". The booth talkback is refused.

What it understands goes to `propose_changes` like any other caller, so the rules, team PIN, lock, read-back and Undo are the same.

The **Ask** tab (`POST /api/ask {text}`) needs the team PIN (or an unlocked browser) and shares the tools' limit of 60 a minute. It shows what was understood and what wasn't, then either the plan card  or opens the right check on Troubleshoot. In 4.4 the LLM takes over the reading and the parser becomes the fallback.

**Follow one channel** on Troubleshoot runs the signal-path engine directly: pick a channel, a console and where it should be heard (main, a mix bus, a FOH matrix or a P16 channel). Its fixes go through the same Fix it card.

## The AI provider and the agent loop (4.3)

`src/ai/providers.js` talks to a free hosted AI with plain `fetch`, no packages. Each provider turns the bridge's own message format (user text, the AI's tool calls, tool results) into its API's and back, so another can be added without touching the loop.

| Provider | API | Default model | Key from |
| --- | --- | --- | --- |
| Groq | OpenAI-style chat completions with tools | `openai/gpt-oss-120b` (was `llama-3.3-70b-versatile`, retired by Groq in August 2026) | console.groq.com/keys |
| Google Gemini | `generateContent` with function declarations (schemas cut to the subset Gemini takes; the bridge checks every input itself anyway) | `gemini-flash-latest`, Google's moving alias for its current Flash (was `gemini-2.5-flash`) | aistudio.google.com/apikey |

Models get retired every few months. When the saved model answers "not found" or "deprecated", the provider asks the API for its current model list, picks one (Gemini: the newest plain `gemini-N-flash`, then `gemini-flash-latest`; Groq: `gpt-oss-120b`, then Llama 4, Qwen 3, Kimi K2), retries once, and the server saves the new name in Settings and says so on the page. Gemini's thinking models attach a `thoughtSignature` to each function call; the assistant turn is sent back with Gemini's own parts, unchanged, or the next round fails with error 400.

Errors come back in plain words ("the API key was refused", "the free limit was reached; wait a minute", "couldn't reach Groq (no internet?)") so Ask can fall back to the simple reader.

`src/ai/agent.js` runs one question: the system prompt, the question, and the tools from 4.1. The AI calls tools, sees what they return, and answers. Limits: 8 rounds with the AI, 16 tool calls, 45 seconds, and tool results cut to 12,000 characters. On a limit it stops and says so, keeping any plan it already made. An unknown tool or bad input goes back to the AI as an error it can read. The system prompt tells it to look before answering, to use `get_setup` for names, never to claim it changed anything, and to ask rather than guess whose mix.

**Settings → AI for Ask:** pick the provider, optionally a model, and paste the key. The key is saved in `config.json` in the bridge's data folder (readable only by the Mac mini user), is never sent back to the page, and can be removed. `GROQ_API_KEY` or `GEMINI_API_KEY` in the environment also work. **Test the connection** sends a one-line question. The Ask tab starts using the AI in 4.4.

Tested here against a scripted fake AI and a local stand-in for each provider's API (request shape, headers, tool-call round trips, errors). A real call has to wait for the Mac mini, which can reach the internet.

## The Ask tab on the AI (4.4)

Gemini is the main provider and Groq the backup (December 2026); both are free and both have per-minute and per-day limits, far above what a Sunday needs. Either can be the main one, or turned off, in Settings.

- `POST /api/ask {text, conversation?}` runs the agent loop on the main provider. If it fails (no internet, key refused, over the free limit, down), the backup is tried; if that fails too, the simple reader answers, and the page says why. `simple: true` skips the AI.
- The answer shows as a conversation, with who answered and how many times it looked at the consoles. When the AI made a plan, the last one shows below with Apply, exactly as from Levels. Earlier plans in the same answer are not shown (the page says so).
- Follow-ups: the last four questions and answers (text only, not tool results) go with the next question for 15 minutes, so the AI can ask "whose in-ear?" and understand "Red's". **New question** starts over.
- The simple reader's answers (understood, not understood, already so) and its hand-off to Troubleshoot work as in 4.2.

### Setting up the accounts

Both are free and need no card. Leave billing off: then nothing can be charged, and requests over the limit are just refused.

1. **Gemini:** at aistudio.google.com, sign in with the church's Google account, accept the terms, then **Get API key → Create API key**. The key starts with `AIza`.
2. **Groq:** at console.groq.com, sign up (the same email, or Google sign-in), then **API Keys → Create API Key**, named e.g. "church bridge". It is shown only once; it starts with `gsk_`.
3. On the bridge: **Settings → AI for Ask**, unlock, paste each key in its box, Main = Google Gemini, Backup = Groq, **Save**, then **Test** on each.

The same steps are on the bridge's own Settings page, under **How to set this up** and **How to get a free … key** for each provider. If a key is ever shared or lost, delete it on the provider's site and paste a new one. On Gemini's free tier Google may use what is sent to improve its products; the bridge only sends the question and console facts, never PINs.

## Names, colours and scenes (4.6)

Done in December 2026, against the simulator. At church, check the scene list against the desks' own lists (step 4.5).

**Names and colours.** "rename channel 5 to Choir", "call DCA 3 Keys", "make the keys blue", "colour channel 8 red inverted" (inverted lights the whole strip), on channels, aux ins, buses, matrices, main L/R and DCAs of either console ("rename monitor channel 9 to Wireless 2"). A name is at most 12 plain characters; colours are the X32's 16 (8 colours, each plain or inverted, and off). Mute groups have neither, and the monitor X32's channel 7 is still never touched. They are ordinary plan changes: team PIN, read-back and Undo. A name lives in the console's current settings, so recalling a scene brings back the scene's names: save the scene to keep a rename.

**The Scenes card** (Start up tab) lists each console's saved scenes (slot, name, notes, and the one selected on the desk), with **Recall** and **Save as**.

- **Recall** (`/load`) replaces most of a console's settings at once. It always needs the tick box, outside the service too, because Undo after a recall is partial. Before loading, the bridge notes every mute, fader, send, DCA, main, matrix, mute group, name and colour; after loading it reads the whole console again and keeps what changed. Undo puts those back (leaving alone anything changed since) and says that the rest of the scene (EQ, gain, routing, effects) can't be undone. The history logs the recall's changes as "scene N recalled by the bridge".
- **Save** (`/save`) stores the console as it is now. Into an empty slot (the first one, unless one is picked), it's a new scene; Undo leaves it there, to delete at the desk if it isn't wanted. Over an existing scene, the plan first copies it (`/copy`) to the highest empty slot as a backup, then saves; the tick box says so. If the backup doesn't land, the save isn't sent. Undo copies the backup back and keeps the backup too.
- The bridge never deletes a scene.

**From the Ask box:** "recall scene 3 on the FOH", "load the Sunday Malayalam scene" (found by name; if more than one matches, it asks which), "save the monitor scene as Youth night", and with the AI, a new scene from a description: the AI proposes the mutes, faders and names, with `save_scene` to save them into an empty slot in the same plan. The AI's tools are `get_scenes`, `propose_scene` and the name, colour and `save_scene` parts of `propose_changes`.

**Both consoles in one request.** One request makes one plan, with one tick box and one Apply, even when it covers both desks. The AI puts every change for both consoles in one `propose_changes` call (with `save_scenes`, one per console, to save both), and every scene step in one `propose_scene` call (`scenes`: up to 4 steps, one recall per console). The simple reader understands "on both" (also "both desks", "FOH and monitors"): "name channel 12 Choir on both consoles", "make the keys blue on both desks", "recall scene 1 on both desks" (a name is looked up on each desk; scene numbers can differ), "save both consoles as Youth night". Plain wording also works without the AI: "change channel 13s name on both to Choir", "change the name of channel 13 to Choir", "set DCA 2's name to Band on the FOH", "change the colour of ch 4 to green on both", "load the Sunday scene on FOH and English Ears on the monitor console" (each part finds its own scene on its own desk; a name with "and" in it, like "Praise and Worship", stays whole). An exact scene name wins over longer ones that contain it ("Sunday" over "Sunday Malayalam"); when two still fit, it asks which, with their numbers. A plan can't hold a recall and other changes: the safety checks compare each change with the console's current values, which a recall replaces. Recall first, then ask for the changes.

**Not checked on a real X32 yet** (step 4.5): that `/save`, `/load` and `/copy` answer with `,si scene 1` as the OSC documentation says, that `/copy` onto a slot that was just backed up behaves (Undo uses it), and what a recall reports through `/xremote` (the bridge reads everything again afterwards, so it doesn't depend on that).

## The signal-path engine

`walk(consoles, {console, channel, dest})` follows one channel through these stages, in order:

1. Patch: the source and block, and the preamp the console says feeds it.
2. Signal on the input meter.
3. Gate and insert.
4. Channel mute and fader. The fader is checked only when it matters for that destination.
5. DCAs and mute groups. A DCA's fader is checked only when the send is taken after the fader.
6. The route: main L/R directly or through subgroups, a send (on, level, tap) or a matrix.
7. The bus or main master.
8. The output patch.

On the monitor X32 it follows the channel back to FOH: the user in, the AES50 A slot, and what FOH sends on that slot (its local input and the FOH channel that takes it, or the card when Waves is on). It compares the meter with that FOH channel: if FOH hears it and the monitor X32 doesn't, the AES50 link or patch is to blame. A destination can also be a P16 channel (a direct out), where the output's tap point decides whether the channel's mute, fader and DCAs matter. `busAtOtherConsole` follows a monitor mix back over AES50 to the FOH output that plays it (the wedges). The church's patch, taken from the Sunday scenes, is in `sim/church.js`: the dev simulator and the tests use it. Each step is OK, Problem, By hand or Unknown. A step that a console setting can fix carries the change. `findings` returns the same steps in the shape the AI tools will use: `{stage, issue, severity, suggestedFix, change?}`.

Still to check at church:
- the `/-ha` preamp index;
- the gate threshold scale;
- the send-tap values;
- the output source numbers;
- the user in/out and output tap-point values, and the P16 tap point actually set at church (the simulator assumes pre-fader, after the mute);
- which AES50 port each console uses for the link (A on both, from the scenes).

These come from the unofficial OSC protocol document and the scene files.
