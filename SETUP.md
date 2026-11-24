# Setting up Atlas lifeos

For a Mac. Steps 1 to 4 get you a working Atlas; the rest are optional add-ons.

## 1. Prerequisites

- **macOS** with the Xcode command line tools (`xcode-select --install`), for building the Atlas app.
- **Node 22 or newer** (`brew install node` or nvm).
- **Claude Code CLI**, installed and signed in: `claude` should open a session in your terminal. Atlas's jobs and chat run on it.
- **git**.

Optional, each unlocks more (see step 6):

- [Screenpipe](https://screenpi.pe): records meetings and screen activity, which the jobs file into lifeos. Without it the meeting and activity jobs have nothing to read.
- GitHub Copilot CLI (`copilot`): a second engine for coding agents.
- `gh` (GitHub CLI), Docker (for the actions board), Obsidian (to browse the vault).

## 2. Clone to ~/lifeos

The jobs and apps expect the vault at `~/lifeos`.

```bash
git clone <this repo's URL> ~/lifeos
```

Then give it its own history, so your personal notes never go back to the template:

```bash
cd ~/lifeos && git remote remove origin
```

lifeos commits your notes locally as you work. Only add a remote if it's private and you're comfortable with everything in it.

## 3. Make it yours

Atlas reads these in every session, so fill them in first:

1. **`USER.md`**: who you are, your work, home, and how you like to work. Replace every `<...>`.
2. **`SOUL.md`**: Atlas's character. It works as is; edit the voice or limits if you like.
3. **`00_Resources/voice-principles.md`**: how you write, with two or three real messages you've sent.
4. **`Work/`**: rename the folder and its Routing Map row in `AGENTS.md` to your main project. If you use Jira, fill in the project key and site in `Work/AGENTS.md`.
5. **`AGENTS.md`**: skim the Preferences and Rules and change anything that isn't you. Add a Routing Map row for each new workstation (Atlas can create them: ask it to "create a Travel workstation").

Commit:

```bash
git add -A && git commit -m "Make lifeos mine"
```

## 4. Build the Atlas app

```bash
make app
```

This installs dependencies, builds `Atlas.app` and installs it in `~/Applications`. Open it from there or Spotlight. It starts its own local server on port 4748, and the menu has **Open at Login**. Allow notifications when macOS asks.

First run: COMMS chats with Atlas (`/new` starts a fresh thread) next to the WORK LOG timeline, FOCUS shows the copilot's work stack once the copilot job runs (WHAT NOW? runs it on demand), NOTES holds today's note and the TODAY panel, FEED/SYS show job runs once jobs are on, AGENTS runs coding agents. **◐** in the top right switches themes. Drag the splitters between panes to resize them. Prefer a browser? `make console`, then open http://localhost:4748.

## 5. Turn on the jobs

```bash
jobs/launchd/install.sh
```

This schedules the jobs in `jobs/launchd/install.sh`'s table as LaunchAgents (edit the table and re-run it to change times). They run while you're logged in, even with the screen locked, and catch up once after sleep. Logs go to `~/.local/state/lifeos/logs/<job>/`, and the FEED and SYS tabs show them.

The heartbeat has its own switch:

```bash
make start
```

`make stop`, `make status`, `make beat` (one tick now) and `make logs` control it.

The **copilot** is checked every 10 minutes on weekdays, but its `precheck` (a small Node script, no model call) only starts a run for the morning plan, after a meeting ends, at 4 PM, or when you've drifted from the top priority, so most checks cost nothing. Before it runs, skim `Copilot/AGENTS.md` (the priority model) and fill in `Copilot/WORKFLOWS.md` with how you actually work. The **worklog** and **comms-ingest** jobs need Screenpipe (step 6).

Jobs run Claude Code in auto mode. Their hard limits are in `jobs/denied-tools.common` (no pushing, no sending, no Jira or Confluence writes, no edits to Atlas's own rules); per-job `denied-tools` files add to it. See `jobs/README.md`.

## 6. Optional add-ons

- **Screenpipe.** Install it, let it record, and connect Google Calendar in Screenpipe if you want meetings in TODAY and the copilot's plan. Jobs read it through `jobs/bin/sp-get.sh` (read-only; the token is fetched from the Screenpipe CLI at call time and never stored).
- **Actions board.** `cd apps/actions-board && docker compose up -d --build`, then http://localhost:4747 (or `node server.mjs` without Docker). The actions-extract job fills it every weekday evening. For Jira links, set `JIRA_SITE=<yourco>.atlassian.net` in the board's environment.
- **Company search connector.** If your company has one for email, chat and calendar (for example a Glean MCP server), connect it in Claude Code. comms-ingest and the copilot use it before Screenpipe, because it sees every message and calendar entry rather than only what was on screen. Without one, they read Outlook and Teams from Screenpipe's capture and the calendar from Screenpipe's calendar connection. Its tool names are listed in each job's `allowed-tools`; swap them for your connector's. When it needs signing in again, the heartbeat nudges you once a day.
- **Jira and Confluence.** Connect the Atlassian MCP server in Claude Code. Jobs only read; interactive sessions and agents follow the propose-first rule (they show the exact change and wait for your yes).
- **Copilot agents.** With `copilot` installed and signed in, hover **+ NEW** in AGENTS and pick Copilot. Its status hook is already in `.github/hooks/atlas-agents.json`.
- **Obsidian.** Open `~/lifeos` as a vault. Point Daily Notes at `Daily/` with format `YYYY-MM-DD` so Obsidian and the NOTES tab share files. Capture loose notes into `00_Inbox/`.

## Org-managed Claude Code

If your company manages Claude Code settings, two things can differ:

- With `allowManagedPermissionRulesOnly`, allow rules outside managed settings are ignored. The jobs already handle this: they run in auto mode and use deny rules, which still apply.
- If only org-approved MCP servers are allowed, Screenpipe and Fellow MCP won't load in jobs. Jobs reach Screenpipe through its REST API instead, so that still works.

## Updating

Your vault has its own history, so pull template updates by hand: compare `apps/` and `jobs/` with a fresh clone and copy what you want. After changing anything in `apps/atlas-console/`, run `make app` again.
