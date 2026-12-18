---
name: taste
description: Check the bridge's web page (web/index.html, app.js, style.css) for looks and ease of use, as a volunteer at the sound desk would meet it on a phone, iPad or laptop. Use after any change to the page, before pushing, or when asked to review, polish or "taste-check" the UI.
---

# Taste check for the bridge page

The people using this page are church volunteers in a dark booth, often on a phone, sometimes mid-service.
The page has to look calm, read at a glance, and never leave them wondering what to press next.
Judge every screen against that person, not against a designer.

## 1. Run the automatic check

```bash
node scripts/dev.js &          # simulated consoles on http://localhost:8787 (data in ./data-dev)
node .claude/skills/taste/check.cjs http://localhost:8787 taste-out 1234
```

The third argument is the team PIN; the check sets `1234` if the dev data has none.
It screenshots every tab, locked and unlocked, at 390 (phone), 820 (iPad) and 1280 (laptop) wide,
into `taste-out/` (git-ignored), with `report.json` beside them. It exits 1 on any FAIL:

| Check | Fails when |
|---|---|
| overflow | the page scrolls sideways (tables inside `.table-wrap` may scroll on their own) |
| tap | a button, select, input, summary or block link is under 40px tall; under 44px is a NOTE. A checkbox counts its whole label |
| label | an input or select has no label, or a button has no words |
| contrast | text is under 4.5:1 against its background (3:1 for large text) |
| js-error | the page throws or logs an error |

Small text (under 12px) is a NOTE. Fix every FAIL. Fix NOTEs where it is cheap.

## 2. Look at the screenshots

Open the phone ones first; that's where most problems are. Go through this list for each tab:

**Finding your way**
- After tapping a tab, does its own content show on the first screen, without scrolling past the header?
- Is it obvious which tab is selected, and is the lock state ("Unlocked until …" / "Locked") always visible?
- Does every card have one clear next step? There should be at most one `.btn.primary` per card, and it should be the safe, expected action.
- Can someone get back from every state (a plan, an error, a result) without reloading?

**Reading at a glance**
- Status uses colour *and* words (a dot plus "Connected", not just a dot). Red means stop or muted, amber means look, green means fine; don't use them for anything else.
- Numbers line up (monospace, right-aligned dB) and don't wrap mid-value ("+24 / dB").
- Headings say what the card is for, in the volunteer's words ("What's wrong?", not "Diagnostics").
- Long lists (Levels, History) can be skimmed: names first, detail muted.

**Words**
- Plain English, no OSC paths, no code names, no "error 409" on its own.
- Errors say what happened *and* what to do ("Wrong team PIN" → try again; "Set a team PIN in Settings first").
- A plan reads as sentences before Apply: what changes, on which console, from what to what.
- Anything that changes the console says so before it happens and confirms after.

**Looks**
- Same spacing, radius and button style everywhere. New pieces reuse `.card`, `.btn`, `.chip`, `.note` and the `:root` colours, not one-off styles.
- Nothing crowded against an edge at 390px; nothing stretched into one long line at 1280px.
- Dark everywhere: no white boxes, no bright default form controls.

## 3. Report

List the findings most serious first. Each one gets: the tab and width, what a volunteer would hit, and the fix (file and selector).
Then fix them, run the check again until it passes, run `node --test`, and look once more at the phone screenshots of whatever changed.
