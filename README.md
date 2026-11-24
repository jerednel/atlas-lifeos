# Atlas lifeos

A personal operating system for one person, run by an AI chief of staff called **Atlas**. It's a plain folder of markdown (works as an Obsidian vault) plus a few small apps and scheduled jobs:

- **Rules and facts as files.** `AGENTS.md` files say how Atlas behaves; `MEMORY.md` files hold current facts; `Wiki/` holds long-running topics, people and terms. Any agent (Claude Code, Copilot, Codex) that starts in this folder becomes the same Atlas.
- **Scheduled jobs** (`jobs/`): `claude -p` runs from macOS launchd that file your meetings and screen activity (from Screenpipe), process your inbox notes, file what changed in your work email and chat, keep an hourly work log, extract action items, a 30-minute **heartbeat** that nudges you about commitments, meetings, broken jobs and expired sign-ins, and a **copilot** that keeps a ranked stack of what you're driving and tells you what to do next.
- **Atlas console** (`apps/atlas-console/`): a Pip-Boy style native macOS app. Live feed of every job, a daily chat with Atlas beside a WORK LOG timeline of your day, a FOCUS tab with the copilot's ranked work stack, daily notes with a TODAY panel, and an AGENTS tab that runs real Claude Code or Copilot sessions in their own git worktrees. Three themes, resizable panes.
- **Actions board** (`apps/actions-board/`): a local GTD board for `Actions/actions.json`.

Setup takes about 20 minutes: see **[SETUP.md](SETUP.md)**.

## Layout

| Path | What it is |
| :---- | :---- |
| `AGENTS.md`, `SOUL.md`, `USER.md` | Atlas's rules, character, and its profile of you |
| `MEMORY.md` | Current state and pointers, one line per topic |
| `HEARTBEAT.md` | The heartbeat's checklist |
| `Work/` | A sample workstation (rename it to your project) |
| `Copilot/` | The copilot's rules (`AGENTS.md`), your workflows (`WORKFLOWS.md`), its stack (`focus.json`) and your FOCUS-tab overrides (`overrides.json`) |
| `Worklog/` | Hourly time blocks the worklog job writes |
| `Wiki/` | Topic pages, `people.md`, `glossary.md` |
| `00_Inbox/` | Drop notes here; the inbox-process job files them |
| `Daily/` | Daily notes (Atlas NOTES tab or Obsidian Daily Notes) |
| `00_Resources/` | Reference files such as your voice principles |
| `Actions/` | The actions board's data and rules |
| `jobs/` | Scheduled job prompts, the runner and launchd installer |
| `apps/` | Atlas console and actions board |

Originally built from Jeff Su's Cowork Toolkit ([coworkacademy.ai/toolkit](https://coworkacademy.ai/toolkit)).
