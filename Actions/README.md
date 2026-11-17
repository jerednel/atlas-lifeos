# Actions

`actions.json` holds every action pulled from the user's meetings and notes, organized GTD-style. The board at http://localhost:4747 (`apps/actions-board/`) displays and edits it, and the `actions-extract` job (`jobs/actions-extract/`) fills it.

## Who writes what

- **The job** adds actions and owns the extraction fields: `owner`, `mine`, `origin`, `confidence`, `source`, `jira` (a snapshot with its sync time), `suggest`, and the result of an approved `jira_sync`. It writes only through `apps/actions-board/bin/actions.mjs`, never by editing the file.
- **The user (the board)** owns `title`, `gtd`, `notes`, `due`, `context`, `waiting_on`, `workstream`, Jira move approvals and link confirmations. The job never changes them once an action exists. If it thinks an action is done, it sets `suggest` and the user accepts or dismisses it.

## Lists (`gtd`)

| List | Meaning | How actions arrive |
| :---- | :---- | :---- |
| inbox | Not yet clarified | New actions the user owns, plus quick captures |
| next | Next steps the user owns | Moved by the user |
| waiting | Someone else owes the user something | New actions owned by others that come back to the user or block their work |
| review | Done on the user's side, waiting on review | Moved by the user |
| someday | Not now | Moved by the user |
| reference | Other people's actions, kept for search | New actions owned by others that don't involve the user |
| done | Finished | Moved by the user (or by accepting a job suggestion) |

## Origin

- **explicit**: listed as an action item in the source (a meeting's Action items, Fellow action items, a MEMORY Open Item). Fellow items are AI-detected unless accepted in Fellow.
- **inferred**: a commitment or clear next step the job read from the source text, with `confidence` (high, medium or low) and the quote it came from.
- **captured**: typed into the board by the user.

## Jira moves

When the user moves a card with a confirmed Jira link to In Review or Done, the board asks whether to update the ticket too. If they say yes, the action gets `jira_sync: { target, status: "pending" }`. On its next run the job applies it (Done goes through In Review first) and sets the status to `applied` or `failed`. Moving the card to another list before then cancels the update. Suggested links never sync until the user confirms them in the drawer. This is the one exception to the propose-only Jira rule in Work/AGENTS.md.

Jira snapshots go stale between runs. For current ticket status, check Jira itself (see Work/AGENTS.md).
