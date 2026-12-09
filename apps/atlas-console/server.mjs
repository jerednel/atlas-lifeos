// Atlas console: a local, Pip-Boy style front end for Atlas.
//   GET  /api/state        feed, job health, chat transcript, short-term memory
//   GET  /api/events       server-sent events: feed updates and live chat
//   POST /api/chat         { text }  send a message (or "/new" to close the thread)
//   POST /api/imessage     { text } a text from the iMessage bridge, answered in today's thread: { ok, reply }
//   POST /api/interrupt    stop the current answer
//   POST /api/warm         start the chat process early (sent when typing starts)
//   POST /api/permission   { id, answer: "allow" | "always" | "deny" }
//   GET  /api/notes?date=  a daily note (Daily/YYYY-MM-DD.md); PUT { date, text, baseMtime } saves it
//   GET  /api/notes/list   dates that have a note
//   GET  /api/notes/tree   the sidebar tree (Daily/ and Notes/); GET/PUT /api/notes/file?path=; POST /api/notes/folder and /api/notes/new { dir, name } (under Notes/ only)
//   GET  /api/today        the TODAY panel; POST /api/today/act { id, op } triages; POST /api/today/shutdown { top3 }
//   GET  /api/focus        the FOCUS tab (Copilot/focus.json + the user's overrides); POST /api/focus/act { id, op }; POST /api/focus/agent { id, engine } sends a thread to an agent; POST /api/focus/now runs the copilot
//   POST /api/today/agent  { id } sends a board action to a new context agent (or returns the one already on it)
//   GET  /api/agents       coding agents, repos, engines; POST /api/agents { task, repo, engine } starts one (new worktree + claude or copilot)
//   POST /api/agents/{stop,merge,remove,focus} { id }; POST /api/agents/update { id, title?, pinned?, archived? }; GET /api/agents/diff?id=; POST /api/agents/hook (Claude Code hooks)
//   WS   /api/agents/term?id=   the agent's terminal (opening a stopped agent resumes it)
//   GET  /vendor/...       the editor's and terminal's ES modules, straight from node_modules
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { scanFeed, jobHealth, watchFeed } from "./lib/feed.mjs";
import { buildShortTerm, actionStats } from "./lib/memory.mjs";
import { send, newThread, interrupt, answerPermission, chatState, onChatEvent, warm, postNudge, postDigest, sendFromText, startTextSync, textProgress } from "./lib/chat.mjs";
import { LIFEOS, STATE, today, readJson, writeJson } from "./lib/paths.mjs";
import { readNote, saveNote, listNotes, flushCommits, readPath, savePath, noteTree, makeFolder, makeNote } from "./lib/notes.mjs";
import { todayView, triage, shutdown, sendToAgent } from "./lib/today.mjs";
import { worklogView } from "./lib/worklog.mjs";
import { focusView, focusAct, whatNow, watchFocus, threadToAgent } from "./lib/focus.mjs";
import { WebSocketServer } from "ws";
import { ENGINES, initAgents, listAgents, listRepos, createAgent, textAgentTurn, startTextAgent, startTextAgentOnWorktree, resumeTextAgent, attach, stopAgent, stopAll, hook, diff, merge, removeAgent, setFocus, updateAgent } from "./lib/agents.mjs";

