// Short-term memory: a compact picture of what's active right now, rebuilt from lifeos on demand
// and kept in Atlas's context. Long-term memory is everything else in lifeos, which Atlas
// searches with the Finding Facts steps in AGENTS.md when short-term memory doesn't have it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LIFEOS, CHATS, today, readJson } from "./paths.mjs";
import { latestFeed } from "./feed.mjs";

const AHEAD_DAYS = 14;  // dated MEMORY lines within this window count as "coming up"
const MAX_LINES = 25;

function addDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return today(d);
}

// Counts for the console's vitals panel.
export function actionStats() {
  const store = readJson(path.join(LIFEOS, "Actions/actions.json"), { actions: [] });
  const now = today(), soon = addDays(2);
  const mine = store.actions.filter((a) => a.mine && ["next", "inbox"].includes(a.gtd));
  return {
    open: mine.length,
    overdue: mine.filter((a) => a.due && a.due < now).length,
    dueSoon: mine.filter((a) => a.due && a.due >= now && a.due <= soon).length,
    waiting: store.actions.filter((a) => a.gtd === "waiting").length,
  };
}

function actionsSection() {
  const store = readJson(path.join(LIFEOS, "Actions/actions.json"), { actions: [] });
  const now = today();
  const soon = addDays(7);
  const mine = store.actions.filter((a) => a.mine && ["next", "inbox"].includes(a.gtd));
  const urgent = mine
    .filter((a) => a.due && a.due <= soon)
    .sort((a, b) => a.due.localeCompare(b.due))
    .map((a) => `- ${a.due < now ? "OVERDUE " : ""}${a.due} · ${a.title} (${a.id}${a.workstream ? `, ${a.workstream}` : ""})`);
  const waiting = store.actions.filter((a) => a.gtd === "waiting")
    .map((a) => `- waiting on ${a.waiting_on || a.owner}: ${a.title} (${a.id})`);
  return [
    `Open actions the user owns: ${mine.length} (board: Actions/actions.json, CLI apps/actions-board/bin/actions.mjs).`,
    urgent.length ? "Due within 7 days or overdue:\n" + urgent.join("\n") : "Nothing due within 7 days.",
    waiting.length ? "Waiting for:\n" + waiting.slice(0, 10).join("\n") : "",
  ].filter(Boolean).join("\n");
}

// Any line in any MEMORY.md that mentions a date in the next two weeks (trips, birthdays, deadlines).
// Finding every MEMORY.md means walking ~2,000 folders, so remember the list for a few minutes.
let memoryFiles = { at: 0, list: [] };
function listMemoryFiles() {
  if (Date.now() - memoryFiles.at < 5 * 60000) return memoryFiles.list;
  const list = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      if (name.name.startsWith(".") || name.name === "node_modules") continue;
      const p = path.join(dir, name.name);
      if (name.isDirectory()) walk(p);
      else if (name.name === "MEMORY.md") list.push(p);
    }
  };
  walk(LIFEOS);
  memoryFiles = { at: Date.now(), list };
  return list;
}

// Lines in any MEMORY.md that mention a date in the next two weeks, soonest first.
export function comingUp() {
  const from = today();
  const to = addDays(AHEAD_DAYS);
  const hits = [];
  for (const p of listMemoryFiles()) {
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      const dates = (line.match(/\b20\d\d-\d\d-\d\d\b/g) || []).filter((d) => d >= from && d <= to).sort();
      if (dates.length) hits.push({ date: dates[0], text: line.replace(/^[-*\s]+/, "").slice(0, 240), file: path.relative(LIFEOS, p) });
    }
  }
  return hits.sort((a, b) => a.date.localeCompare(b.date));
}

function comingUpSection() {
  const hits = comingUp().map((h) => `- ${h.text} [${h.file}]`);
  return hits.length ? hits.slice(0, MAX_LINES).join("\n") : "No dated items in the next two weeks.";
}

function feedSection() {
  const since = Date.now() - 36 * 3600000;
  const lines = latestFeed()
    .filter((e) => Date.parse(e.at) >= since && !["silent", "running", "empty"].includes(e.status))
    .slice(0, 12)
    .map((e) => {
      const first = (e.title || e.text.split("\n").find((l) => l.trim()) || "").slice(0, 200);
      const when = new Date(e.at).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
      return `- ${when} ${e.job} [${e.status}]: ${first}`;
    });
  return lines.length ? lines.join("\n") : "No job reports in the last 36 hours.";
}

