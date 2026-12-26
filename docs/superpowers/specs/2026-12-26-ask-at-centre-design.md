# Ask at the centre: design

_2026-12-26. Agreed with the owner after the first church test. Covers the first step of "Direction: Ask at the centre" in `docs/roadmap.md`. Flows come later._

## Why

At church Ask worked for renames and setting things up, but it felt clunky, and it sometimes got channel names wrong (it said the red mic was named "Red" when the desk's scribble strip said something else, and only got it right later). The owner wants Ask to be the main thing: a volunteer at the desk just says what they need, in a conversation like an AI chat app. Fewer places to look: the page comes down to four sections.

## Goals

- The side menu has four items: **Ask, Status, History, Settings.** On a laptop or iPad it is a column on the left; on a phone it opens from a Menu button in the header.
- **Ask** is the first and main screen: one conversation, newest message at the bottom, type box fixed at the bottom. Above the conversation sit two collapsible panels:
  - **Start up**: today's Start up controls unchanged (load the starting point on the Stream Deck, English or Malayalam, who's playing, Build the plan; the Waves Mac checks and Turn on Waves; the Scenes card).
  - **Something wrong?**: today's Troubleshoot controls (the problem buttons, the person or channel picker, the checks in signal order, the hidden-mutes scan, the fix offer).
  Both start folded; the page remembers (per browser) if one is left open.
- Every reply is a message in the thread, whether it came from the AI or the simple reader. No separate "Understood / Not understood" lists.
- Every plan made on the Ask page, typed or from a panel, shows inside a reply in the thread, with its PIN and Apply there. The result of Apply (what changed, what was read back, Undo) is the next message.
- **Status** combines today's Status and Levels: the two console cards, the channel list per console, and the Levels mixes with their **hands-on faders** (drag, review, apply with the PIN) exactly as Levels works today.
- Ask uses the names on the desk. The stage list in `src/knowledge/setup.js` only explains what each channel is.

## Non-goals

- Flows (saved buttons). They wait on the roadmap's decision about when Ask suggests one.
- Teaching the AI or the simple reader to do Start up. The Start up panel does it, with or without an AI key.
- The bridge opening SuperRack. Turn on Waves behaves as today (it says so if SuperRack isn't open); who opens SuperRack is still a roadmap decision.
- Moving all plan-building onto one shared path in the code.
- Any change to the safety rules: the PIN, plan review, the Sunday lock tick, readback and undo all stay exactly as they are.

## Anti-goals (a failure even if it works)

- A volunteer can't tell whether a console is connected, or whether the page is unlocked, without opening the menu.
- A plan could be applied without being seen in full.
- Something that works today (a Start up step, a Troubleshoot check, a Levels fader, a scene action) can no longer be reached.
- The page gets harder to use on a phone in a dark booth.

## Approaches

1. **Chat first; Start up and Troubleshoot as collapsible panels on Ask; Status and Levels merged; History and Settings in the menu (chosen).** Owner's choice. Reuses the existing controls almost unchanged, so nothing that works today is lost, and keeps the hands-on faders for mix work.
2. Start up and Troubleshoot rebuilt as conversation steps (a quick button, the reply asks who's playing, then the plan). Rejected by the owner in favour of the panels; it is also more new work and needs the AI and reader to learn Start up.
3. Status made look-only, every change through Ask. Rejected by the owner: setting several people's mixes by hand is faster than typing each change.

## The design

**Header (always visible).** Title, a one-line console status ("FOH ● Connected · Monitor ● Not answering"), the lock state ("Locked" + Unlock, or "Unlocked until 3:40 pm" + Lock now), and on phones the Menu button. Any "Heads up" (for example a muted DCA) shows under the header on every section; its button opens Something wrong? on Ask. _(Builder's call, agreed with the owner in the sketch: the connection line stays in the header so it is always in sight.)_

**Menu.** Ask, Status, History, Settings. The page opens on Ask, except on a fresh install with no team PIN, which opens Settings as today. On phones the menu is a drawer that closes after picking.

**The conversation.**
- Empty state: one line on what Ask can do and that nothing changes until a plan is applied with the PIN, which AI answers (or "simple reader"), and example chips. Tapping a chip sends it.
- Your messages on the right, replies on the left, each reply with a small muted line saying who answered (Gemini, Groq, Simple reader, or the panel's name: "Start up", "Something wrong?").
- While waiting, a "Looking at the consoles…" reply sits in the thread.
- The simple reader's understood / not understood / already so become the reply's own sentence and short lists.
- A plan shows inside its reply. Only the newest plan can be applied; an older one shows "Replaced by a newer plan below."
- A Troubleshoot request typed in Ask and answered by the simple reader gets an "Open the check" button that unfolds Something wrong? with that check.
- Errors are replies too ("Wrong team PIN — try again"), so the thread never jumps.
- "New conversation" clears the thread. The thread is kept in the browser (sessionStorage) across a reload; plans are not restored. The server keeps the AI side for 15 minutes as today.

**Panels and the thread.** Building a plan in Start up or Something wrong? adds a reply to the thread ("Start up English: here's the plan. Nothing has changed yet.") holding the plan, scrolls to it, and folds the panel. The checks themselves (Mac checks, the troubleshoot results, the hidden-mutes scan) stay in their panel.

**Status.** Console cards, then the FOH/Monitor picker and channel table as today, then the Levels section as today (mix picker, strips, pending changes, review and apply). Plans from Levels stay on the Status page, as Levels does today.

**Channel names (separate small pull request, first).** `get_setup` in `src/ai/tools.js` reads the desk's live name for each channel and returns it as `name`, with the stage list's entry as `stage_name`. In-ears and wedges carry the live name of their person's channel as well. The system prompt says the desk's name is the name to use. The simple reader matches a name against the desk's names first, then the stage list. Tests: a channel renamed on the simulator is found by its new name in Ask.

## Left to the builder

- Exact layout widths, menu breakpoint, how the panels look folded (no images; text or CSS only, no dependencies).
- How plan rendering is shared between the thread and the Status page.
- Taste check at 390, 820 and 1280 wide must pass; the CI `ui` job runs it. Its list of tabs must change to the four sections and the two panels opened.
