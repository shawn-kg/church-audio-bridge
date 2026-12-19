# Status

_Read this first in every session; update it in every pull request. Newest entries at the top of "Recent work"._

## Where things stand (2026-12-18)

- Phases 4.0–4.6 are done: live view, Start up, Levels, Troubleshoot, Ask (simple reader plus Gemini/Groq), names, colours, scenes, one plan for both consoles, 5-hour PIN session, Muted/Unmuted wording.
- **Tested against the simulator only.** The first visit to church with the real X32s is next (phase 4.5 verification). Use `docs/church-setup.md`.
- The repo is public. `main` is protected by the "Protect Main" ruleset: pull request required, five CI checks required.
- 94 tests pass on Node 20 and 22 (Linux) and Node 22 (macOS).

## Next

1. **Church test** (owner, at church): install, connect both desks, set the PIN, run the first checks in `docs/church-setup.md`. Also check:
   - moving a fader and pressing a mute on each desk shows on the page within a few seconds (the monitor desk is on Wi-Fi);
   - the bridge reports SuperRack as running when it's open (it looks for a process named "SuperRack Performer");
   - the Waves button in Settings points at the right Stream Deck button, and whether that button opens SuperRack itself.
2. Fix whatever the church test finds.
3. Waves from Ask, including opening SuperRack if it isn't running (`docs/roadmap.md`, feature 1). One pull request.
4. Then the roadmap's order, each needing its decision first: linking channels, scenes with routing, processing, Ask at the centre with flows.

Also on the list: the weekly summary to the team's iMessage group chat (roadmap, Other open items). At church, note which Apple ID the Mac mini's Messages app is signed in to, and whether it's in the group.

Small things noticed: on the laptop, the "Find consoles" button in Settings sits tight against the text above it.

## Recent work

| Date | Change | Pull request / commit |
|---|---|---|
| 2026-12-19 | Decided: the weekly summary goes to the team's iMessage group chat (not built yet) | this PR |
| 2026-12-18 | CLAUDE.md, this status file, the roadmap in the repo, handoff skill | this PR |
| 2026-12-18 | CI: tests on Linux and macOS, house-rule checks, UI taste check; Node 20 test fix | shawn-kg/church-audio-bridge#1 |
| 2026-12-18 | Mutes worded Muted / Unmuted | dd415af |
| 2026-12-18 | Taste skill and the fixes it found (44px tap targets, compact console cards on phones) | 8767fd8 |
| 2026-12 | Phase 4.6: names, colours, scenes; one plan for both consoles; plain wording | de7bfa7 … 656d17a |

## Things learned

- Node 20's test runner doesn't expand glob patterns; `npm test` lets the shell expand `test/*.test.js`.
- Repo settings (visibility, rulesets) can't be changed from a Claude Code cloud session; the owner does those in GitHub.
- The X32 reports changes only while `/xremote` is renewed (every 8 s here); the page updates Status every 2 s and Levels about 2 s after a fader stops moving.
