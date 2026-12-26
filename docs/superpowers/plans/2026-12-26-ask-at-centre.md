# Ask at the centre Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ask uses the desk's own channel names, and becomes the main screen: a chat-style conversation with plans inside replies, Start up and troubleshoot as folding panels on it, Levels merged into Status, and a four-item side menu (Ask, Status, History, Settings).

**Architecture:** Two pull requests. PR 1 (branch `claude/desk-names`, from `main`) feeds the desk's live names to the AI's `get_setup` tool and to the simple reader. PR 2 (branch `claude/ask-at-centre`, rebased on `main` after PR 1 merges; it already holds the design doc) restyles the page: the tab bar becomes a four-item side menu, Start up and Troubleshoot move into folding panels on Ask and Levels into Status, Ask becomes the default section, and the existing single plan card (`#plan-card`, moved by `renderPlan` to a section's `.plan-anchor`) is moved into the newest reply instead. The server's `/api/ask` response shape stays as it is.

**Tech Stack:** Node 20+, plain JavaScript, `node:test`, no npm dependencies; the page is `web/index.html`, `app.js`, `style.css` with no build step.

**Spec:** `docs/superpowers/specs/2026-12-26-ask-at-centre-design.md`

## Global Constraints

- No npm dependencies; Playwright only outside the repo for the taste check.
- The safety rules don't change: the AI only reads or proposes, every plan is applied with the team PIN, the Sunday 9 am–1 pm lock needs the extra tick, every change is read back and can be undone.
- Mutes worded **Muted / Unmuted**; send switches "Send on/off"; mute groups "on/off".
- Commit messages and pull requests never name an AI model.
- Work on a branch, pull request against `main`, never push to `main`. `npm test` before pushing; taste check (`.claude/skills/taste/`) when the page changes; CI `test`, `checks`, `ui` must pass.
- Everything is tested against the simulator only; say so in the PR and `docs/status.md`.
- Taste rules: tap targets 44px, contrast 4.5:1, no sideways scroll at 390/820/1280, lock state always visible, at most one `.btn.primary` per card.

## Review Focus

1. A desk name that is also a stage-list word (desk ch 21 named "Keys" while the stage list says Keys is 17–18): the desk's exact name wins. Test in Task 2.
2. Two channels with the same desk name ("Vox" on 13 and 14): both channels are meant, and the reply names both numbers. Test in Task 2.
3. Blank or default desk names ("", "Ch 13", "CH13"): ignored, the stage list answers. Tests in Tasks 1 and 2.
4. A console offline or not yet read: `get_setup` still answers, `name` is null, `stage_name` filled. Test in Task 1.
5. On a phone, a reply with a long plan: the PIN box and Apply stay reachable above the fixed type box, and the menu drawer closes after picking. Also: a plan built in an open Start up panel must be seen (scroll to it, fold the panel). Checked in Tasks 4 and 5 by the 390-wide screenshots and the hand checks.

---

## PR 1: Ask uses the desk's names

### Task 1: `get_setup` returns the desk's live names

**Files:**
- Modify: `src/ai/tools.js` (`getSetup`, around line 232; it must take the tool context)
- Modify: `src/ai/agent.js` (`SYSTEM`: the get_setup line)
- Test: `test/tools.test.js`

**Interfaces:**
- Produces: `deskName(console, ch) -> string|null` exported from `src/ai/tools.js`: the console's `/ch/NN/config/name` trimmed, or null when blank, missing, or a default name matching `/^ch\.?\s*\d{1,2}$/i`. Task 2 uses it.
- Produces: `get_setup` result `channels[]` items `{ channel, name, mon_name, stage_name, needs_48v }`: `name` = FOH desk name (or null), `mon_name` = monitor desk name only when it differs from `name` (else omitted), `stage_name` = `CHANNELS[n].name`. `in_ears[]` and `wedges[]` items gain `mic_name` (the monitor desk's name for the person's channel, or null).

- [ ] **Step 1: Write the failing tests** in `test/tools.test.js`, using the file's `church()` and `ctxFor()` helpers:
  - `get_setup uses the desk's names`: FOH `/ch/13/config/name` = `'Alexa'`, mon same → channel 13 has `name: 'Alexa'`, `stage_name: 'Red'`, no `mon_name`; the `red` in-ear has `mic_name: 'Alexa'`.
  - `get_setup shows a monitor name that differs`: FOH ch 13 `'Alexa'`, mon ch 13 `'Lexi'` → `mon_name: 'Lexi'`.
  - `get_setup ignores blank and default names`: FOH ch 14 `''`, ch 15 `'Ch 15'`, ch 16 `'CH16'` → `name: null` for each, `stage_name` filled.
  - `get_setup works with a console offline`: FOH `church('foh', { status: 'offline' })` whose `get` returns undefined for names → no throw, `name: null`.
- [ ] **Step 2: Run** `node --test test/tools.test.js` — expected: the four new tests FAIL.
- [ ] **Step 3: Implement** `deskName` and change `getSetup(input, ctx)` (check how `runTool` passes ctx to other readers like `getChannels` and match it). In `SYSTEM`, replace the get_setup line with: "Call get_setup to turn names ("Red", "keys", "Joji's in-ear", "the left wedge") into channels and buses. Each channel's `name` is what its scribble strip says on the desk: use that name when you talk about it. `stage_name` is only what the church's stage list calls that input. Don't guess numbers."
- [ ] **Step 4: Run** `npm test` — expected: all pass (fix the existing get_setup assertion at `test/tools.test.js:73` if it checked the old shape).
- [ ] **Step 5: Commit** `git commit -m "Ask's setup tool gives the desk's own channel names"`.

### Task 2: The simple reader finds channels by their desk names

**Files:**
- Modify: `src/ai/parse.js` (`parse`, `targetsOf`)
- Modify: `src/server.js` (`POST /api/ask`, the `parse(text)` call at line ~613)
- Test: `test/parse.test.js`

**Interfaces:**
- Consumes: `deskName(console, ch)` from Task 1.
- Produces: `parse(text, { names } = {})` where `names` is `Array<[name: string, ch: number[]]>` (lower-cased desk names, already grouped so a name on two channels carries both). Without `names`, behaviour is unchanged.
- Produces: `deskNames(console) -> Array<[string, number[]]>` exported from `src/ai/tools.js` (channels 1–32 via `deskName`, grouped by lower-cased name, longest name first so "red vox" beats "red").

- [ ] **Step 1: Write the failing tests** in `test/parse.test.js`:
  - `desk names are understood`: `parse('mute alexa', { names: [['alexa', [13]]] })` → kind `changes`, targets channel 13, label `'Alexa (ch 13)'`.
  - `a desk name beats a stage word`: `parse('mute keys', { names: [['keys', [21]]] })` → channel 21, not 17–18.
  - `one desk name on two channels`: `parse('unmute vox', { names: [['vox', [13, 14]]] })` → channels 13 and 14, label contains `13` and `14`.
  - `stage words still work alongside desk names`: `parse('mute the kick', { names: [['alexa', [13]]] })` → channel 24.
  - `rename by desk name`: `parse('rename alexa to Maria', { names: [['alexa', [13]]] })` → name change on channel 13 to `'Maria'`.
  - API test beside the existing `/api/ask` tests (around line 177): set the sim's FOH `/ch/13/config/name` to `'Alexa'`, post `{ simple: true, text: 'mute Alexa' }` → plan changes `/ch/13/mix/on`.
- [ ] **Step 2: Run** `node --test test/parse.test.js` — expected: new tests FAIL.
- [ ] **Step 3: Implement.** In `targetsOf`, match desk names (whole words, case-insensitive) before the `THING_RE` pass and remove them from `rest`. `parse` holds the call's names in a module-level variable set at the start of `parse` and cleared in a `finally` (parse is synchronous; this avoids threading the option through every helper). Label = desk name as typed on the desk + ` (ch N)` / ` (ch N-M)`. In `server.js` pass `{ names: deskNames(ctx.clients.get('foh')) }`; add `deskNames` to `src/ai/tools.js`.
- [ ] **Step 4: Run** `npm test` — expected: all pass, including the "every Ask example is understood" test.
- [ ] **Step 5: Commit** `git commit -m "The simple reader finds channels by the names on the desk"`.

### Task 3: Hand off and open PR 1

- [ ] **Step 1:** Run `node scripts/dev.js` (data in the scratchpad: `BRIDGE_DATA=<scratch>/data-dev`), rename FOH ch 13 on the sim through Ask ("rename ch 13 to Alexa", apply with PIN `1234`), then ask "mute Alexa" and check the plan names channel 13 as Alexa.
- [ ] **Step 2:** Use the handoff skill: `docs/status.md` (what changed, verified against the simulator only, what to try at church: ask about a renamed channel by its new name), note in Recent work.
- [ ] **Step 3:** Push `claude/desk-names`, open the PR "Ask uses the names on the desk". Wait for CI and the owner's merge before Task 4.

## PR 2: Ask as a conversation; four sections

Before Task 4: `git switch claude/ask-at-centre && git rebase main`.

### Task 4: Four-item side menu; Status absorbs Levels; Start up and Troubleshoot become panels on Ask

**Files:**
- Modify: `web/index.html` (header, `nav.tabs`, `#consoles`, `#alerts`, every `section.panel-tab`)
- Modify: `web/style.css`
- Modify: `web/app.js` (`showTab`, the `showTab('troubleshoot')` calls at ~557 and ~1181, `showTab('status')` at ~1203, status rendering into the header)
- Modify: `.claude/skills/taste/check.cjs` (open the menu on phones before clicking a `[data-tab]`; screenshot Ask with each panel opened as `ask-startup-<w>.png`, `ask-trouble-<w>.png`)
- Test: `test/parse.test.js` chips test still finds the chips (update its regex if the markup changes)

**Interfaces:**
- Produces: menu items `data-tab` = `ask`, `status`, `history`, `setup`, in that order, labelled Ask, Status, History, Settings. `showTab(t)` keeps its signature; `status` loads channels and levels, `ask` loads `loadAskWho`.
- Produces: `<details id="panel-startup">` (summary "Start up") and `<details id="panel-trouble">` (summary "Something wrong?") inside `#tab-ask`, above the thread, holding today's `#tab-startup` and `#tab-troubleshoot` contents unchanged. Opening one runs `loadStartup()` / `loadTroubleshoot()`. Open state kept in localStorage keys `panel-startup`, `panel-trouble`.
- Produces: `openPanel(id: 'startup'|'trouble')`: shows Ask, opens the panel, scrolls to it. Replaces every `showTab('troubleshoot')`; `openCheck(query)` uses it; `#alerts-open` uses it.
- Produces: `#menu-btn` (phones only) toggling `body.menu-open`; picking a menu item or Escape removes it.

- [ ] **Step 1:** Header: title, `#status-line` (per console: dot + label + word from `WORD` in `app.js`), the existing `#unlock-bar`, `#menu-btn` ("Menu", hidden at ≥ 820px). Drop the long `.sub` sentence. `#consoles` moves to the top of `#tab-status`; `#alerts` stays above `main`, visible in every section, its button text "Check it".
- [ ] **Step 2:** `#tab-status`: console cards, today's channel table, then today's `#tab-levels` contents under an `<h2>Levels</h2>`. Delete the empty `#tab-levels`, `#tab-startup`, `#tab-troubleshoot` sections.
- [ ] **Step 3:** The two `<details>` panels in `#tab-ask`, folded by default, 44px summaries, open state remembered.
- [ ] **Step 4:** Layout: at ≥ 820px a left column (about 200px) with the menu as a vertical list; below 820px a drawer opened by `#menu-btn`. Reuse `.tab` / `.tab.on`.
- [ ] **Step 5:** The page opens on `ask`; with `status.needsSetup` it still opens `setup`.
- [ ] **Step 6:** Update `check.cjs` as listed above. Run `npm test`, `node scripts/dev.js`, and `node .claude/skills/taste/check.cjs http://localhost:8787 taste-out 1234`. Expected: no FAIL. Look at the 390 screenshots. By hand: every Start up button, the Waves checks, a scene recall plan, each troubleshoot problem, a Levels fader move and apply all still work.
- [ ] **Step 7: Commit** `git commit -m "Four sections: Ask with Start up and troubleshoot panels, Status with Levels"`.

### Task 5: Every reply is a message, plans inside them

**Files:**
- Modify: `web/index.html` (`#tab-ask`: remove `#ask-reply` lists and `#ask-msg`; thread, empty state, fixed type box)
- Modify: `web/app.js` (the `/* ask */` block, `renderPlan`, the apply handler, `showResult`, the places Start up, the Scenes card and the troubleshoot fix call `renderPlan`)
- Modify: `web/style.css` (`.bubble`, thread, sticky form)

**Interfaces:**
- Consumes: `/api/ask` response as today (`kind`, `answer`, `understood`, `notUnderstood`, `refused`, `alreadySo`, `plan`, `query`, `by`, `notice`, `conversation`, `looked`, `replacedPlans`); `openPanel` from Task 4.
- Produces: `bubble(cls, text, ...extra) -> HTMLElement` keeps its signature; replies get a `.plan-anchor` child when they carry a plan.
- Produces: `planReply(p, from: string, say: string)`: adds a reply bubble (meta line `from`, text `say`) to the thread, calls `renderPlan(p, bubble)`, scrolls to it. Start up uses it with `from` "Start up" and say `"<plan title>: here's the plan. Nothing has changed yet."`, the Scenes card with "Scenes", the troubleshoot fix with "Something wrong?"; each then folds its panel.
- Produces: `renderPlan(p, container)` where `container` is any element holding a `.plan-anchor`. When the plan card leaves a reply bubble for a newer one, the old bubble gets "Replaced by a newer plan below." Levels on Status keeps calling it with its section.

- [ ] **Step 1:** Thread: your messages right, replies left, newest at the bottom; form fixed at the bottom of Ask with the textarea and one primary "Send"; Enter sends, Shift+Enter new line. Empty state: the sentence from the spec, `#ask-who`, the chips; tapping a chip sends it.
- [ ] **Step 2:** On send: your bubble at once and a "Looking at the consoles…" reply, replaced by the answer. Errors (wrong PIN, 429, network) replace it with the error text and what to do. Scroll to the newest message.
- [ ] **Step 3:** Simple-reader replies become one bubble: today's `say` sentence, then "Understood", "Not understood", "Already so" lists only when non-empty. `kind: 'troubleshoot'` gets an "Open the check" button calling `openCheck(r.query)`. Meta line: `Simple reader`, or the provider name plus "looked at the consoles N times".
- [ ] **Step 4:** Typed answers with `plan`, Start up, the Scenes card and the troubleshoot fix all go through `planReply`. After Apply, the `#result-card` (with Undo) appears as the next reply when the plan was in the thread. "New conversation" at the top of the thread clears it and shows the empty state.
- [ ] **Step 5:** Run `npm test`, dev server, taste check. By hand at 390 wide: "mute the kick" → plan in the reply → PIN `1234` → Apply → result and Undo as next reply → Undo. Start up English → Build the plan → plan appears in the thread, panel folds. Expected: no FAIL; PIN box reachable above the fixed type box.
- [ ] **Step 6: Commit** `git commit -m "Ask is a conversation, with each plan inside its reply"`.

### Task 6: Keep the thread across a reload

**Files:**
- Modify: `web/app.js`

**Interfaces:**
- Produces: sessionStorage key `ask-thread`: `{ conversation: string|null, messages: Array<{ who: 'q'|'a', text: string, meta?: string, hadPlan?: boolean }> }`, at most the last 40 messages.

- [ ] **Step 1:** Save after each message; on load rebuild the bubbles and keep `conversation`. A restored reply with `hadPlan` shows "This plan was not kept after the page reloaded. Ask again to see it." "New conversation" clears the key.
- [ ] **Step 2:** If the server answers with a different `conversation` id (its 15 minutes ran out), keep the visible thread and use the new id.
- [ ] **Step 3:** Run `npm test`; by hand: ask two things, reload, see both; New conversation, reload, empty state.
- [ ] **Step 4: Commit** `git commit -m "Ask keeps the conversation when the page reloads"`.

### Task 7: Hand off and open PR 2

- [ ] **Step 1:** Run the taste skill fully and look at every phone screenshot; fix FAILs and cheap NOTEs.
- [ ] **Step 2:** Handoff skill: `docs/status.md` (simulator only; at church try Ask, both panels and Levels on a phone at the desk), `docs/roadmap.md` (Ask at the centre: the page is now Ask, Status, History, Settings; Start up and troubleshoot are panels on Ask; Levels is on Status; flows still wait on their decision), `docs/design.md` and `docs/church-setup.md` wherever they name the old tabs, the README's page description, `CLAUDE.md`'s first line list of sections.
- [ ] **Step 3:** Push `claude/ask-at-centre`, open the PR "Ask as a conversation; four sections", attach phone screenshots.
