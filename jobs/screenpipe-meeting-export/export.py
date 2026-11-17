"""Copy Screenpipe meeting summaries into the vault as raw-source pages.

One page per meeting: 01_Reference/Meetings/meeting-<id>.md. Pages are the
untouched Screenpipe summary plus a small header. Nothing else writes to them,
so they stay a faithful source (the "raw sources" layer of the LLM-wiki idea).

Run: python3 -I jobs/screenpipe-meeting-export/export.py
Safe to re-run: a page is only rewritten when its content changed, and pages
are never deleted (Screenpipe may prune old data; the vault copy is the archive).
"""
import json
import pathlib
import subprocess
import urllib.request
from datetime import datetime

VAULT = pathlib.Path.home() / "lifeos"
OUT = VAULT / "01_Reference" / "Meetings"
API = "http://localhost:3030"


def screenpipe_token():
    # Same lookup as AGENTS.md: the CLI isn't on PATH; its version is in receipt.json.
    cli_root = pathlib.Path.home() / ".screenpipe" / "cli"
    version = json.loads((cli_root / "receipt.json").read_text())["version"]
    cli = cli_root / version / "screenpipe"
    return subprocess.run([str(cli), "auth", "token"], capture_output=True, text=True, check=True).stdout.strip()


def fetch_meetings(token):
    url = f"{API}/meetings?start_time=2020-01-01T00:00:00Z&end_time=now&limit=10000"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.load(resp)
    return data.get("data", data) if isinstance(data, dict) else data


def fmt_time(iso):
    return datetime.fromisoformat(iso).strftime("%-I:%M %p") if iso else "ongoing"


def render(m):
    mid, title = m["id"], (m.get("title") or "Untitled meeting").strip()
    start = m.get("meeting_start")
    date = start[:10] if start else "unknown date"
    note = (m.get("note") or "").strip() or "_No summary captured in Screenpipe._"
    front = {
        "screenpipe_id": mid,
        "title": title,
        "date": date,
        "start": start,
        "end": m.get("meeting_end"),
        "app": m.get("meeting_app"),
        "aliases": [f"meeting {mid}", f"meeting id {mid}"],
        "source": "screenpipe",
    }
    yaml = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in front.items())
    when = f"{date} · {fmt_time(start) if start else ''}–{fmt_time(m.get('meeting_end'))}"
    return (
        f"---\n{yaml}\n---\n"
        f"# {title}\n\n"
        f"{when} · {m.get('meeting_app') or ''} · [Open in Screenpipe](screenpipe://meeting/{mid})\n\n"
        f"> Raw Screenpipe summary, copied verbatim by jobs/screenpipe-meeting-export. Don't edit; corrections go in the Meetings/ entries or topic pages.\n\n"
        f"{note}\n"
    )


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    meetings = fetch_meetings(screenpipe_token())
    created = updated = 0
    for m in meetings:
        path = OUT / f"meeting-{m['id']}.md"
        text = render(m)
        if path.exists() and path.read_text() == text:
            continue
        created += not path.exists()
        updated += path.exists()
        path.write_text(text)
    print(f"meetings={len(meetings)} created={created} updated={updated} dir={OUT}")


if __name__ == "__main__":
    main()
