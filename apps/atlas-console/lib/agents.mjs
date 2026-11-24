// The AGENTS tab: real Claude Code (or GitHub Copilot CLI) sessions, one per task, usually each in
// its own git worktree.
// Atlas doesn't re-implement the harness. It runs the `claude` CLI in a pseudo-terminal, so slash
// commands, skills, plan mode and approvals are exactly Claude Code's. Sessions start in lifeos
// (so they load the user's rules and memory) with the worktree added as a working directory.
// Claude Code hooks report back here (working / finished / needs you), which drives the status
// dots and the COMMS nudges. There's no cap on agents: like the Claude desktop app, only the ones
// in use keep a process. One that's been READY for 30 minutes is hung up and resumes when opened.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pty from "node-pty";
import { LIFEOS, STATE, readJson, writeJson } from "./paths.mjs";

const run = promisify(execFile);
const HOME = os.homedir();
const GIT_ROOT = process.env.ATLAS_GIT || path.join(HOME, "git"); // overridable for testing
const FILE = path.join(STATE, "agents.json");
const IDLE_MIN = Number(process.env.ATLAS_AGENT_IDLE_MIN || 30); // READY this long, unwatched: hang up
const BUFFER = 1024 * 1024;    // terminal output kept for redrawing when the tab reopens
const bin = (name, env) => process.env[env]
  || [path.join(HOME, ".local/bin", name), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`].find((p) => fs.existsSync(p))
  || name;
const CLAUDE = bin("claude", "CLAUDE_BIN");
const COPILOT = bin("copilot", "COPILOT_BIN");
export const ENGINES = { claude: "Claude Code", copilot: "Copilot" };

// [{ id, slug, task, repo, repoPath, worktree?, branch?, base?, action?, created, status, idleSince?,
//    title? (the user's name for it), pinned?, archived?, engine? ("claude" default | "copilot"),
//    copilotSession? (Copilot picks its own session id; its SessionStart hook reports it) }]
// worktree is absent for context agents (from TODAY or FOCUS): they start in lifeos and cut one only if needed.
let agents = readJson(FILE, []);
const live = new Map();                   // id -> { term, buf, sockets:Set }
let emit = () => {};                      // (event, data) broadcast, set by the server
let nudge = () => {};                     // (text, source, extra) into COMMS
let focused = null;                       // the agent the user is looking at: no nudges for it

const save = () => writeJson(FILE, agents);
const find = (id) => agents.find((a) => a.id === id) || (() => { throw Object.assign(new Error("no such agent"), { status: 404 }); })();
const git = (cwd, ...args) => run("git", ["-C", cwd, ...args], { maxBuffer: 8 * 1024 * 1024 }).then((r) => r.stdout.trim());
const view = (a) => ({ ...a, live: live.has(a.id) });

export function initAgents({ broadcast, postNudge }) { emit = broadcast; nudge = postNudge; }
export const listAgents = () => agents.map(view);
export const agentForAction = (actionId) => agents.find((a) => a.action === actionId)?.id || null;
export const agentForThread = (threadId) => agents.find((a) => a.thread === threadId)?.id || null;
export function setFocus(id) { focused = id || null; }

function changed(a, patch) {
  Object.assign(a, patch);
  save();
  emit("agents", listAgents());
}

/* ---------------- Repos and worktrees ---------------- */

// lifeos plus every git repo directly under ~/git (worktree folders and linked checkouts skipped).
export function listRepos() {
  const repos = [{ name: "lifeos", path: LIFEOS }];
  try {
    for (const name of fs.readdirSync(GIT_ROOT).sort()) {
      const p = path.join(GIT_ROOT, name);
      if (name.endsWith(".worktrees") || !fs.statSync(path.join(p, ".git"), { throwIfNoEntry: false })?.isDirectory()) continue;
      repos.push({ name, path: p });
    }
  } catch { /* no ~/git */ }
  return repos;
}

function slugify(task) {
  const base = task.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).slice(0, 6).join("-").slice(0, 40) || "task";
  let slug = base, n = 2;
  while (agents.some((a) => a.slug === slug)) slug = `${base}-${n++}`;
  return slug;
}

// the user's convention: ~/git/<repo>.worktrees/<slug> on branch agents/<slug>.
export async function createAgent({ task = "", repo = "lifeos", engine = "claude" }) {
  task = task.trim();
  if (!task) throw Object.assign(new Error("describe the task first"), { status: 400 });
  const r = listRepos().find((x) => x.name === repo);
  if (!r) throw Object.assign(new Error(`unknown repo: ${repo}`), { status: 400 });
  const slug = slugify(task);
  const branch = `agents/${slug}`;
  const worktree = `${r.path}.worktrees/${slug}`;
  const base = await git(r.path, "rev-parse", "--abbrev-ref", "HEAD");
  const baseSha = await git(r.path, "rev-parse", "HEAD");
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  await git(r.path, "worktree", "add", "-b", branch, worktree, baseSha);
  const a = {
    id: crypto.randomUUID(), slug, task, repo: r.name, repoPath: r.path, worktree, branch, base, baseSha,
    engine: ENGINES[engine] ? engine : "claude", created: new Date().toISOString(), status: "starting",
  };
  return launch(a, firstPrompt(a));
}

function launch(a, prompt) {
  agents.unshift(a);
  save();
  start(a, prompt);
  emit("agents", listAgents());
  return view(a);
}

// From a board action on the TODAY panel: no worktree up front. The agent first gathers the context
// and recommends a next step; most actions are emails or checks, not code. One agent per action.
export function createContextAgent(action, engine = "claude") {
  const existing = agents.find((x) => x.action === action.id);
  if (existing) return view(existing);
  const a = {
    id: crypto.randomUUID(), slug: slugify(action.title), task: action.title, repo: "lifeos", repoPath: LIFEOS,
    action: action.id, engine: ENGINES[engine] ? engine : "claude", created: new Date().toISOString(), status: "starting",
  };
  return launch(a, contextPrompt(action));
}

function contextPrompt(x) {
  const src = x.source || {};
  const facts = [
    `Action: ${x.title} (${x.id})`,
    x.workstream && `Workstream: ${x.workstream}`,
    x.due && `Due: ${x.due}`,
    x.waiting_on && `Waiting on: ${x.waiting_on}`,
    x.owner && `Owner: ${x.owner}${x.mine ? " (The user)" : ""}`,
    src.quote && `Source quote: "${src.quote}"`,
    (src.file || src.title) && `Source: ${[src.title, src.date, src.meeting_id && `meeting id ${src.meeting_id}`, src.file].filter(Boolean).join(", ")}`,
    x.notes && `Notes: ${x.notes}`,
  ].filter(Boolean).join("\n");
  return `The user sent you this action from the TODAY panel in the Atlas console. Help them get it done.\n\n` +
    `First gather context: the item in Actions/actions.json, the matching workstation's AGENTS.md and MEMORY.md, any Wiki ` +
    `topic, the source meeting, and Screenpipe, Fellow or Confluence if you need more (follow "Finding Facts" in AGENTS.md). ` +
    `Then tell them briefly what you found, cite where it came from, recommend the next step (a draft, an analysis or a code ` +
    `change) and wait for them. Don't send anything to anyone, change the board, or write to Jira. If it turns into code, ` +
    `cut a worktree at ~/git/<repo>.worktrees/<slug> on branch agents/<slug> and work there.\n\n${WHERE_TO_LOOK}\n\n${facts}`;
}

