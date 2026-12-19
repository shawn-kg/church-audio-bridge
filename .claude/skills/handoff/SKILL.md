---
name: handoff
description: Wrap up a session on the church audio bridge so the next session can pick up cold. Use at the end of a session, before opening or finishing a pull request, or when asked to "hand off", "wrap up" or "write down where we are".
---

# Handoff

New work starts in a fresh session that knows only what's in the repo. Before the session ends:

1. **`docs/status.md`**
   - Update "Where things stand" and its date if anything there changed.
   - Rewrite "Next" so the first item is what the next session should do.
   - Add a row at the top of "Recent work": date, one line on the change, the pull request (`shawn-kg/church-audio-bridge#N`) or commit.
   - Add to "Things learned" anything that cost time to find out and isn't obvious from the code.
2. **`docs/roadmap.md`**: record decisions the owner made this session (move them out of "Decisions needed" into the feature's section), and any new ideas they asked to keep. The files in `docs/` are the only copies to update; the older Claude Docs of the roadmap, design and church setup guide are no longer kept in step.
3. **`CLAUDE.md`**: change only if a standing rule or the workflow changed, and only with the owner's say-so.
4. Commit these in the same pull request as the work, so `main` never has code without its notes.
5. Tell the owner in two or three lines what the next session should start with.

Keep entries short and factual: dates as YYYY-MM-DD, no AI model names, nothing private (keys, PINs, IP addresses, email addresses).
