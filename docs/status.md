# Status

_Read this first in every session; update it in every pull request. Newest entries at the top of "Recent work"._

## Where things stand (2026-12-18)

- Phases 4.0–4.6 are done: live view, Start up, Levels, Troubleshoot, Ask (simple reader plus Gemini/Groq), names, colours, scenes, one plan for both consoles, 5-hour PIN session, Muted/Unmuted wording.
- **Tested against the simulator only.** The first visit to church with the real X32s is next (phase 4.5 verification). Use `docs/church-setup.md`.
- The repo is public. `main` is protected by the "Protect Main" ruleset: pull request required, five CI checks required.
- 99 tests pass on Node 20 and 22 (Linux) and Node 22 (macOS).

## Next

1. **Church test** (owner, at church): install, connect both desks, set the PIN, run the first checks in `docs/church-setup.md`. Also check:
   - moving a fader and pressing a mute on each desk shows on the page within a few seconds (the monitor desk is on Wi-Fi);
   - the bridge reports SuperRack as running when it's open (it looks for a process named "SuperRack Performer");
   - the Waves button in Settings points at the right Stream Deck button, and whether that button opens SuperRack itself.
2. Fix whatever the church test finds.
3. Waves from Ask, including opening SuperRack if it isn't running (`docs/roadmap.md`, feature 1). One pull request.
4. Then the roadmap's order, each needing its decision first: linking channels, scenes with routing, processing, Ask at the centre with flows.

Also at church: set up the weekly summary email (`docs/church-setup.md`, Weekly summary email) and check the test email arrives. It has only been tested against a fake mail server.

Small things noticed: on the laptop, the "Find consoles" button in Settings sits tight against the text above it.

## Recent work

| Date | Change | Pull request / commit |
|---|---|---|
| 2026-12-19 | The installer keeps settings and history in `~/Library/Application Support/church-audio-bridge`, outside the app folder; install and update with git. CI installs, updates and uninstalls on macOS | this PR |
| 2026-12-19 | `docs/` is now the master copy of the roadmap, design and church setup guide; the Claude Docs are no longer updated. The design doc lists what changed since it was written | shawn-kg/church-audio-bridge#4 |
| 2026-12-19 | Weekly summary emailed through Gmail after each Sunday's snapshot; Settings section, test button, History button | shawn-kg/church-audio-bridge#3 |
| 2026-12-18 | CLAUDE.md, this status file, the roadmap in the repo, handoff skill | shawn-kg/church-audio-bridge#2 |
| 2026-12-18 | CI: tests on Linux and macOS, house-rule checks, UI taste check; Node 20 test fix | shawn-kg/church-audio-bridge#1 |
| 2026-12-18 | Mutes worded Muted / Unmuted | dd415af |
| 2026-12-18 | Taste skill and the fixes it found (44px tap targets, compact console cards on phones) | 8767fd8 |
| 2026-12 | Phase 4.6: names, colours, scenes; one plan for both consoles; plain wording | de7bfa7 … 656d17a |

## Things learned

- Gmail only accepts an app password over SMTP, and only offers app passwords once 2-Step Verification is on for the account.

- Node 20's test runner doesn't expand glob patterns; `npm test` lets the shell expand `test/*.test.js`.
- Repo settings (visibility, rulesets) can't be changed from a Claude Code cloud session; the owner does those in GitHub.
- The X32 reports changes only while `/xremote` is renewed (every 8 s here); the page updates Status every 2 s and Levels about 2 s after a fader stops moving.
