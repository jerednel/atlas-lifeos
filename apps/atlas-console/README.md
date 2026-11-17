# Atlas console

A local, Pip-Boy style front end for Atlas. It streams every job and heartbeat report, and it's the general chat into Atlas across all domains. Use Claude Code sessions for feature or work-item specific work.

## Run

Atlas is a native macOS app:

```sh
cd ~/lifeos
make app            # builds Atlas.app into ~/Applications
```

Open **Atlas** from Applications, Spotlight or the Dock. The app starts the console server itself and stops it when you quit (⌘Q). Closing the window keeps Atlas in the Dock. While Atlas is in the background, new reports, approval requests and finished replies show up as a Dock badge and macOS notifications. Click a notification to bring the window back. The app menu has **Open at Login**. Menus: ⌘1–⌘4 switch tabs, ⌘N starts a new thread, ⌘R reloads. Server log: `~/.local/state/lifeos/logs/atlas-console.log`.

The app is ad-hoc signed, so the first launch may need a confirmation in System Settings → Privacy & Security. Re-run `make app` after changing `macos/Atlas.swift`. UI changes in `public/` only need a reload (⌘R), and server changes need a quit and reopen. If nvm moves node, the app finds it again through your login shell.

For development there's also the browser version, `make console` (http://localhost:4748, Ctrl-C to stop). If it's already running, the app uses it instead of starting its own.

It needs Node 22 and your Claude Code login (it runs Claude Code through the Agent SDK). `make console` installs the one dependency on first run. It listens on 127.0.0.1 only. Set `LIFEOS` to point at a different vault (default `~/lifeos`).

## Tabs

