#!/usr/bin/env python3
"""Mirror the user's work calendar (events.json, written by the calendar-sync agent) to a
"Work" calendar in the user's Gmail. Standard library only; run with `python3 -I`.

  sync.py auth   one-time Google sign-in (opens a browser; you run it, not the job)
  sync.py sync   push events.json to the calendar (the job's postrun runs this)

Design: every event gets an id that is a hash of (start, end, title). A moved or renamed
meeting is therefore a delete plus an insert, and a re-run with no changes does nothing.
The job only ever touches events it created, on a calendar it created (scope
calendar.app.created), so it cannot see or change the rest of the Google account.
"""
import base64
import hashlib
import http.server
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timedelta, timezone

STATE = os.path.expanduser("~/.local/state/lifeos/calendar-sync")
CLIENT = f"{STATE}/client.json"   # OAuth "Desktop app" client downloaded from Google Cloud
TOKEN = f"{STATE}/token.json"     # refresh token; written by `auth`, never in the repo
CONFIG = f"{STATE}/config.json"   # remembers the id of the calendar we created
EVENTS = f"{STATE}/events.json"
CAL_NAME = "Work"
def _local_tz_name():
    """The IANA name of this Mac's time zone: ATLAS_TZ if set, else what /etc/localtime points at, else UTC."""
    if os.environ.get("ATLAS_TZ"):
        return os.environ["ATLAS_TZ"]
    try:
        return os.path.realpath("/etc/localtime").split("zoneinfo/")[1]
    except (IndexError, OSError):
        return "UTC"
TZ = _local_tz_name()
SCOPE = "https://www.googleapis.com/auth/calendar.app.created"
MAX_AGE = timedelta(hours=3)      # older than this = the agent failed; don't delete anything
API = "https://www.googleapis.com/calendar/v3"


# --- small HTTP helpers ------------------------------------------------------

def call(method, url, token=None, body=None, form=None):
    data, headers = None, {}
    if body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raise ApiError(e.code, e.read().decode(errors="replace")) from None


class ApiError(Exception):
    def __init__(self, status, text):
        super().__init__(f"HTTP {status}: {text[:300]}")
        self.status = status


def load(path):
    with open(path) as f:
        return json.load(f)


def save_private(path, obj):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=2)


# --- one-time sign-in --------------------------------------------------------

def client_settings():
    c = load(CLIENT)
    return c.get("installed") or c.get("web")


def auth():
    """Loopback OAuth with PKCE. Stores only the refresh token."""
    c = client_settings()
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    box = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            box["code"], box["state"] = q.get("code", [None])[0], q.get("state", [None])[0]
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"Signed in. You can close this tab.")

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    redirect = f"http://127.0.0.1:{server.server_port}"
    url = c["auth_uri"] + "?" + urllib.parse.urlencode({
        "client_id": c["client_id"], "redirect_uri": redirect, "response_type": "code",
        "scope": SCOPE, "access_type": "offline", "prompt": "consent",
        "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
    })
    print("Opening your browser. Sign in with the Gmail account that should hold the work calendar.")
    webbrowser.open(url)
    server.handle_request()
    if box.get("state") != state or not box.get("code"):
        sys.exit("Sign-in failed or was cancelled.")
    tok = call("POST", c["token_uri"], form={
        "client_id": c["client_id"], "client_secret": c.get("client_secret", ""),
        "code": box["code"], "code_verifier": verifier,
        "redirect_uri": redirect, "grant_type": "authorization_code",
    })
    if "refresh_token" not in tok:
        sys.exit("Google returned no refresh token. Remove the app at myaccount.google.com/permissions and retry.")
    save_private(TOKEN, {"refresh_token": tok["refresh_token"]})
    print(f"Saved {TOKEN}. Now run: python3 -I {os.path.abspath(__file__)} sync")


def access_token():
    c = client_settings()
    try:
        tok = call("POST", c["token_uri"], form={
            "client_id": c["client_id"], "client_secret": c.get("client_secret", ""),
            "refresh_token": load(TOKEN)["refresh_token"], "grant_type": "refresh_token",
        })
    except ApiError as e:
        if "invalid_grant" in str(e):
            sys.exit("Google sign-in expired (an app left in Testing mode expires after 7 days). "
                     "Publish the OAuth app, then re-run `sync.py auth`.")
        raise
    return tok["access_token"]


