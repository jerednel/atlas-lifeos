# Actions board

A local GTD board for the actions in `Actions/actions.json`. Data rules are in `Actions/README.md`.

## Run

```sh
cd ~/lifeos/apps/actions-board
docker compose up -d --build      # http://localhost:4747
```

Without Docker: `node server.mjs`. It needs Node 22 and has no npm dependencies.

The container mounts `~/lifeos/Actions` and listens on 127.0.0.1 only. When the extraction job updates the file, open tabs refresh within a couple of seconds.

## Use

- **Inbox → Process inbox** (`P`) walks through each new action and asks the GTD clarify question: next action, waiting for, done, someday, or not mine.
- Cards show where the action came from (meeting id and date), whether it was explicit or inferred (dashed border, confidence bars), and a Jira badge colored by status (dashed when the job only suggested the match).
- Click a card for details: notes, due date, context, waiting on, the source quote with Obsidian and Screenpipe links, and the Jira snapshot.
- Keys: `J`/`K` move, `Enter` open, `X` done, `N` `W` `S` `R` `I` move to a list, `1`–`6` switch lists, `C` capture, `/` search, `?` help.

## Files

- `server.mjs` serves the API and the static UI.
- `lib/store.mjs` does the locked, atomic read/modify/write, shared by the server and the CLI.
- `bin/actions.mjs` is the CLI the job uses (`list`, `add`, `jira`, `suggest`, `stamp`).
- `public/` holds the UI (vanilla JS and CSS, no build step).
