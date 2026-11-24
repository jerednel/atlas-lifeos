// WORK LOG pane on COMMS: one day's timeline of what the user did, newest first. It merges
//   - Worklog/YYYY-MM-DD.md: time blocks the worklog job writes from Screenpipe (work or personal),
//   - meetings (01_Reference/Meetings/meeting-N.md frontmatter),
//   - the work calendar the copilot saves (Copilot/calendar/YYYY-MM-DD.json), so meetings
//     still to come today show as UPCOMING and scheduled ones Screenpipe didn't record still appear,
//   - their git commits in ~/git (all branches, so agent worktrees count), by git's user.name
//     (or ATLAS_GIT_AUTHORS, comma-separated, if you commit under more than one name),
//   - actions they ticked done on the board.
import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { LIFEOS, readJson } from "./paths.mjs";
import { listRepos } from "./agents.mjs";

const run = promisify(execFile);
const AUTHORS = (() => {
  if (process.env.ATLAS_GIT_AUTHORS) return process.env.ATLAS_GIT_AUTHORS.split(",").map((s) => s.trim()).filter(Boolean);
  try { return [execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim()].filter(Boolean); } catch { return []; }
})();
// "- HH:MM–HH:MM · scope · Area · what", or the shorter "· scope · Area: what".
const BLOCK = /^- (\d\d:\d\d)\s*[–-]\s*(\d\d:\d\d) · (work|personal) · (?:([^·]+?) · (.+)|([^·:]+): (.+))$/;
const PERSONAL_AREAS = /^(Family|Travel|Health|Finance)\b/;
const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const localDate = (iso) => { const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

function blocks(date) {
  let text = "";
  try { text = fs.readFileSync(path.join(LIFEOS, "Worklog", `${date}.md`), "utf8"); } catch { return { items: [], through: null }; }
  const items = [];
  for (const line of text.split("\n")) {
    const m = line.match(BLOCK);
    if (m) items.push({ kind: "block", start: m[1], end: m[2], scope: m[3], area: (m[4] || m[6]).trim(), text: (m[5] || m[7]).trim() });
  }
  return { items, through: text.match(/<!-- covered through (\d\d:\d\d) -->/)?.[1] || null };
}

// Meeting files only need their frontmatter, so read the first few hundred bytes of each.
function meetings(date) {
  const dir = path.join(LIFEOS, "01_Reference/Meetings");
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.startsWith("meeting-")); } catch { return out; }
  const buf = Buffer.alloc(700);
  for (const f of files) {
    let head;
    try { const fd = fs.openSync(path.join(dir, f), "r"); head = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, 700, 0)); fs.closeSync(fd); } catch { continue; }
    if (!head.includes(`date: "${date}"`)) continue;
    const get = (k) => head.match(new RegExp(`^${k}: "?([^"\\n]*)"?$`, "m"))?.[1];
    const start = get("start"), end = get("end");
    if (!start) continue;
    out.push({ kind: "meeting", start: hhmm(start), end: end ? hhmm(end) : null, scope: "work", area: get("app") || "Meeting", text: get("title") || f, ref: `meeting id ${get("screenpipe_id")}` });
  }
  return out;
}

// Calendar events, minus the ones Screenpipe recorded (a recorded meeting starting within 15 min
// of an event is the same meeting; it gets the calendar title noted instead of a second row).
function calendar(date, recorded) {
  const saved = readJson(path.join(LIFEOS, "Copilot/calendar", `${date}.json`), null);
  const focus = saved ? null : readJson(path.join(LIFEOS, "Copilot/focus.json"), {});
  const list = saved?.meetings || (focus?.planned_on === date ? focus.meetings : null) || [];
  const mins = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  const out = [];
  for (const e of list) {
    if (!/^\d\d:\d\d$/.test(e.start || "")) continue;
    const same = recorded.find((m) => Math.abs(mins(m.start) - mins(e.start)) <= 15);
    if (same) { same.calendar = e.title; continue; }
    out.push({ kind: "calendar", start: e.start, end: e.end || null, scope: e.personal ? "personal" : "work", area: "Calendar", text: e.title });
  }
  return out;
}

// Many ~/git folders are clones of the same repo, so the same commit is kept once.
async function commits(date) {
  const seen = new Set(), out = [];
  if (!AUTHORS.length) return out;
  const repos = listRepos().filter((r) => r.name !== "lifeos"); // lifeos commits are mostly the jobs filing
  await Promise.all(repos.map(async (r) => {
    try {
      const { stdout } = await run("git", ["-C", r.path, "log", "--all", ...AUTHORS.map((a) => `--author=${a}`),
        `--since=${date} 00:00`, `--until=${date} 23:59:59`, "--format=%H%x09%aI%x09%s"], { timeout: 5000 });
      for (const line of stdout.trim().split("\n").filter(Boolean)) {
        const [hash, at, subject] = line.split("\t");
        if (seen.has(hash)) continue;
        seen.add(hash);
        out.push({ kind: "commit", start: hhmm(at), end: null, scope: "work", area: r.name, text: subject, ref: hash.slice(0, 7) });
      }
    } catch { /* not a repo, or no commits */ }
  }));
  return out;
}

function done(date) {
  const { actions = [] } = readJson(path.join(LIFEOS, "Actions/actions.json"), {});
  return actions.filter((a) => a.mine && a.completed && localDate(a.completed) === date).map((a) => ({
    kind: "done", start: hhmm(a.completed), end: null,
    scope: PERSONAL_AREAS.test(a.workstream || "") ? "personal" : "work",
    area: a.workstream || "Actions", text: a.title, ref: a.id,
  }));
}

// Built at most once a minute per day; the pane polls.
const cache = new Map();
export async function worklogView(date) {
  const hit = cache.get(date);
  if (hit && Date.now() - hit.at < 60_000) return hit.view;
  const { items, through } = blocks(date);
  const recorded = meetings(date);
  const all = [...items, ...recorded, ...calendar(date, recorded), ...(await commits(date)), ...done(date)]
    .sort((a, b) => b.start.localeCompare(a.start) || (a.kind === "block") - (b.kind === "block"));
  // Today, anything starting after now is still to come; the pane shows it above a NOW line.
  if (date === localDate(new Date().toISOString())) {
    const now = hhmm(new Date().toISOString());
    for (const i of all) if (i.start > now) i.upcoming = true;
  }
  const view = { date, through, items: all };
  cache.set(date, { at: Date.now(), view });
  return view;
}