# --- the sync ----------------------------------------------------------------

def event_id(e):
    """Stable id from the content. Google ids allow only 0-9 and a-v; hex digits qualify."""
    key = f"{e.get('start') or e.get('date')}|{e.get('end', '')}|{e['title']}"
    return hashlib.sha1(key.encode()).hexdigest()


def to_google(e):
    body = {"id": event_id(e), "summary": e["title"], "status": "confirmed",
            "reminders": {"useDefault": False},   # Outlook already reminds; don't double up
            "extendedProperties": {"private": {"lifeosSync": "1"}}}
    if "date" in e:
        day = datetime.fromisoformat(e["date"]).date()
        body["start"], body["end"] = {"date": str(day)}, {"date": str(day + timedelta(days=1))}
    else:
        body["start"] = {"dateTime": e["start"], "timeZone": TZ}
        body["end"] = {"dateTime": e["end"], "timeZone": TZ}
    return body


def plan(desired_ids, existing_ids):
    """Pure diff: (ids to add, ids to delete)."""
    return sorted(desired_ids - existing_ids), sorted(existing_ids - desired_ids)


def calendar_id(token):
    """Find or create the dedicated calendar; remember its id."""
    try:
        return load(CONFIG)["calendar_id"]
    except (OSError, KeyError):
        pass
    cal = call("POST", f"{API}/calendars", token, {"summary": CAL_NAME, "timeZone": TZ})
    save_private(CONFIG, {"calendar_id": cal["id"]})
    print(f"Created calendar '{CAL_NAME}'.")
    return cal["id"]


def list_ours(token, cal, start, end):
    """Existing events this job created inside the window, as {id: event}."""
    found, page = {}, None
    while True:
        q = {"timeMin": start, "timeMax": end, "singleEvents": "true", "maxResults": 250,
             "privateExtendedProperty": "lifeosSync=1"}
        if page:
            q["pageToken"] = page
        r = call("GET", f"{API}/calendars/{urllib.parse.quote(cal)}/events?" + urllib.parse.urlencode(q), token)
        found.update({ev["id"]: ev for ev in r.get("items", [])})
        page = r.get("nextPageToken")
        if not page:
            return found


def sync():
    data = load(EVENTS)
    fetched = datetime.fromisoformat(data["fetched"])
    if datetime.now(timezone.utc) - fetched > MAX_AGE:
        sys.exit(f"events.json is stale (fetched {data['fetched']}); the Glean pull probably failed. Nothing changed.")
    desired = {event_id(e): e for e in data["events"]}
    if not desired:
        sys.exit("events.json has no events; refusing to wipe the calendar. Nothing changed.")

    token = access_token()
    cal = calendar_id(token)
    # Window edges are local dates; pad by a day so timezone offsets can't hide events.
    w_start = datetime.fromisoformat(data["window"]["start"]) - timedelta(days=1)
    w_end = datetime.fromisoformat(data["window"]["end"]) + timedelta(days=2)
    existing = list_ours(token, cal, w_start.strftime("%Y-%m-%dT00:00:00Z"), w_end.strftime("%Y-%m-%dT00:00:00Z"))

    add, delete = plan(set(desired), set(existing))
    base = f"{API}/calendars/{urllib.parse.quote(cal)}/events"
    for i in delete:
        call("DELETE", f"{base}/{i}", token)
    for i in add:
        try:
            call("POST", base, token, to_google(desired[i]))
        except ApiError as e:
            if e.status != 409:
                raise
            # We deleted this exact event earlier, so Google still holds its id as cancelled. Revive it.
            call("PUT", f"{base}/{i}", token, to_google(desired[i]))
    print(f"calendar-sync: {len(desired)} events, +{len(add)} added, -{len(delete)} removed, "
          f"{len(desired) - len(add)} unchanged.")


if __name__ == "__main__":
    cmds = {"auth": auth, "sync": sync}
    if len(sys.argv) != 2 or sys.argv[1] not in cmds:
        sys.exit(__doc__)
    cmds[sys.argv[1]]()
