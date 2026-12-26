# Linking channels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Link the keys" in Ask makes a plan that links two neighbouring channels, warns what is overwritten, and can be undone in full.

**Architecture:** A link is a plan *action* (`chLink`), like the scene steps, so the list of editable settings (`ALLOWED`) doesn't grow. `src/link.js` holds the checks and the plan text; `Applier` saves both channels before linking and restores them on Undo. The link state and preferences are mirrored; the wider channel settings are read only when needed.

**Tech Stack:** Node 20+, plain JavaScript, `node:test`, no npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-26-link-channels-design.md`

## Global Constraints

- No npm dependencies. Mutes are worded Muted / Unmuted. Commits and pull requests never name an AI model.
- Addresses (checked against Maillot's published X32 code): `/config/chlink/N-M`; `/config/linkcfg/hadly`, `/eq`, `/dyn`, `/fdrmute`.
- Never write 48V, inserts or sources; never touch monitor channel 7. If Undo finds one of them different, it says so.
- Everything is tested against the simulator only; say so.

## Review Focus

1. A lost reply over Wi-Fi during the save: retried, then refused with nothing changed (Task 2).
2. Someone moves a fader after the link: Undo leaves it alone and lists it (Task 2).
3. Undo fails part way and is pressed again: it finishes, without redoing what's back (Task 2).
4. A channel fader moved while linked: the plan says the partner moves too (Task 3).
5. Monitor 7-8 linked at the desk itself: changes to 8 are refused, since they would move 7 (Task 1).

### Task 1: Settings, checks and simulator

**Files:** `src/x32/params.js`, `src/x32/client.js`, `src/link.js` (new), `src/safety/rules.js`, `sim/x32-sim.js`, `test/link.test.js` (new)

**Produces:**
- `channelSettings(ch) -> [{path, type, group, watch?}]` in `params.js`; `group` is `hadly|eq|dyn|fdrmute|other`; `watch` marks settings that are compared but never written.
- `linkPath(odd)`, `LINK_PREFS`, `checkLink(change, get) -> {ok, reason?, needsConfirm?, confirmText?}`, `planLink(client, cid, channels, on) -> {change, warnings} | {refused} | {same}` in `link.js`.
- Change: `{ console, action: 'chLink', ch: odd, on: 0|1, prefs: {hadly, eq, dyn, fdrmute}, what, reason }`.
- `client.readBack(path)` answers for settings that aren't mirrored; `client.write` also accepts `channelSettings` paths that aren't `watch`.

- [x] Tests: non-neighbours, monitor 7-8, unread preferences, changed preferences, different 48V, a link mixed with other changes, and monitor 8 while 7-8 is linked are all refused; linking needs the tick, unlinking doesn't
- [x] The simulator copies odd to even by preference on linking, and keeps the pair matched while linked
- [x] Implement, run `npm test`, commit

### Task 2: Apply and Undo

**Files:** `src/safety/apply.js`, `src/server.js` (undo route), `test/link.test.js`

**Produces:** `applier.undoNeeds(id) -> string|null`, the confirmation text when Undo would link channels again. The undo route answers 409 `{ error, confirmLink: true }` until the body has `confirmLink: true`.

- [x] Tests: linking copies and reports; preferences changed at the desk since the plan → error, link not sent; an unanswered setting → error, link not sent; Undo restores EQ, gain, fader; a later change is left alone and listed; Undo of an unlink links again; a link that copies nothing is reported as not matched
- [x] Implement, run `npm test`, commit

### Task 3: Ask, Levels and the page

**Files:** `src/ai/tools.js` (`propose_link`), `src/ai/agent.js`, `src/ai/parse.js`, `src/server.js`, `src/levels.js`, `web/app.js`, tests beside each

**Produces:** tool `propose_link { console, channels: [a, b], action: 'link'|'unlink', reason }`; reader result `{ kind: 'link', console, channels, on }`; `channelLinks(client) -> Set<odd>` in `levels.js` (linked, with fader and mute following).

- [x] Tests: "link 17 and 18", "link the keys", "unlink the keys on the monitor desk", "link channels 13 and 15" (refused), "link bus 5 and 6" (not supported); Levels shows one row and writes the odd channel; a change to a linked channel says its partner follows
- [x] The page shows warnings above the changes, the link's own result text, and asks before an Undo that links again
- [x] Implement, run `npm test`, taste check, try it with `scripts/dev.js`, update `docs/status.md`, `docs/roadmap.md`, `README.md`, commit