// the user's own daily notes (Daily/YYYY-MM-DD.md, written in the NOTES tab or Obsidian):
// today's and yesterday's text, plus open "- [ ]" items from the last week.
function dailyNotesSection() {
  const dir = path.join(LIFEOS, "Daily");
  const read = (date) => { try { return fs.readFileSync(path.join(dir, `${date}.md`), "utf8").trim(); } catch { return ""; } };
  const parts = [];
  const now = read(today()), prev = read(addDays(-1));
  if (now) parts.push(`Today (Daily/${today()}.md):\n${now.slice(0, 3000)}`);
  if (prev) parts.push(`Yesterday (Daily/${addDays(-1)}.md):\n${prev.slice(0, 1500)}`);
  const open = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(-i);
    for (const line of read(date).split("\n")) {
      const m = line.match(/^\s*[-*+]\s+\[ \]\s+(.+)/);
      if (m) open.push(`- ${m[1].slice(0, 200)} (Daily/${date}.md)`);
    }
  }
  if (open.length) parts.push(`Open action items in daily notes (last 7 days):\n${open.slice(0, 20).join("\n")}`);
  return parts.join("\n\n");
}

function lastChatSummary() {
  try {
    const files = fs.readdirSync(CHATS).filter((f) => f.endsWith(".md")).sort();
    const last = files.filter((f) => f.slice(0, 10) < today()).pop();
    if (!last) return "";
    const text = fs.readFileSync(path.join(CHATS, last), "utf8").trim();
    return `From Atlas/chats/${last}:\n${text.slice(0, 2500)}`;
  } catch { return ""; }
}

// The copilot's stack (Copilot/focus.json), so "what should I work on?" in COMMS matches FOCUS.
// Only the parts that change the answer; the full file is one Read away.
function focusSection() {
  const f = readJson(path.join(LIFEOS, "Copilot/focus.json"), null);
  if (!f?.updated) return "";
  const open = (f.threads || []).filter((t) => t.status !== "done").slice(0, 8);
  return [
    `Updated ${f.updated} (${f.trigger || "?"}). Full stack, trails and sources: Copilot/focus.json; rules: Copilot/AGENTS.md.`,
    f.now ? `NOW: ${f.now.action}${f.now.why ? ` (${f.now.why})` : ""}` : "",
    ...open.map((t) => `${t.rank ?? "-"}. ${t.title} [${t.status}${t.deadline ? `, due ${t.deadline}` : ""}, ${t.progress ?? 0}%] next: ${t.next || "-"}`),
  ].filter(Boolean).join("\n");
}

export function buildShortTerm() {
  const now = new Date();
  const parts = [
    `# Short-term memory (built ${now.toLocaleString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })})`,
    "## Actions", actionsSection(),
    ...(() => { const f = focusSection(); return f ? ["## Copilot focus stack", f] : []; })(),
    "## Coming up (next 14 days, from MEMORY.md files)", comingUpSection(),
    "## Recent job and heartbeat reports (36h)", feedSection(),
  ];
  const daily = dailyNotesSection();
  if (daily) parts.push("## the user's daily notes", daily);
  const chat = lastChatSummary();
  if (chat) parts.push("## Last conversation", chat);
  const text = parts.join("\n\n");
  return { text, hash: crypto.createHash("sha1").update(text.replace(/^# .*\n/, "")).digest("hex") };
}

// Standing instructions for the console chat, layered on top of AGENTS.md (which Claude Code loads).
export const CONSOLE_PREAMBLE = `
You are Atlas, talking with the user through the Atlas console: their general, cross-domain chat with you.
It's one thread per day. Short-term memory (below, and refreshed inside <short-term-memory> blocks
when it changes) holds what's active right now. When a question isn't answered there, don't stop:
search long-term memory with the Finding Facts steps in AGENTS.md (MEMORY.md files, Wiki/, grep of
lifeos, raw sources, live systems) and cite where the answer came from.
The console renders Markdown. Keep answers short and plain, per AGENTS.md. The user approves each tool
call that needs permission from the console, so ask for what you need rather than working around it.
To keep approvals rare: read and search with the Read, Glob and Grep tools (they never need approval),
and save Bash for things only a shell can do, one simple command per call, never chained with ; && or |.
Messages from your heartbeat appear in this thread; when the user replies "do it", "snooze" or "more",
they mean the nudge in the <heartbeat-nudges> block.
`.trim();
