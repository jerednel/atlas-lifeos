---
name: process-reminders-inbox
description: Process the user's Reminders Inbox. Moves each new item to its GTD list (Next, or Waiting if it waits on someone), following Atlas's suggestion, and leaves anything unclear in Inbox. Use when they says "process my reminders inbox", "clear my inbox" or asks to sort their new reminders.
---

Reminders lists are the GTD stages (Inbox, Next, Waiting); the area is a tag that only the user can apply, because a script can't set Reminders tags. By default they processes the Inbox themselves using the "Suggest: Next · #Area" line in each reminder's notes. This skill is the "do it for me" version, so only run it when they asks.

1. Run `node apps/atlas-reminders/process.mjs --plan` and read the list. Each item has a `target` (Next or Waiting) and, if it should stay put, a `hold` reason.
2. Run `node apps/atlas-reminders/process.mjs --apply`. It syncs first, moves every item that has no hold, and syncs again so the board follows.
3. For items it held, look each one up in `Actions/actions.json` (title, source quote, origin) and decide only if the answer is obvious. If it is, say what you'd do and leave it for them; don't move held items yourself.
4. Reply briefly: how many moved to each list, and which stayed and why, in plain words. Say the area tags are still their to add. If they asked by text, keep to the texting rules: a few short sentences, no client company names or figures.

Never mark anything done, delete anything, or change dates. Moving an item between lists is the only thing this does.