// Where the user's information lives, so an agent sent from TODAY or FOCUS goes to the right place for
// fuller context instead of guessing. Mirrors "Finding Facts" in AGENTS.md plus the tools jobs use.
// Edit it to match your own sources (drop the search connector line if you don't have one).
const WHERE_TO_LOOK = `Where to look for fuller context (try them in this order, and cite what you use):
- lifeos (local, start here): Copilot/focus.json (the thread, its trail and sources), the workstation's MEMORY.md and AGENTS.md, Wiki/index.md, Wiki/topics/, Wiki/people.md (who someone is), Wiki/glossary.md (terms, tables, systems), <Workstation>/Meetings/YYYY-MM.md (filed meeting notes), Actions/actions.json (the board), Worklog/YYYY-MM-DD.md (what the user worked on), and grep -rni across lifeos for names, ticket keys and dates. Job logs say what was filed and from where: Copilot/log.md, jobs/comms-ingest/log.md, jobs/screenpipe-ingest/log.md.
- Meetings: "meeting id N" means 01_Reference/Meetings/meeting-N.md (the verbatim Screenpipe summary). For the raw transcript or what was on screen, use Screenpipe: jobs/bin/sp-get.sh '/meetings/N' <out.json> (read-only REST; never fetch or print the token), or '/search?q=<term>&start_time=<ISO>&limit=20' for screen text and audio.
- Email and chat: Screenpipe has what was on screen ('/search?app_name=Microsoft%20Outlook' or 'app_name=MSTeams'). If your company has a search connector (for example Glean: load mcp__glean__search with ToolSearch, search with app "outlook" or "microsoftteams" and sort_by_recency, then mcp__glean__read_document for the whole thread), it is the full record; use it first.
- Jira and Confluence: the atlassian MCP tools if connected (load with ToolSearch). Reading is fine; writes follow the propose-first rule in the workstation's AGENTS.md.
- Code: ~/git/<repo> (read its AGENTS.md or CLAUDE.md first), GitHub through gh for PRs and reviews.
If sources disagree, say so rather than picking one.`;

