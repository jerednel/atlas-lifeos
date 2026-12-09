# calendar-sync setup

Mirrors the Outlook calendar (via Glean) to a **Work** calendar in Gmail: titles and times only, next 30 days. Two halves: the agent pulls Glean into `events.json`, then `postrun` runs `sync.py`, which does all the Google writing. Nothing is scheduled until the one-time setup below is done (the `precheck` skips runs until `token.json` exists).

## One-time setup (about 10 minutes, you do this)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (any name), then **APIs & Services > Library > Google Calendar API > Enable**.
2. **OAuth consent screen**: External, add yourself as a test user, add the scope `.../auth/calendar.app.created`. Then **Publish app** (status "In production"). An app left in Testing mode makes Google expire the sign-in every 7 days; unverified-but-published is fine for one user, you just click through a warning once.
3. **Credentials > Create credentials > OAuth client ID > Desktop app.** Download the JSON.
4. Save it as `~/.local/state/lifeos/calendar-sync/client.json` (`mkdir -p` the folder first). It stays outside the repo.
5. Sign in: `python3 -I ~/lifeos/jobs/calendar-sync/sync.py auth` (browser opens; use the Gmail account that should hold the calendar). This stores only a refresh token.
6. Test by hand: `jobs/run-job.sh calendar-sync`. The first sync creates the **Work** calendar. Check `~/.local/state/lifeos/calendar-sync/sync.log`.

## How it behaves

- The scope `calendar.app.created` only lets this job see and change calendars it created. It can't read your personal Gmail events.
- Each event's id is a hash of start, end and title. A moved or renamed meeting is a delete plus an add. A run with no changes does nothing.
- Safety stops: if `events.json` is older than 3 hours (Glean failed) or has no events, the script changes nothing and notifies you.
- Reminders are off on the copies, so Outlook and Google don't both buzz.
- To stop: remove the line in `jobs/launchd/install.sh` and re-run it. To start over, delete the calendar in Google and `config.json`.

Tests: `python3 -I jobs/calendar-sync/test_sync.py`
