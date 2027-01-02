# Church audio bridge

A Node program on the church Mac mini that mirrors two Behringer X32s over OSC and serves a status page:
four sections: Ask (a conversation in plain words, optional AI, with Start up and Something wrong? as folding panels), Status (with Levels), History, Settings.
The FOH X32 is on Ethernet; the monitor X32 is on the VoxNet 2.4 GHz Wi-Fi and is fed from FOH over AES50 A.
No DL16 on Sundays. SuperRack (Waves) and Bitfocus Companion run on the same Mac.

## Start of every session

1. Read `docs/status.md`: where things stand, what was last done, what's next.
2. Read the part of `docs/roadmap.md` for the feature you're working on, and its "Decisions needed" table.
3. Check `git log --oneline -15` and any open pull requests.
4. Ask before starting anything the roadmap marks as needing a decision.

## End of every session (or before a pull request)

Use the handoff skill (`.claude/skills/handoff/`). In short: update `docs/status.md` in the same pull request: what changed, what was verified and how, what's left,
and anything learned that the next session needs. Record new decisions in `docs/roadmap.md`
(and `docs/design.md` if they change how the bridge works). If it isn't written down, the next session won't know it.

## Workflow

- `main` is protected: work on a branch, open a pull request against `main`. Never push to `main`.
- CI must pass: `test` (Node 20 and 22 on Linux, Node 22 on macOS), `checks` (no npm dependencies, no config or keys committed, shellcheck), `ui` (the taste check).
- `npm test` before pushing. If the page changed, run the taste skill (`.claude/skills/taste/`) and look at the phone screenshots.
- Try it: `node scripts/dev.js` runs the bridge against two simulated X32s on http://localhost:8787 (data in `data-dev/`, git-ignored). Set a PIN with `POST /api/setup {"pins":{"team":"1234"}}`.
- On a laptop clone (WSL Ubuntu works): Node 20+ is all the bridge needs. For the taste check, install Playwright once outside the repo (`npm install -g playwright@1.63.0 && npx playwright install --with-deps chromium`); never add it to `package.json`. The Mac-only checks (SuperRack, the USB card, Companion) can only be tried on the Mac mini.
- Commit messages and pull requests never name an AI model.
- Everything so far is tested against the simulator only, not the real desks. Say so when it matters.

## Rules that don't change without the owner saying so

- JavaScript, Node 20+, **no npm dependencies** (Playwright is installed only for the CI taste check).
- **The AI only reads or proposes.** Every change is a plan a person reviews and applies with the team PIN. The PIN unlocks a browser for 5 hours from when it's entered.
- Every applied change is read back from the desk and can be undone. The Sunday live-service lock (9 am–1 pm) needs an extra confirmation tick.
- **Never changed by the AI:** 48V (Troubleshoot may offer 48V only for inputs marked as needing it), inserts, the AES50 link between the desks. Monitor X32 channel 7 (booth talkback) is never touched. Scenes are never deleted; an overwrite backs up first.
- **EQ, low cut, preamp gain, trim, gate and compressor** (owner, 2026-12-26 and 2027-01-02): on input channels only, at most 6 dB in one plan. Gain and trim always need the tick, and move at most 3 dB while the service lock is on.
- **Routing** (owner, 2027-01-02): Ask may propose all of it, the input patch included, apart from the link and channel 7 (`src/x32/routing.js`). Always with the tick, refused while the service lock is on.
- **Anything else on the X32** goes through the catalogue (`src/x32/catalogue.js`): free, warn or confirm. An address that isn't listed is refused; add one only with a scale you can point to.
- The allowed settings live in `src/safety/rules.js` (`ALLOWED`, and `checkProcessing` with the scales and limits in `src/x32/processing.js`). Per-console safety settings can only make things stricter than the code's ceilings.
- AI providers: Gemini first, Groq as backup. Keys live in `config.json` (mode 0600) in the data folder (`~/Library/Application Support/church-audio-bridge` on the Mac mini, `data/` when run by hand) and are never sent back to the page. Without a key, the simple reader (`src/ai/parse.js`) handles Ask.
- Mutes are worded **Muted / Unmuted** to match the X32. Send switches stay "Send on/off", mute groups "on/off".

## Where things are

| Path | What |
|---|---|
| `src/osc.js`, `src/x32/` | OSC encoding, X32 client, the mirrored settings (`params.js`), fader law, meters, patch |
| `src/safety/` | `rules.js` (what may change), `apply.js` (send, read back, undo), limits |
| `src/ai/` | `agent.js` (tool-calling loop), `tools.js` (read and propose tools), `parse.js` (simple reader), `providers.js` |
| `src/server.js` | HTTP API and the page's live updates (SSE) |
| `src/diagnose/path.js`, `src/troubleshoot.js` | Signal-path engine and the Troubleshoot flows |
| `src/setups.js`, `src/scenes.js`, `src/levels.js` | Start up, Scenes, Levels |
| `src/restore.js`, `src/selftest.js` | Going back to a snapshot as a plan; Settings → Check everything |
| `src/flows.js` | Flows: requests saved as buttons (`flows.json` in the data folder) |
| `src/companion.js`, `src/mac.js` | Stream Deck presses through Companion; Mac checks before Waves |
| `src/history.js`, `src/schedule.js` | Change log, snapshots, weekly summary |
| `src/knowledge/setup.js` | The church stage: channel names, each input's physical path, which need 48V. Update when the stage changes |
| `sim/` | X32 simulator used by tests and `scripts/dev.js` |
| `web/` | the page (`index.html`, `app.js`, `style.css`), no build step |
| `docs/status.md` | current state and next steps: read first, update last |
| `docs/roadmap.md` | planned features, the long-term direction (Ask at the centre, flows) and open decisions |
| `docs/design.md`, `docs/phase4.md` | how the bridge works and why; the Ask/AI design |
| `docs/church-setup.md` | install-day guide for the church |
