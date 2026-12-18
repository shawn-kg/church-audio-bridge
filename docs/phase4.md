# Phase 4: asking in plain English

Phase 4 lets someone type what they want or what's wrong ("Blue can't hear herself", "bring the keys up a bit in Red's ears") and get back either an answer or a plan to review. It is built in steps. Each step works on its own and is tested against the simulator before the next one starts.

## Decisions

- **JavaScript, no new packages.** It runs in the same Node program as the rest of the bridge.
- **The AI never changes a console by itself.** Whatever it wants to change becomes a plan, shown with Apply, and goes through the same path as Start up, Levels and Troubleshoot: the rules, the team PIN, the Sunday lock, read-back and Undo.
- **What the AI can propose:** mutes, faders and sends; DCA mutes and faders; main L/R and matrices; mute groups. All within the limits.
- **What it can't propose, even though the bridge can read it:**
  - EQ
  - preamp gain
  - 48V (Troubleshoot can still offer 48V for an input listed as needing it)
  - routing and the patch
  - gate, compressor and inserts
  - names and scenes

  It can explain these and say what to do at the desk.
- **One PIN.** The team PIN applies every change, including DCAs, main L/R and matrices. There is no override PIN. During the Sunday live-service lock (9 am–1 pm) every change and every undo also needs a tick confirming it was checked with whoever is at the desk.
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
| 4.1 | The tool layer. Read tools: console state, a channel, a mix, the patch, recent history, `diagnose_signal_path`. Write tools that return plans instead of writing | Next |
| 4.2 | The fallback parser, and a diagnose form that uses the engine directly | |
| 4.3 | The LLM provider interface (Groq, Gemini) and the agent loop, with a step limit and a time limit | |
| 4.4 | The Ask tab: question, answer, proposed plan with Apply | |
| 4.5 | First check at church: compare the patch, gate and tap readings with the desks; a small asked-for change outside a service, then Undo | |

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