const PORT = Number(process.env.PORT || 4748);
const PUBLIC = path.join(import.meta.dirname, "public");
const TYPES = { ".html": "text/html", ".css": "text/css", ".map": "application/json", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml" };
const MODULES = path.join(import.meta.dirname, "node_modules");
const VENDOR = /^\/vendor\/(@codemirror|@lezer|@marijn|style-mod|w3c-keyname|crelt|@xterm)\//; // only the editor's and terminal's packages
const clients = new Set();

let feed = scanFeed();

function broadcast(event, data) {
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(line);
}

onChatEvent(broadcast);
initAgents({ broadcast, postNudge: (text, source, extra) => postNudge(text, source, extra).catch((err) => console.error(`agent nudge failed: ${err.message}`)) });

// Heartbeat and copilot reports become nudges in COMMS. The seen-list survives restarts; on the very first
// run everything already on disk counts as seen, so old reports don't flood the thread.
const SEEN_FILE = path.join(STATE, "nudges-seen.json");
const isNudge = (e) => ["heartbeat", "copilot"].includes(e.job) && ["ok", "alert"].includes(e.status);
let seen = new Set(readJson(SEEN_FILE, null) ?? feed.filter(isNudge).map((e) => e.id));
writeJson(SEEN_FILE, [...seen]);
// Reports that land within a few seconds of each other are collected, then posted as one message:
// a single report goes through as is, several become a digest (see postDigest in lib/chat.mjs).
let batch = [], batchTimer = null;
function flushNudges() {
  const items = batch; batch = []; batchTimer = null;
  if (items.length === 1) postNudge(items[0].text, items[0].source).catch((err) => console.error(`nudge failed: ${err.message}`));
  else if (items.length) postDigest(items).catch((err) => console.error(`digest failed: ${err.message}`));
}
function postNewNudges() {
  const fresh = feed.filter((e) => isNudge(e) && !seen.has(e.id)).reverse(); // oldest first
  for (const e of fresh) { seen.add(e.id); batch.push({ text: e.text, source: e.id }); }
  if (fresh.length) {
    writeJson(SEEN_FILE, [...seen].slice(-500));
    clearTimeout(batchTimer);
    batchTimer = setTimeout(flushNudges, 4000);
  }
}

watchFeed(() => {
  const next = scanFeed();
  if (JSON.stringify(next) === JSON.stringify(feed)) return;
  feed = next;
  broadcast("feed", { feed, jobs: jobHealth(feed), actions: actionStats() });
  postNewNudges();
});

watchFocus(() => broadcast("focus", focusView()));

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const [root, rel] = VENDOR.test(urlPath)
    ? [MODULES, urlPath.slice("/vendor/".length)]
    : [PUBLIC, urlPath === "/" ? "index.html" : urlPath.slice(1)];
  const file = path.join(root, rel);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, { error: "not found" });
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