// FOCUS's SEND TO AGENT: a copilot thread (an outcome, not a single step) goes to an agent that
// works it as far as it can on its own, then hands back what only the user can do.
export function createThreadAgent(thread, engine = "claude") {
  const existing = agents.find((x) => x.thread === thread.id);
  if (existing) return view(existing);
  const a = {
    id: crypto.randomUUID(), slug: slugify(thread.title), task: thread.title, repo: "lifeos", repoPath: LIFEOS,
    thread: thread.id, engine: ENGINES[engine] ? engine : "claude", created: new Date().toISOString(), status: "starting",
  };
  return launch(a, threadPrompt(thread));
}

function threadPrompt(t) {
  const facts = [
    `Thread: ${t.title} (id ${t.id}${t.workstream ? `, ${t.workstream}` : ""})`,
    `Status: ${t.status || "?"}, about ${t.progress ?? 0}% done${t.deadline ? `, due ${t.deadline}${t.deadline_src ? ` (${t.deadline_src})` : ""}` : ""}`,
    t.for && `For: ${t.for}${t.promise ? " (the user promised this)" : ""}`,
    t.next && `Copilot's next action: ${t.next}`,
    t.why && `Why it's ranked here: ${t.why}`,
    t.jira?.length && `Jira: ${t.jira.join(", ")}`,
    t.actions?.length && `Board actions: ${t.actions.join(", ")}`,
    t.sources?.length && `Sources: ${t.sources.join("; ")}`,
    t.trail?.length && `Progress so far:\n${t.trail.map((x) => `- ${x.date}: ${x.note}`).join("\n")}`,
  ].filter(Boolean).join("\n");
  return `The user sent you this work thread from the FOCUS tab in the Atlas console. Do what you can to move it to completion.\n\n` +
    `1. Get oriented: this thread in Copilot/focus.json, then follow each source below to its full context using the map ` +
    `under "Where to look", and read Copilot/WORKFLOWS.md for how the user does this kind of work.\n` +
    `2. Do the work, as far as you can take it on your own: run the analysis or query, write the code (in a worktree at ` +
    `~/git/<repo>.worktrees/<slug> on branch agents/<slug>, tied to its ticket, with tests where the repo has them), ` +
    `draft the email or chat reply in their voice, prepare the deck section or doc. Don't stop to ask about steps you can do; ` +
    `make sensible calls and say what you assumed.\n` +
    `3. Stop before anything that leaves their hands: never send a message, merge, or approve. Jira writes follow the ` +
    `propose-first rule in the workstation's AGENTS.md. Pushing a branch or opening a draft PR is fine if the work is ready for review.\n` +
    `4. Report briefly: what you did (with paths, branches, links), what's left that only the user can do (send, decide, review), ` +
    `and how much closer the thread is. Don't edit Copilot/ files; the copilot picks up your progress on its next pass.\n\n` +
    `${WHERE_TO_LOOK}\n\n${facts}`;
}

