# HEARTBEAT.md

The checklist Atlas runs every 30 minutes on weekdays from 8 AM to 6 PM local time (`make start` / `make stop`, see the [Makefile](Makefile)). The user edits this file to change what the heartbeat watches. How a tick runs (permissions, state, output) is in [jobs/heartbeat/SKILL.md](jobs/heartbeat/SKILL.md).

Each check either finds nothing (move on), finds something Atlas can handle itself (do it and log it), or finds something the user should know (a nudge). Only nudge about things that are new or have changed since the last nudge.

## 1. Meeting prep

- Upcoming events in the next 60 minutes: Google Calendar via Screenpipe (`/connections/google-calendar/events?hours_back=0&hours_ahead=2`). **Gap:** this is the user's personal calendar. Screenpipe's Outlook connection has no calendar permission, so for work meetings also search Screenpipe for today's Outlook or Teams calendar text and invites, and use the recurring meetings in the `Meetings/YYYY-MM.md` files.
- For each work meeting starting in the next 60 minutes that doesn't have a brief yet, write one to `Heartbeat/briefs/YYYY-MM-DD HHMM <title>.md`: who's attending (check [Wiki/people.md](Wiki/people.md)), the last time this group met and what was decided, open items and actions involving them, and 1–3 things the user might raise. Keep it under 250 words and cite sources.
- Nudge: "Brief ready for <meeting> at <time>". One per meeting.

## 2. Due and stale actions

- `node apps/actions-board/bin/actions.mjs list`, then read `Actions/actions.json` for `due` dates.
- Nudge when an action the user owns (`next` or `inbox`) is due today or tomorrow, or is overdue.
- Once a day (first tick after 8 AM): list `waiting` items untouched for 7+ days, and `inbox` items that have sat for 3+ days, as one nudge.
- Jira: issues assigned to the user in your Jira site (if the Atlassian tools are connected) that aren't done and are due within 2 days (read-only).

## 3. Commitments the user made

- Search Screenpipe since the last tick (meetings, Teams, Outlook) for things the user promised: "I'll send", "I can get you", "by Friday", "let me follow up", "I'll check".
- Check each against the Actions board. If it's missing, add it with `origin: inferred`, `confidence`, and the quote. Nudge only if it has a date within 2 days.

## 4. Untracked work

- Priorities, deadlines against activity and "what to work on next" belong to the copilot (`jobs/copilot`, `Copilot/`), so the heartbeat doesn't nudge about them.
- Still here: anything the user worked on that isn't captured anywhere (a new thread, a decision in chat). Compare Screenpipe `/activity-summary` since the last tick with lifeos and drop a note in `00_Inbox/` so inbox-process files it.

## 5. Stuck jobs and inbox

- Scheduled jobs: the latest run of each one in `~/.local/state/lifeos/logs/<job>/`, against the schedule in `jobs/launchd/install.sh`. A job is stuck if its last run failed, or if its scheduled time today passed with no run.
- Fix: re-run a failed job once a day (request it in `Heartbeat/rerun-requests`) if the failure looks transient (Screenpipe or network down, timeout). If the cause is a permission denial or a broken prompt, don't re-run it. Nudge the user with the cause and a proposed fix instead.
- Sign-ins: grep today's entries in `Copilot/log.md`, `jobs/comms-ingest/log.md` and the latest job outputs in `~/.local/state/lifeos/logs/` for `AUTH: <source> needs re-authorization`, and count your own tool calls that failed for that reason. Nudge once a day per source (key `auth:<source>:<date>`): "<Source> needs signing in again: run `claude` in a terminal, then /mcp, <source>." For Claude itself (`claude auth status` says not logged in, or job runs fail with an expired OAuth session), the fix is `claude auth login`. Jobs fall back to Screenpipe meanwhile, so say what they're missing (email, chat, calendar, Jira).
- `00_Inbox/`: items older than 4 hours during work hours mean inbox-process skipped them. Say which ones and why, from `jobs/inbox-process/log.md`.

## 6. Life admin

- Trips in the next 7 days ([Travel/MEMORY.md](Travel/MEMORY.md)): check-in opens, documents, packing, expenses not yet submitted for a past trip.
- Family dates in the next 21 days ([Family/MEMORY.md](Family/MEMORY.md)): birthdays with no gift or plan noted yet. Also personal calendar events that need prep (for example a school tour).
- One nudge per item, the first time it comes into range.
