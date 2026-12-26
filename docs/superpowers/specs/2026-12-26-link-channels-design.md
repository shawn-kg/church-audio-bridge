# Linking channels: design

_2026-12-26. Feature 2 in `docs/roadmap.md`. Status: waiting for the owner's approval of this document._

## Why

"Link the keys" should make two neighbouring channels a stereo pair, so a volunteer sets one side and both stay matched. (The why is our reading; the owner hasn't corrected it.)

## Decided by the owner

- Linking on their desks copies preamp settings, EQ, gate and compressor as well as level, mute and sends. That is accepted, not a reason to refuse.
- The rule "the AI never changes EQ, preamp gain, gate or compressor" is dropped, because the app will soon edit those. This feature doesn't add that editing; it comes with feature 4 (processing).

## Goals

- "Link 17 and 18", "link the keys", "unlink the keys" work in Ask with the AI and with the simple reader. FOH unless the request says monitor.
- The plan shows which channel is overwritten and what is copied, from the desk's own link preferences.
- Undo unlinks and puts both channels back, including preamp settings, EQ, gate and compressor.
- Levels shows a linked pair of channels as one fader.

## Non-goals

- Linking buses (it could merge two people's in-ear mixes), aux ins or matrices.
- Changing the desk's link preferences.
- Asking for EQ, gain, gate or compressor changes directly.

## Anti-goals

- A channel's settings are overwritten without the plan having said so.
- Undo says it put everything back when it didn't.
- 48V changes.

## Approaches

1. **Warn, save both channels first, then link (chosen).** Useful with the desks as they are set, and undoable. Costs a wider read just before linking.
2. Refuse when the desk would copy processing. Safest, but blocks every link on these desks.
3. Warn without saving the processing. Less work, but Undo couldn't restore EQ, gate and compressor.

## The design

**What can be linked.** Odd-even neighbours only (1-2 … 31-32); other pairs are refused with the reason. 7-8 on the monitor X32 is refused (7 is the booth talkback). Already linked or unlinked: Ask says so and makes no plan. One pair per plan, with no other changes in it.

**The plan.** For example:

> **Link Keys L + Keys R (17-18) on FOH**
> Keys R will be overwritten to match Keys L: preamp gain, EQ, gate, compressor, fader, mute and sends.
> ☐ I understand Keys R's own settings will be replaced

- The list comes from `/config/linkcfg` (preamp, EQ, dynamics, fader and mute), read when the plan is built and again at Apply. If it changed, nothing is sent and the plan must be made again. If it can't be read, no plan.
- The tick is always needed to link. The PIN and the Sunday lock work as today.
- If the names don't look like two sides of one thing (13-14 are Red and Green), the plan adds: "These look like two different sources. Linked, they share one level."
- If the preamp is copied on FOH, the plan adds that the monitor desk hears the gain change too, since it gets its inputs from FOH.
- If the two channels' 48V differ, linking is refused until the church test shows whether a link copies 48V.

**Applying.** In order: read and save both channels' settings (preamp, delay, high-pass, EQ, gate, compressor, pan, fader, mute, sends); if any can't be read, stop with nothing changed. Send the link. Read the link back, then both channels. The reply says what actually changed. If the link landed but the channels don't match, it says that too.

**Undo.** Unlink, confirm it, then restore each setting that differs from the saved copy and read it back. A setting changed by someone since the link is left alone and listed, as Undo does today. Undo never writes 48V; if it differs from before, the reply says so.

**Unlinking.** Both channels keep their current settings. Undo links them again and, as with any link, needs the tick.

**Safety rules in code.** Linking is its own kind of change, limited to `/config/chlink`. The wider addresses can be written only by Undo of a link, only for the two channels in its record. Ask's own list of editable settings doesn't grow.

**Levels.** A linked pair shows as one row, "17-18 · Keys L / Keys R", and only the odd channel is written, as for linked buses.

## Testing

The simulator learns channel links, link preferences and the copy, and holds the EQ, gate and compressor settings. Tests cover each refusal, the preferences changing before Apply, a failed read before linking, and Undo with and without later changes.

**To check on a spare pair at church, before using this on real channels:**

- [ ] The odd channel overwrites the even one
- [ ] A link sent over the network copies settings the way a link made at the desk does
- [ ] What each link preference covers, and whether 48V, delay, pan or names are copied
- [ ] Undo restores both channels

The first two are assumptions, and the exact link-preference addresses still need checking against Maillot's protocol document while building.

## Left to the builder

How the wider read is done (single reads or grouped), the wording of refusals, and where the new code sits.