function firstPrompt(a) {
  return `You're a ${ENGINES[a.engine || "claude"]} coding agent started from the Atlas console's AGENTS tab. Your worktree for this task is ${a.worktree} ` +
    `(repo ${a.repo}, branch ${a.branch}, cut from ${a.base}). It already exists: make every code change and commit there, ` +
    `never in the main checkout, and run the repo's setup in it first if it needs one (dependencies, .env). ` +
    `lifeos, your working directory, is for rules and memory: load the matching workstation per AGENTS.md.\n\nTask: ${a.task}`;
}

/* ---------------- The terminal ---------------- */

// Also used by the COMMS chat (lib/chat.mjs), which runs in auto mode with the same hard stops.
export function denied() {
  try {
    return fs.readFileSync(path.join(import.meta.dirname, "..", "agents-denied-tools"), "utf8").split("\n")
      .map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.replaceAll("{LIFEOS}", LIFEOS));
  } catch { return []; }
}

// Per-session hooks: each event POSTs its payload back to the console. Never fails the agent.
function hookSettings(a) {
  const port = process.env.PORT || 4748;
  const cmd = (ev) => ({ type: "command", command: `curl -s -m 2 -o /dev/null -X POST -H 'content-type: application/json' --data-binary @- 'http://127.0.0.1:${port}/api/agents/hook?id=${a.id}&event=${ev}' || true` });
  return JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: [cmd("prompt")] }],
    Stop: [{ hooks: [cmd("stop")] }],
    Notification: [{ hooks: [cmd("notify")] }],
  } });
}

function claudeArgs(a, prompt) {
  const deny = denied();
  // Variadic flags first, single-value flags next, so the prompt can't be swallowed by a list.
  return [
    ...(deny.length ? ["--disallowedTools", ...deny] : []),
    "--add-dir", a.worktree || GIT_ROOT, // context agents may need to cut a worktree under ~/git
    "--settings", hookSettings(a),
    "--permission-mode", "auto",
    ...(prompt ? ["--session-id", a.id, "-n", a.slug, prompt] : ["--resume", a.id]),
  ];
}

// Copilot's closest match to auto mode is --allow-all-tools (its safety judge reviews risky calls).
// Its deny rules can't express "force push only" (only the first subcommand matches), so only the
// file rules carry over: Edit(//abs) becomes write(/abs). Status comes from the repo hook file
// .github/hooks/atlas-agents.json, which fires only when ATLAS_AGENT_ID is set.
function copilotArgs(a, prompt) {
  const deny = denied().filter((l) => l.startsWith("Edit(/")).map((l) => `--deny-tool=write(${l.slice(6, -1)})`);
  return [
    "--add-dir", a.worktree || GIT_ROOT, "--allow-all-tools", ...deny,
    ...(prompt ? ["-n", a.slug, "-i", prompt] : ["--resume", a.copilotSession || a.slug]),
  ];
}