- **COMMS**: chat with Atlas, and where the heartbeat talks to you. Each new heartbeat report lands in the thread as a message from Atlas with DO IT / SNOOZE / MORE buttons (✓ just dismisses). Atlas sees the nudge with your next message, so a one-word reply is enough. While Atlas is running, the jobs stop sending their own macOS notifications for reports; the app sends one instead, and failed runs still notify either way. In COMMS, chat with Atlas. It runs in `~/lifeos`, so AGENTS.md, SOUL.md and USER.md load, with the same tools as a Claude Code session. Anything that needs permission shows an amber authorization box: `Y` allow, `A` always this session, `N` deny. `Esc` interrupts. `/new` closes the thread and starts a fresh one.
- **NOTES**: today's daily note, Logseq-style, saved to `Daily/YYYY-MM-DD.md` in lifeos (the same file Obsidian's Daily Notes plugin opens). Markdown renders as you type, like Obsidian's live preview: headings grow, bold and italics show, `-` becomes a bullet, `- [ ]` becomes a checkbox you can click, and the syntax marks only show on the line you're editing. It saves half a second after you stop typing (⌘S saves at once) and commits the note to git once it's been quiet for 3 minutes, or when Atlas quits. ◀ ▶ move between days. Edits made in Obsidian show up within a few seconds; if both change the same note at once, the file on disk wins and your text goes to the clipboard. ⌘B and ⌘I wrap bold and italics, Enter continues lists, Tab indents.
- **TODAY** (the panel beside the note, in the NOTES tab): a live view of the day with no model calls. It shows tomorrow's top 3 picked last night; meetings from Screenpipe's calendar (personal and family; the Outlook work calendar isn't connected), with the heartbeat's brief attached when there is one; what you promised (board actions whose source quote reads like a promise); due and overdue; next actions; waiting-fors untouched 7+ days to chase (✓ marks one done, z hides it until tomorrow); and what's coming up this week. ⚙ sends an action to an agent (see AGENTS): it starts in lifeos with the action's details, gathers the context, reports what it found and recommends a next step; the row then shows ◉ AGENT and ⚙ reopens that agent instead of starting another. Hover a row, or focus the panel and use J/K: X done, N next, W waiting (asks on whom), Z hide until tomorrow, A agent, + or Enter adds it to the note as a plain bullet. Triage writes to the actions board through its own store. After 6 PM, or with the SHUTDOWN button, it shows done today and what slipped, and lets you pick tomorrow's top 3. WRITE SHUTDOWN TO NOTE appends all of that to today's note as plain text, never `- [ ]`, so actions-extract doesn't re-add board items. The globe column hides on this tab to make room.
- **FEED**: every run from `~/.local/state/lifeos/logs/<job>/` and every brief in `Heartbeat/briefs/` from the last 7 days. ● ok, ▲ alert (the report mentions a failure or denial), ✖ failed, ◌ running, ◆ brief, · silent (hidden by default). Click a signal to read it, or "ask Atlas about this".
- **SYS**: the latest run of each job.
- **MEM**: the short-term memory Atlas has in context right now.
- **AGENTS**: coding agents, each a real Claude Code or GitHub Copilot CLI session. Hover **+ NEW** to pick the engine (the form also has an ENGINE choice, and your last pick is the default for + NEW and for TODAY's ⚙). Rows show CC or GH. Copilot runs with `--allow-all-tools` (its safety judge reviews risky calls), loads AGENTS.md with its `@` imports, and reports status through `.github/hooks/atlas-agents.json`, which Copilot reads from lifeos and which only fires for sessions Atlas started. Its deny rules can't target force pushes or `gh pr merge` precisely, so only the rule-file protections carry over; slash commands, skills and MCP servers are Copilot's own. Everything below applies to both engines. Claude agents are the `claude` CLI in a terminal ( so slash commands, skills, plan mode and approvals are Claude Code's own). **+ NEW** takes a task and a repo (lifeos or any repo in `~/git`), cuts a worktree at `<repo>.worktrees/<slug>` on branch `agents/<slug>`, and starts `claude` in `~/lifeos` with the worktree added, so your rules and the Work workstation load. Agents run in auto mode, with the hard stops in `agents-denied-tools` (no force push, no `gh pr merge`, no `rm -rf`, no edits to Atlas's own rules). Jira and Confluence writes are allowed and governed by the propose-first rule in `Work/AGENTS.md`: the agent shows the exact change and applies it only after your yes. Normal pushes and draft PRs are allowed, since you're driving. Claude Code hooks report back, so the list shows WORKING, READY or NEEDS YOU, and COMMS gets a nudge with an OPEN button when an agent finishes or needs approval, unless you're already looking at it. DIFF shows everything changed since the worktree was cut. MERGE merges the branch into the main checkout's current branch, locally, never pushed. STOP hangs up the session; clicking a stopped agent in the list resumes it with its full history (agents also stop when Atlas quits). In the sidebar, hover a row to pin it to the top (★), rename it (✎, Enter saves), archive it (▣: hangs up and tucks it under ARCHIVED with its worktree and history kept; ↩ or RESUME brings it back) or delete it (✕, asks twice). Deleting removes the worktree and branch, with a third confirm if there's unmerged work; the Claude transcript stays in `~/.claude`. There's no cap on agents: like the Claude desktop app, only agents in use keep a process. One that's been READY for 30 minutes and isn't on screen is hung up automatically (`ATLAS_AGENT_IDLE_MIN` changes that); NEEDS YOU is never hung up. Agents sent from TODAY start without a worktree and cut one under `~/git` themselves if the work turns into code; DIFF and MERGE only show for agents with a worktree, and Delete doesn't touch worktrees the agent made itself. Copilot transcripts stay in `~/.copilot/session-state/`.

Themes: ◐ in the top right (or View → Next Theme, ⌘⇧T, in the app) cycles phosphor (green CRT), synthwave (pink and cyan on purple) and dracula (the flat editor palette, almost no CRT effect). The choice is remembered. Colours are tokens at the top of `style.css`, so a new theme is one more `:root[data-theme="…"]` block plus a terminal palette in `public/agents.js` and a name in `public/theme.js`.

Keys: `⌘1`–`⌘6` in the app (`⌥1`–`⌥6` in a browser) switch tabs, `/` jumps to the chat box.

## Memory

- **Short-term** (`lib/memory.mjs`): rebuilt from lifeos on every message. It covers the user's open, due and overdue actions, waiting-for items, dated lines in any MEMORY.md within 14 days, job reports from the last 36 hours, today's and yesterday's daily notes plus open `- [ ]` items from the last week, and the last conversation's summary. It goes into the system prompt at the start of the day, and is re-sent in a `<short-term-memory>` block whenever it changes.
- **Long-term**: everything else in lifeos. Atlas searches it with the Finding Facts steps in AGENTS.md when short-term memory doesn't have the answer.
- **Daily thread**: the first message after midnight (or `/new`) closes the previous thread. Atlas writes a summary to `Atlas/chats/YYYY-MM-DD.md`, files any durable facts per AGENTS.md, and commits. That summary feeds the next day's short-term memory. The summarizer may only edit files and run `git add`/`git commit`.

## Performance

- One Claude Code process per day's thread stays running, so replies don't pay a process launch. It starts as you begin typing, shuts down after 20 idle minutes, and resumes the same thread when needed. The first reply of a cold thread starts in about 3.5 s with warm-up; later replies in about 2.3 s, mostly model time.
- The CRT effects only animate transform and opacity, so the GPU composites them without repainting the glowing text. The globe batches its lines into a few strokes, runs at 15 to 30 fps, and stops while the window is hidden.
- Feed reports render their Markdown only when opened, and the server caches the job scan and the MEMORY.md file list.
- Testing without touching the live app: `ATLAS_STATE`, `ATLAS_LOGS`, `LIFEOS` and `PORT` point a second server at scratch copies.

## Files

- `server.mjs`: HTTP API, static UI, server-sent events.
- `lib/feed.mjs`: scans and watches job logs and briefs, classifies each run.
- `lib/chat.mjs`: the daily Claude Code session, permission prompts, rollover summaries.
- `lib/notes.mjs`: daily notes (read, save with conflict check, debounced git commit).
- `lib/today.mjs`: the TODAY panel's data, triage and shutdown.
- `lib/agents.mjs`: coding agents: worktrees, the `claude` terminals (node-pty, streamed over a WebSocket), hooks, diff, merge and remove. `agents-denied-tools` is their hard-stop list.
- `public/agents.js`: the AGENTS tab (xterm.js terminals).
- `public/theme.js`: the theme switch (loaded in `<head>` so there's no flash of the wrong theme).
- `lib/memory.mjs`: short-term memory and the console's standing instructions.
- `public/`: the UI (vanilla JS and CSS, no build step). `notes.js` is the NOTES editor (CodeMirror 6, loaded as ES modules from `node_modules` through the import map in `index.html`). `globe.js` draws the wireframe globe and oscilloscope, which react to Atlas thinking, talking, new signals and pending approvals.
- `macos/`: the native app. `Atlas.swift` is the window, server lifecycle, notifications and menus; `icon.swift` draws the icon; `build.sh` builds and installs it.
- `public/today.js`: the TODAY panel.
- State: `~/.local/state/lifeos/atlas-console/chat.json` (today's session id, transcript, "always" approvals and unseen nudges) `nudges-seen.json` (heartbeat reports already posted), `today-plan.json` (each day's top 3), `today-snooze.json` (hidden until tomorrow) and `agents.json` (each agent's task, worktree, branch, status, name, pin and archive flags; its Claude session id doubles as the agent id).