const routes = {
  "GET /api/state": () => ({
    feed, jobs: jobHealth(feed), actions: actionStats(), chat: chatState(), memory: buildShortTerm().text, lifeos: LIFEOS,
  }),
  "GET /api/memory": () => ({ memory: buildShortTerm().text }),
  "POST /api/chat": async (req) => {
    const { text = "" } = await body(req);
    const msg = text.trim();
    if (!msg) return { ok: false };
    if (msg === "/new") newThread();
    else send(msg).catch((err) => broadcast("chat:status", { text: err.message })); // streams over SSE
    return { ok: true };
  },
  "GET /api/imessage/progress": () => textProgress(), // tool names so far in the running text turn, for the phone's status
  "POST /api/imessage": async (req) => { // { text } from the iMessage bridge; answers with Atlas's reply
    const { text = "", via = "imessage" } = await body(req);
    if (!text.trim()) return { ok: false, error: "empty" };
    try { return { ok: true, reply: await sendFromText(text.trim(), ["telegram", "imessage"].includes(via) ? via : "imessage") }; }
    catch (err) { return { ok: false, error: err.message }; }
  },
  "POST /api/imessage/agent": async (req) => { // { op: "start", actionId } | { op: "resume", agentId } | { op: "turn", agentId, text }, from the iMessage bridge
    const b = await body(req);
    try {
      if (b.op === "start") return { ok: true, ...(await startTextAgent(b.actionId)) };
      if (b.op === "task") { // a new agent on an existing worktree, briefed with the recent thread
        const ctx = chatState().messages.filter((m) => ["user", "atlas"].includes(m.role) && m.text).slice(-14)
          .map((m) => `${m.role === "user" ? "the user" : "Atlas"}: ${m.text.slice(0, 700)}`).join("\n");
        return { ok: true, ...(await startTextAgentOnWorktree(String(b.text || ""), String(b.hint || ""), ctx)) };
      }
      if (b.op === "resume") return { ok: true, ...(await resumeTextAgent(b.agentId)) };
      if (b.op === "turn") return { ok: true, ...(await textAgentTurn(b.agentId, String(b.text || ""))) };
      return { ok: false, error: "unknown op" };
    } catch (err) { return { ok: false, error: err.message }; }
  },
  "POST /api/interrupt": async () => ({ ok: await interrupt() }),
  "POST /api/warm": () => { warm(); return { ok: true }; }, // the UI calls this as the user starts typing
  "GET /api/notes": (req) => readNote(new URL(req.url, "http://x").searchParams.get("date") || today()),
  "PUT /api/notes": async (req) => {
    const { date, text = "", baseMtime } = await body(req);
    return saveNote(date, text, baseMtime);
  },
  "GET /api/notes/tree": () => ({ ...noteTree(), today: today() }),
  "GET /api/notes/file": (req) => readPath(new URL(req.url, "http://x").searchParams.get("path")),
  "PUT /api/notes/file": async (req) => { const { path: p, text = "", baseMtime } = await body(req); return savePath(p, text, baseMtime); },
  "POST /api/notes/folder": async (req) => { const { dir, name } = await body(req); return makeFolder(dir, name); },
  "POST /api/notes/new": async (req) => { const { dir, name } = await body(req); return makeNote(dir, name); },
  "GET /api/notes/list": () => ({ dates: listNotes(), today: today() }),
  "GET /api/today": () => todayView(),
  "GET /api/focus": () => focusView(),
  "POST /api/focus/act": async (req) => focusAct(await body(req)),
  "POST /api/focus/agent": async (req) => threadToAgent(await body(req)), // { id, engine } thread -> agent that works it
  "POST /api/focus/now": () => { const r = whatNow(() => broadcast("focus", focusView())); broadcast("focus", focusView()); return r; },
  "GET /api/worklog": (req) => worklogView(new URL(req.url, "http://x").searchParams.get("date") || today()),
  "POST /api/today/act": async (req) => {
    const r = triage(await body(req));
    broadcast("today", {}); // other open windows refresh
    broadcast("feed", { feed, jobs: jobHealth(feed), actions: actionStats() });
    return r;
  },
  "POST /api/today/shutdown": async (req) => shutdown(await body(req)),
  "GET /api/today/agents": () => ({ byAction: Object.fromEntries(listAgents().filter((a) => a.action && !a.archived && a.engine !== "copilot").map((a) => [a.action, { id: a.id, status: a.status, live: a.live }])) }), // for the board's "open agent" marks
  "POST /api/today/agent": async (req) => sendToAgent(await body(req)), // { id } board action -> context agent
  "GET /api/agents": () => ({ agents: listAgents(), repos: listRepos().map((r) => r.name), engines: ENGINES }),
  "POST /api/agents": async (req) => createAgent(await body(req)),
  "POST /api/agents/stop": async (req) => stopAgent((await body(req)).id),
  "POST /api/agents/merge": async (req) => merge((await body(req)).id),
  "POST /api/agents/remove": async (req) => { const { id, force } = await body(req); return removeAgent(id, { force }); },
  "POST /api/agents/update": async (req) => updateAgent(await body(req)), // { id, title?, pinned?, archived? }
  "POST /api/agents/focus": async (req) => { setFocus((await body(req)).id); return { ok: true }; },
  "GET /api/agents/diff": (req) => diff(new URL(req.url, "http://x").searchParams.get("id")),
  "POST /api/agents/hook": async (req) => {
    const q = new URL(req.url, "http://x").searchParams;
    return hook(q.get("id"), q.get("event"), await body(req).catch(() => ({})));
  },
  "POST /api/permission": async (req) => {
    const { id, answer } = await body(req);
    return { ok: answerPermission(id, answer) };
  },
};

// The Actions board (another origin) calls POST /api/today/agent for its "Send to agent" buttons.
const BOARD_ORIGINS = new Set(["http://localhost:4747", "http://127.0.0.1:4747"]);

const server = http.createServer(async (req, res) => {
  const route = `${req.method} ${req.url.split("?")[0]}`;
  const origin = req.headers.origin;
  if (BOARD_ORIGINS.has(origin) && ["/api/today/agent", "/api/today/agents"].includes(req.url.split("?")[0])) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  }
  if (route === "GET /api/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": hello\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  if (!routes[route]) return serveStatic(req, res);
  try { json(res, 200, await routes[route](req)); }
  catch (err) { json(res, err.status || 500, { error: err.message, ...(err.unmerged ? { unmerged: true } : {}) }); }
});

// Agent terminals ride a WebSocket (keystrokes in, screen out); everything else stays HTTP + SSE.
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname !== "/api/agents/term") return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    try { attach(url.searchParams.get("id"), ws); }
    catch (err) { ws.send(`\r\n\x1b[33m${err.message}\x1b[0m\r\n`); ws.close(1011, "failed"); }
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`Atlas console on http://localhost:${PORT} (lifeos: ${LIFEOS})`));

startTextSync(); // import iMessage traffic (apps/atlas-imessage) into the thread
setInterval(() => broadcast("ping", Date.now()), 25000); // keeps the SSE stream open through idle proxies

// Atlas.app stops the server with SIGTERM on quit: commit any note edits still waiting first,
// and hang up the agents (their sessions resume when reopened).
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { flushCommits(); stopAll(); process.exit(0); });