function start(a, prompt) {
  const copilot = a.engine === "copilot";
  const args = copilot ? copilotArgs(a, prompt) : claudeArgs(a, prompt);
  const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
  // A clean top-level session: drop markers inherited when the console itself was started from
  // Claude Code (a child-session marker turns off transcript saving, which RESUME needs).
  for (const k of Object.keys(env)) if (/^CLAUDE/.test(k) && k !== "CLAUDE_CONFIG_DIR") delete env[k];
  if (copilot) Object.assign(env, { ATLAS_AGENT_ID: a.id, ATLAS_PORT: String(process.env.PORT || 4748), COPILOT_ALLOW_ALL: "true" });
  const term = pty.spawn(copilot ? COPILOT : CLAUDE, args, { name: "xterm-256color", cols: 120, rows: 36, cwd: LIFEOS, env });
  const s = { term, buf: "", sockets: new Set() };
  live.set(a.id, s);
  term.onData((d) => {
    s.buf += d;
    if (s.buf.length > BUFFER) s.buf = s.buf.slice(-BUFFER * 0.75);
    for (const ws of s.sockets) ws.send(d);
  });
  term.onExit(({ exitCode }) => {
    live.delete(a.id);
    for (const ws of s.sockets) ws.close(1000, "ended");
    if (agents.includes(a)) changed(a, { status: "stopped", exitCode });
  });
  changed(a, { status: prompt ? "working" : "idle", resumed: !prompt, idleSince: prompt ? null : new Date().toISOString() });
}

// The terminal socket for one agent. Opening a stopped agent resumes its Claude session
// (and brings an archived one back to the list).
export function attach(id, ws) {
  const a = find(id);
  if (a.archived) changed(a, { archived: false });
  if (!live.has(id)) start(a, null);
  const s = live.get(id);
  s.sockets.add(ws);
  if (s.buf) ws.send(s.buf);
  ws.on("message", (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === "in") s.term.write(m.d);
    if (m.t === "resize" && m.cols > 10 && m.rows > 4) {
      // Nudge the size so Claude redraws even if nothing changed (fresh xterm needs a full paint).
      s.term.resize(m.cols, m.rows - 1); s.term.resize(m.cols, m.rows);
    }
  });
  ws.on("close", () => s.sockets.delete(ws));
}

export function stopAgent(id) {
  const s = live.get(id);
  if (s) s.term.kill("SIGHUP"); // Claude saves its transcript as it goes; RESUME picks it up
  return { ok: true };
}

export function stopAll() { for (const s of live.values()) s.term.kill("SIGHUP"); }

/* ---------------- Rename, pin, archive ---------------- */

// Sidebar housekeeping. Archiving hangs up the session but keeps the worktree, branch and history;
// opening an archived agent resumes it. Deleting is removeAgent below.
export function updateAgent({ id, title, pinned, archived }) {
  const a = find(id);
  const patch = {};
  if (title !== undefined) patch.title = String(title).trim().slice(0, 80) || undefined;
  if (pinned !== undefined) patch.pinned = !!pinned;
  if (archived !== undefined) {
    patch.archived = !!archived;
    if (archived) { patch.pinned = false; stopAgent(id); }
  }
  changed(a, patch);
  return view(a);
}

/* ---------------- Hooks ---------------- */

// Copilot's Stop payload has no reply text; its transcript (events.jsonl) does.
function lastCopilotMessage(file) {
  let lines = [];
  try { lines = fs.readFileSync(file, "utf8").trim().split("\n").reverse(); } catch { return ""; }
  for (const l of lines) {
    let d;
    try { d = JSON.parse(l); } catch { continue; } // the line Copilot is still writing
    if (d.type === "assistant.message" && d.data?.content) return d.data.content;
  }
  return "";
}

export function hook(id, event, payload = {}) {
  const a = agents.find((x) => x.id === id);
  if (!a) return { ok: false };
  if (event === "session" && payload.session_id && a.engine === "copilot") changed(a, { copilotSession: payload.session_id });
  if (event === "prompt") changed(a, { status: "working", idleSince: null });
  if (event === "stop") {
    changed(a, { status: "idle", lastAt: new Date().toISOString(), idleSince: new Date().toISOString() });
    const finish = (text) => {
      const last = (text || "").trim();
      changed(a, { last: last.slice(0, 600) });
      if (focused !== id) nudge(`**Agent ${a.title || a.slug} finished.** ${last.slice(0, 400) || "(no reply text)"}`, `agent/${id}/${Date.now()}`, { agent: id });
    };
    // Claude sends the reply in the payload. Copilot fires Stop just before it writes the reply to
    // its transcript, so read that a moment later.
    if (payload.last_assistant_message || !payload.transcript_path?.endsWith("events.jsonl")) finish(payload.last_assistant_message);
    else setTimeout(() => finish(lastCopilotMessage(payload.transcript_path)), 1500);
  }
  // permission_prompt is Claude asking to run something; idle_prompt just repeats "finished"
  if (event === "notify" && payload.notification_type !== "idle_prompt") {
    changed(a, { status: "needs-you", idleSince: null });
    if (focused !== id) nudge(`**Agent ${a.title || a.slug} needs you.** ${payload.message || ""}`, `agent/${id}/${Date.now()}`, { agent: id });
  }
  return { ok: true };
}

