# Ask at the centre: design

_2026-12-26. Agreed with the owner after the first church test. Covers the first step of "Direction: Ask at the centre" in `docs/roadmap.md`. Flows come later._

## Why

At church Ask worked for renames and setting things up, but it felt clunky, and it sometimes got channel names wrong (it said the red mic was named "Red" when the desk's scribble strip said something else, and only got it right later). The owner wants Ask to be the main thing: a volunteer at the desk just says what they need, in a conversation like an AI chat app. Status, Settings and the other tabs become options in a menu at the side.

## Goals

- Ask is the first and main screen: one conversation, newest message at the bottom, type box fixed at the bottom.
- Every reply is a message in the thread, whether it came from the AI or the simple reader. No separate "Understood / Not understood" lists.
- A plan shows inside the reply that made it, with its Review/Apply step there. The result of Apply (what changed, what was read back, Undo) is the next message.
- Status, Start up, Levels, Troubleshoot, History and Settings move to a side menu. On a laptop or iPad it is a column on the left; on a phone it opens from a menu button in the header.
- Ask uses the names on the desk. The stage list in `src/knowledge/setup.js` only explains what each channel is.

## Non-goals

- Flows (saved buttons). They wait on the roadmap's decision about when Ask suggests one.
- Moving Start up, Levels and Troubleshoot onto one shared plan path in the code.
- Any change to the safety rules: the PIN, plan review, the Sunday lock tick, readback and undo all stay exactly as they are.

## Anti-goals (a failure even if it works)

- A volunteer can't tell whether a console is connected, or whether the page is unlocked, without opening the menu.
- A plan could be applied without being seen in full.
- The page gets harder to use on a phone in a dark booth.

## Approaches

1. **Chat first, other sections in a side menu (chosen).** The Ask conversation fills the page; the other tabs become menu items opening the same sections as today. Matches the owner's request and the roadmap, and reuses the existing sections almost unchanged.
2. Ask at the top, the other sections stacked below it on one long page (the roadmap's first sketch). Rejected: the conversation and the sections compete for the same scroll, and the owner asked for a side menu.
3. Keep the tabs, make Ask the first tab and restyle it as chat. Rejected: it doesn't make Ask the main thing; Status would still look like an equal.

## The design

**Header (always visible).** Title, a small status line with a dot and word per console ("FOH Connected · Monitor Not answering"), the lock state ("Locked" + Unlock, or "Unlocked until 3:40 pm"), and on phones the menu button. Any "Heads up" (for example a muted DCA) shows as a message-like banner above the conversation, with its button. _(Builder's call: keeping the connection dots in the header goes slightly beyond "status in the menu"; it guards against the first anti-goal. The full Status section with the channel table is in the menu.)_

**Side menu.** Ask (the conversation), Status, Start up, Levels, Troubleshoot, History, Settings. Picking one shows that section in the main area; Ask is the default and where the page opens, except on a fresh install with no team PIN, which opens Settings as today. On phones the menu is a drawer that closes after picking.

**The conversation.**
- Empty state: one line on what Ask can do, which AI answers (or "simple reader"), and example chips. Tapping a chip sends it.
- Your messages on the right, replies on the left, each reply with a small muted line saying who answered (Gemini, Groq or Simple reader).
- While waiting, a "Looking at the consoles…" reply placeholder sits in the thread.
- The simple reader's understood / not understood / already so become the reply's own sentences and short lists.
- A reply with a plan carries the plan inside it (the same plan list and Apply controls the page has today, including the Sunday tick and PIN). Apply posts a result message under it with Undo. Only the latest plan can be applied; older ones show as "replaced".
- A Troubleshoot request answered by the simple reader shows a reply with an "Open the check" button rather than jumping away.
- Errors are replies too ("Wrong team PIN — try again"), so the thread never jumps.
- "New conversation" in the header of the thread clears it. The thread is kept in the browser (sessionStorage) across a reload; the server keeps the AI side for 15 minutes as today, and a reload after that starts the AI fresh but keeps the visible thread.

**Channel names (separate small pull request, first).** `get_setup` in `src/ai/tools.js` reads the desk's live name for each channel and returns it as `name`, with the stage list's entry as `stage_name` (what it is). In-ears and wedges carry the live name of their person's channel as well. The system prompt says the desk's name is the name to use. The simple reader matches a name against the desk's names first, then the stage list. Tests: a channel renamed on the simulator is found by its new name in Ask.

## Left to the builder

- Exact layout widths, menu breakpoint, icons (no images; text or CSS only, no dependencies).
- How plan rendering is shared between the conversation and the other sections (Start up, Levels and Troubleshoot still show their plans in their own section).
- Taste check at 390, 820 and 1280 wide must pass; the CI `ui` job runs it.
