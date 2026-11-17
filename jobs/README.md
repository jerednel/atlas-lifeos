# Jobs

Scheduled jobs that keep lifeos current. Each job is a folder with a `SKILL.md` (the prompt it runs). The prompts are agent-agnostic: any scheduler (Claude Code scheduled tasks, Codex, cron plus a CLI agent) can run them by pointing at the file, so edit the prompt here. Jobs should run in a fresh session with `~/lifeos` as the working directory (so AGENTS.md loads), and their final message goes to the user. A run with nothing to report replies `[SILENT]`; schedulers that support it should suppress delivery for that reply.

## How jobs run

Jobs run headlessly with the Claude Code CLI (`claude -p`) from macOS `launchd`, so no app has to be open. You need to be logged in to the Mac (a locked screen is fine). If the Mac is asleep at a scheduled time, the job runs once when it wakes.

- `jobs/launchd/install.sh` has the schedule table (each job is `weekdays` or `daily`). It generates a `com.lifeos.<job>` LaunchAgent for each job. Edit the table and re-run it to change schedules.
- `jobs/run-job.sh <job-id>` runs one job. It is also the way to test a job by hand. Output goes to `~/.local/state/lifeos/logs/<job>/<timestamp>.md`. The exit code goes next to it in `<timestamp>.exit`, and the [Atlas console](../apps/atlas-console/README.md) streams every run. Anything other than `[SILENT]`, and any failure, pops a macOS notification.
- Permissions: each job runs in `auto` mode. If your org's managed setting `allowManagedPermissionRulesOnly` is on, it ignores every allow rule outside managed settings (`--allowedTools`, `--settings`, project `settings.json`), so jobs can't use a hard allowlist anymore. Instead, `allowed-tools` lists the tools the job is meant to use and is passed to the agent as guidance, and the hard limits are deny rules: `jobs/denied-tools.common` (pushing, GitHub and Atlassian writes, editing job rules) plus the job's optional `denied-tools`. Other per-job files: `add-dirs` (extra folders it may touch), `precheck` (a cheap script; a non-zero exit skips the run without starting Claude) and `postrun` (runs after the agent, outside its sandbox). Path deny rules must use `Edit(//abs/path)`: they cover Write too, and `Write(path)` rules are ignored.
- Some org-managed Claude Code policies only allow their own MCP servers, so jobs reach Screenpipe through `jobs/bin/sp-get.sh` (read-only REST, token fetched at call time). GitHub goes through `gh` and `jobs/bin/gh-get.sh` (GET only).
- **fellow-ingest is not scheduled.** Fellow has no access path in the CLI under the org policy yet.

| Job | Schedule | What it does |
| :---- | :---- | :---- |
| inbox-process | Weekdays every 2h, 8:30 AM to 6:30 PM | Files everything in `00_Inbox/` into the right workstation, including meeting transcripts or notes from any tool (Fellow, Plaud, Pocket, Teams, etc.), which are matched to meetings already filed and added as addenda rather than duplicates (new sections, or a whole new workstation when a topic is clearly its own area), reconciles conflicting facts (updates when the new source is clearly newer, otherwise marks **conflicting:** and flags it), then moves originals to `01_Reference/Inbox Archive/YYYY-MM/`. Log: `jobs/inbox-process/log.md` |
| screenpipe-ingest | Every day, every 2h, 8 AM to 8 PM | Runs the meeting export, then files every Screenpipe meeting and activity since the last run wherever it belongs via the Routing Map (Work workstreams, Travel, Family, new workstations such as Health or Career when an area is ongoing), plus wiki pages. Health and finance are filed minimally (no balances, results or prescriptions). Passive browsing is logged, not filed. Log: `jobs/screenpipe-ingest/log.md`. |
| fellow-ingest | Not scheduled (no Fellow access in the CLI) | Pulls the day's Fellow meetings and files Work ones (or adds Fellow notes to meetings Screenpipe already filed) |
| actions-extract | Weekdays 7:00 PM | Pulls explicit and inferred actions from the window's meetings, Fellow notes, MEMORY Open Items and inbox drops into `Actions/actions.json` (the GTD board at http://localhost:4747), links them to Jira tickets (read-only), and suggests open actions that look done. Writes only through `apps/actions-board/bin/actions.mjs`. Log: `jobs/actions-extract/log.md` |
| heartbeat | Weekdays every 30 min, 8 AM to 6 PM. Own LaunchAgent, controlled by `make start/stop/restart/status/beat` in `~/lifeos` (not in install.sh) | Atlas's proactive tick: runs the `HEARTBEAT.md` checklist (meeting briefs, due and stale actions, the user's commitments, activity gaps, stuck jobs, life admin), files notes to `00_Inbox/`, adds inferred actions, re-runs a transiently failed job once a day (it writes `Heartbeat/rerun-requests`, and its `postrun` hands them to launchd), and nudges with up to 3 lines. Can't edit its own rules or permissions. State, briefs and log in `Heartbeat/` (gitignored). Skips the tick when the Mac has been idle 45+ min |
| screenpipe-meeting-export | Called by screenpipe-ingest, or by hand | Script, no LLM: copies every Screenpipe meeting summary verbatim to `01_Reference/Meetings/meeting-<id>.md`. Rewrites only on change, never deletes. `python3 -I jobs/screenpipe-meeting-export/export.py` |

## How it fits together

- Each job writes an audit trail: `jobs/fellow-ingest/log.md`, `jobs/screenpipe-ingest/log.md`.
- Jobs commit their lifeos changes to git at the end of each run.
- The jobs need the MCP servers they use (screenpipe, fellow, atlassian) connected in whichever agent runs them.

## Adding a job

1. Create `jobs/<job-id>/SKILL.md` with `name` and `description` frontmatter, then a self-contained prompt (each run starts with no memory). Say what to reply when there's nothing to report (`[SILENT]`).
2. Add `jobs/<job-id>/allowed-tools` (and `denied-tools` / `add-dirs` if needed), then test with `jobs/run-job.sh <job-id>`.
3. Add the job to the schedule table in `jobs/launchd/install.sh` and re-run it.
4. Add a row to the table above.