/* ---------------- Diff, merge, remove ---------------- */

// Everything the agent changed since the worktree was cut, committed or not.
export async function diff(id) {
  const a = find(id);
  if (!a.worktree) throw Object.assign(new Error("this agent has no worktree"), { status: 400 });
  const [log, stat, patch, untracked] = await Promise.all([
    git(a.worktree, "log", "--oneline", `${a.baseSha}..HEAD`),
    git(a.worktree, "diff", "--stat", a.baseSha),
    git(a.worktree, "diff", a.baseSha),
    git(a.worktree, "ls-files", "--others", "--exclude-standard"),
  ]);
  return { log, stat, patch: patch.slice(0, 300000), truncated: patch.length > 300000, untracked };
}

// Merge the agent's branch into whatever the main checkout has out. Local only, never pushed.
export async function merge(id) {
  const a = find(id);
  if (!a.worktree) throw Object.assign(new Error("this agent has no worktree"), { status: 400 });
  if (await git(a.worktree, "status", "--porcelain", "--untracked-files=no"))
    throw Object.assign(new Error("the worktree has uncommitted changes; ask the agent to commit first"), { status: 409 });
  const target = await git(a.repoPath, "rev-parse", "--abbrev-ref", "HEAD");
  try {
    await git(a.repoPath, "merge", "--no-edit", a.branch);
  } catch (err) {
    await git(a.repoPath, "merge", "--abort").catch(() => {});
    throw Object.assign(new Error(`merge into ${target} failed and was rolled back: ${(err.stderr || err.message).split("\n")[0]}`), { status: 409 });
  }
  changed(a, { merged: target, mergedAt: new Date().toISOString() });
  return { ok: true, into: target };
}

// Remove the worktree and its branch. Unmerged work needs force (the UI asks first).
export async function removeAgent(id, { force = false } = {}) {
  const a = find(id);
  if (a.worktree && !force) {
    const dirty = fs.existsSync(a.worktree) && await git(a.worktree, "status", "--porcelain");
    const ahead = await git(a.repoPath, "rev-list", "--count", a.branch, "--not", `--exclude=${a.branch}`, "--branches").catch(() => "0");
    if (dirty || Number(ahead) > 0)
      throw Object.assign(new Error(`${Number(ahead)} unmerged commit(s)${dirty ? " and uncommitted changes" : ""}`), { status: 409, unmerged: true });
  }
  stopAgent(id);
  live.delete(id);
  if (a.worktree) {
    if (fs.existsSync(a.worktree)) await git(a.repoPath, "worktree", "remove", "--force", a.worktree);
    await git(a.repoPath, "branch", "-D", a.branch).catch(() => {});
  }
  agents = agents.filter((x) => x !== a);
  save();
  emit("agents", listAgents());
  return { ok: true };
}

// Hang up agents that have sat READY a while and aren't on screen. NEEDS YOU is never reaped.
setInterval(() => {
  const cutoff = Date.now() - IDLE_MIN * 60000;
  for (const a of agents) {
    if (live.has(a.id) && a.status === "idle" && a.id !== focused && a.idleSince && Date.parse(a.idleSince) < cutoff) stopAgent(a.id);
  }
}, 60000).unref();

// On restart nothing is live: anything that was running is now resumable.
for (const a of agents) if (["starting", "working", "idle", "needs-you"].includes(a.status)) a.status = "stopped";
save();
