// The AGENTS tab: real Claude Code (or GitHub Copilot CLI) sessions, one per task, usually each in
// its own git worktree.
// Atlas doesn't re-implement the harness. It runs the `claude` CLI in a pseudo-terminal, so slash
// commands, skills, plan mode and approvals are exactly Claude Code's. Sessions start in lifeos
// (so they load the user's rules and memory) with the worktree added as a working directory.
// Claude Code hooks report back here (working / finished / needs you), which drives the status
// dots and the COMMS nudges. There's no cap on agents: like the Claude desktop app, only the ones
// in use keep a process. One that's been READY for 4 hours is hung up and resumes when opened.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import pty from "node-pty";
import { LIFEOS, STATE, readJson, writeJson } from "./paths.mjs";
import { read as readBoard } from "../../actions-board/lib/store.mjs";

const run = promisify(execFile);
const HOME = os.homedir();
const GIT_ROOT = process.env.ATLAS_GIT || path.join(HOME, "git"); // overridable for testing
const FILE = path.join(STATE, "agents.json");
const IDLE_MIN = Number(process.env.ATLAS_AGENT_IDLE_MIN || 240); // READY this long (4h), unwatched: hang up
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
export async function createAgent({ task = "", repo = "lifeos", engine = "claude", headless = false }) {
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
  return launch(a, firstPrompt(a), headless);
}

// headless: only record the agent (a text turn runs its first prompt, see textAgentTurn). The prompt is kept
// as `kickoff` until then, and the agent shows as stopped in the tab, where opening it resumes the session.
function launch(a, prompt, headless = false) {
  agents.unshift(a);
  if (headless) {
    Object.assign(a, { status: "stopped", kickoff: prompt });
    save();
    emit("agents", listAgents());
    return view(a);
  }
  save();
  start(a, prompt);
  emit("agents", listAgents());
  return view(a);
}

// From a board action on the TODAY panel: no worktree up front. The agent first gathers the context
// and recommends a next step; most actions are emails or checks, not code. One agent per action.
export function createContextAgent(action, engine = "claude", headless = false) {
  const existing = agents.find((x) => x.action === action.id);
  if (existing) return view(existing);
  const a = {
    id: crypto.randomUUID(), slug: slugify(action.title), task: action.title, repo: "lifeos", repoPath: LIFEOS,
    action: action.id, engine: ENGINES[engine] ? engine : "claude", created: new Date().toISOString(), status: "starting",
  };
  return launch(a, contextPrompt(action), headless);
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
    // A text from the phone may be waiting on this reply. The Stop hook can fire a moment before the transcript
    // has the final message, so if it isn't there yet, look again for a few seconds.
    if ((waiters.get(id) || []).length) {
      if (!resolveWaiter(a, payload.transcript_path)) {
        let tries = 0;
        const timer = setInterval(() => { if (resolveWaiter(a, payload.transcript_path) || ++tries >= 12) clearInterval(timer); }, 500);
      }
      return { ok: true }; // they're reading it by text, so no COMMS nudge
    }
    const finish = (text) => {
      const last = (text || "").trim();
      changed(a, { last: last.slice(0, 600) });
      if (a.watch) textUpdate(a, "finished a turn", last);
      else if (focused !== id) nudge(`**Agent ${a.title || a.slug} finished.** ${last.slice(0, 400) || "(no reply text)"}`, `agent/${id}/${Date.now()}`, { agent: id });
    };
    // Claude sends the reply in the payload. Copilot fires Stop just before it writes the reply to
    // its transcript, so read that a moment later.
    if (payload.last_assistant_message || !payload.transcript_path?.endsWith("events.jsonl")) finish(payload.last_assistant_message);
    else setTimeout(() => finish(lastCopilotMessage(payload.transcript_path)), 1500);
  }
  // permission_prompt is Claude asking to run something; idle_prompt just repeats "finished"
  if (event === "notify" && payload.notification_type !== "idle_prompt") {
    changed(a, { status: "needs-you", idleSince: null });
    if (a.watch) textUpdate(a, "needs your approval at the desk", payload.message || "");
    else if (focused !== id) nudge(`**Agent ${a.title || a.slug} needs you.** ${payload.message || ""}`, `agent/${id}/${Date.now()}`, { agent: id });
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

/* ---------------- Agents driven by text message ---------------- */

// A text turn runs the same Claude session the AGENTS tab resumes (the agent's id is the session id,
// started from lifeos), so "resume" at the desk picks up exactly where the phone left off. Text turns
// follow the strict job deny list (no pushes, no Jira or Confluence writes, no edits to Atlas's rules);
// commits in the worktree are allowed. Turns can't show approval prompts.
const TEXT_AGENT_RULES = `You are a coding agent. The user is driving you by text from their phone through Atlas, which relays your reply. \
End every turn with a short plain-text report of up to about ten lines (no markdown, no tables, no file dumps): what you changed (file names are fine), what you checked and what you couldn't, and what you need from them or would do next. \
Commit finished work in your worktree, but never push. You can't show approval prompts: if something is blocked or needs their yes, say what you need and stop. \
Keep client specifics out of your reply (company names, figures, table or system names); first names of people are fine. When they open this session at their desk it continues from here.`;

const turning = new Set(); // agent ids with a text turn running

/**
 * The hard stops for text turns: the console agents' list plus the strict job list.
 *
 * Returns:
 *   Array of deny rules.
 */
function strictDenied() {
  let extra = [];
  try {
    extra = fs.readFileSync(path.join(LIFEOS, "jobs/denied-tools.common"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  } catch { /* strict list missing: the console's own list still applies */ }
  return [...new Set([...denied(), ...extra])];
}

/**
 * Finds the agent's reply to one specific message by reading its transcript, so a Stop hook that belongs to
 * earlier work (a queued message can land right as a turn ends) is never mistaken for the answer.
 *
 * Args:
 *   file: The session transcript (.jsonl) from the Stop hook payload.
 *   line: The exact text that was typed into the terminal.
 * Returns:
 *   The agent's final text after that message, or "" if it hasn't answered yet.
 */
function replyAfter(file, line) {
  let lines = [];
  try { lines = fs.readFileSync(file, "utf8").trim().split("\n"); } catch { return ""; }
  const textOf = (m) => (typeof m?.content === "string" ? m.content
    : (m?.content || []).filter((x) => x?.type === "text").map((x) => x.text).join(" ")).replace(/\s+/g, " ").trim();
  let at = -1, reply = "";
  lines.forEach((raw, i) => {
    let d; try { d = JSON.parse(raw); } catch { return; }
    // Typed while idle it is a user entry; typed mid-task Claude Code folds it into the running turn as a queued_command.
    const ours = (d.type === "user" && textOf(d.message) === line)
      || (d.type === "attachment" && d.attachment?.type === "queued_command" && String(d.attachment.prompt || "").replace(/\s+/g, " ").trim() === line);
    if (ours) { at = i; reply = ""; }
    else if (at >= 0 && d.type === "assistant") reply = textOf(d.message) || reply;
  });
  return reply;
}

// Replies we're waiting on from live agents: id -> [{ line, resolve, reject, timer }]. Each Stop hook checks the
// transcript for an answer to the oldest one.
const waiters = new Map();

/**
 * Resolves the oldest waiting text if the transcript now holds the agent's reply to it.
 *
 * Args:
 *   a: The agent record.
 *   file: The session transcript path from the Stop hook.
 * Returns:
 *   True if a waiter was answered.
 */
function resolveWaiter(a, file) {
  const hit = (waiters.get(a.id) || []).map((x) => ({ x, reply: replyAfter(file, x.line) })).find((y) => y.reply);
  if (!hit) return false;
  clearTimeout(hit.x.timer);
  waiters.set(a.id, waiters.get(a.id).filter((x) => x !== hit.x));
  changed(a, { last: hit.reply.slice(0, 600) });
  hit.x.resolve(hit.reply);
  return true;
}

/**
 * Types a message into a live agent's terminal and resolves with its reply. If the agent is mid-task the
 * text queues in Claude Code and is answered when it gets to it (the hooks tell ours apart from the work in progress).
 *
 * Args:
 *   a: The agent record (must be live).
 *   text: What to type (newlines become spaces so it submits as one message).
 * Returns:
 *   Promise of the agent's reply text.
 * Throws:
 *   Error if no reply arrives within 30 minutes.
 */
function relayToLive(a, text) {
  const line = text.replace(/\s*\n\s*/g, " ").trim();
  return new Promise((resolve, reject) => {
    const list = waiters.get(a.id) || [];
    const w = { line, resolve, reject };
    w.timer = setTimeout(() => {
      waiters.set(a.id, (waiters.get(a.id) || []).filter((x) => x !== w));
      reject(new Error("no reply from the agent yet; it may still be working"));
    }, 30 * 60 * 1000);
    waiters.set(a.id, [...list, w]);
    const { term } = live.get(a.id);
    term.write(line);
    setTimeout(() => term.write("\r"), 250); // a separate keystroke, so the TUI treats it as Enter
  });
}

/**
 * Sends one text turn to an agent and returns its reply: relayed into the live session if it's running at
 * the desk, otherwise a headless turn on its Claude session. The first turn creates the
 * session (with the kickoff prompt if there is one); later turns resume it.
 *
 * Args:
 *   id: The agent id.
 *   text: What the user said (ignored on the first turn, which runs the kickoff prompt).
 * Returns:
 *   Promise of { reply } with the agent's answer.
 * Throws:
 *   Error (status 409) if the agent is already handling a text or is waiting on an approval at the desk; Error if claude fails.
 */
export async function textAgentTurn(id, text) {
  const a = find(id);
  if (a.engine === "copilot") throw Object.assign(new Error("Copilot agents can't be driven by text"), { status: 409 });
  if (turning.has(id)) throw Object.assign(new Error("that agent is still working on the last message"), { status: 409 });
  turning.add(id);
  if (!a.watch) changed(a, { watch: true }); // from now on every turn's end is texted to them, also when they drive it at the desk
  const first = !a.textSession && a.kickoff;
  try {
    // Running at the desk: type the text into that live session and wait for its next reply, instead of
    // starting a second session on the same transcript. Only an agent waiting on an approval is left alone.
    if (live.has(id)) {
      if (a.status === "needs-you") throw Object.assign(new Error("that agent is waiting on an approval at your desk"), { status: 409 });
      return { reply: await relayToLive(a, first ? a.kickoff : text), tookOver: false };
    }
    changed(a, { status: "working", idleSince: null });
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^CLAUDE/.test(k) && k !== "CLAUDE_CONFIG_DIR") delete env[k];
    const args = [
      "-p", first ? a.kickoff : text, "--output-format", "json", "--permission-mode", "auto",
      "--add-dir", a.worktree || GIT_ROOT, "--append-system-prompt", TEXT_AGENT_RULES,
      ...(first ? ["--session-id", a.id, "-n", a.slug] : ["--resume", a.id]),
      "--disallowedTools", ...strictDenied(), // last: the flag is variadic
    ];
    const out = await new Promise((resolve, reject) => {
      const p = spawn(CLAUDE, args, { cwd: LIFEOS, env, stdio: ["ignore", "pipe", "pipe"] });
      let so = "", se = "";
      const timer = setTimeout(() => p.kill("SIGTERM"), 30 * 60 * 1000);
      p.stdout.on("data", (d) => (so += d));
      p.stderr.on("data", (d) => (se += d));
      p.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(so) : reject(new Error(se.trim().slice(0, 300) || `claude exited ${code}`)); });
    });
    const j = JSON.parse(out);
    if (j.is_error) throw new Error(String(j.result || "agent error").slice(0, 300));
    const reply = String(j.result || "").trim();
    changed(a, { status: "stopped", textSession: true, kickoff: undefined, last: reply.slice(0, 600), lastAt: new Date().toISOString(), via: "imessage" });
    return { reply };
  } catch (err) {
    if (!live.has(id)) changed(a, { status: "stopped" });
    throw err;
  } finally {
    turning.delete(id);
  }
}

/**
 * Starts (or finds) an agent for a board action, ready to be driven by text. It gets a context agent in lifeos
 * that cuts a worktree only if the work turns into code. Runs the kickoff turn so the caller gets a first report back.
 *
 * Args:
 *   actionId: The board action id.
 * Returns:
 *   Promise of { agent, reply } where agent is { id, slug, title, worktree }.
 */
export async function startTextAgent(actionId) {
  const action = readBoard().actions.find((x) => x.id === actionId);
  if (!action) throw Object.assign(new Error("no such action"), { status: 404 });
  const existing = agents.find((x) => x.action === actionId);
  let a;
  if (existing) a = existing;
  else a = createContextAgent(action, "claude", true);
  const rec = find(a.id);
  // An agent that already has a session continues it; the kickoff only runs for a brand-new one.
  const reply = rec.kickoff ? (await textAgentTurn(rec.id, "")).reply
    : (await textAgentTurn(rec.id, `the user asked you to pick this task back up by text. Say where it stands and what you'd do next.`)).reply;
  return { agent: { id: rec.id, slug: rec.slug, title: rec.title || rec.task, worktree: rec.worktree || null }, reply };
}

const OUTBOX = path.join(process.env.IMESSAGE_STATE || path.join(HOME, ".local/state/lifeos/imessage"), "outbox");

/**
 * Texts the user a detailed update about an agent they are following by text. The agent's own words may name clients
 * or systems (it isn't bound by the text rules when they drive it at the desk), so a small model rewrites them
 * under the same rules first; if that fails they get a plain pointer instead of raw text.
 *
 * Args:
 *   a: The agent record.
 *   event: What happened, in words ("finished a turn").
 *   raw: The agent's last message or the notification text.
 * Returns:
 *   Nothing (fire and forget; failures are logged).
 */
function textUpdate(a, event, raw) {
  const name = a.title || a.task || a.slug;
  const rules = fs.readFileSync(path.join(LIFEOS, "apps/atlas-imessage/voice-rules.txt"), "utf8").trim();
  const prompt = `${rules}\n\nA coding agent working on "${name}" ${event}. Write the update text to the user: detailed but under about 900 characters, plain text, line breaks between points. Start with the agent's label in square brackets. Cover what it did or found, what it checked, and what it needs from them or does next. Use only what is below.\n\n${String(raw).slice(0, 6000)}`;
  const p = spawn(CLAUDE, ["-p", prompt, "--model", "haiku", "--tools", "", "--no-session-persistence", "--output-format", "text"], { cwd: os.tmpdir(), stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  const done = (text) => {
    try {
      fs.mkdirSync(OUTBOX, { recursive: true });
      const f = path.join(OUTBOX, `agent-${a.id.slice(0, 8)}-${Date.now()}`);
      fs.writeFileSync(`${f}.tmp`, text);
      fs.renameSync(`${f}.tmp`, `${f}.txt`);
    } catch (e) { console.error(`agent update failed: ${e.message}`); }
  };
  p.on("close", (code) => done(code === 0 && out.trim() ? out.trim() : `[${name.split(/\s+/).slice(0, 4).join(" ")}] The agent ${event}. Details are in the Agents tab.`));
}

/**
 * Finds an existing git worktree for a PR number, branch or folder words across the user's repos.
 *
 * Args:
 *   hint: What they said, e.g. "123", "PR 123" or "login-fix".
 * Returns:
 *   Promise of { repo, repoPath, path, branch } or null.
 */
async function findWorktree(hint) {
  const num = String(hint).match(/\b(\d{2,6})\b/)?.[1];
  const words = String(hint).toLowerCase().replace(/\b(pr|pull request|branch|worktree)\b/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  for (const r of listRepos()) {
    let list = [];
    try {
      const raw = await git(r.path, "worktree", "list", "--porcelain");
      list = raw.split("\n\n").map((blk) => ({ path: blk.match(/^worktree (.+)$/m)?.[1], branch: blk.match(/^branch refs\/heads\/(.+)$/m)?.[1] })).filter((w) => w.path && w.branch && w.path !== r.path);
    } catch { continue; }
    let prBranch = null;
    if (num) {
      try { prBranch = JSON.parse((await run("gh", ["pr", "view", num, "--json", "headRefName"], { cwd: r.path, timeout: 20000 })).stdout).headRefName; } catch { /* not a PR in this repo */ }
    }
    const hit = (prBranch && list.find((w) => w.branch === prBranch))
      || (words.length > 2 && list.find((w) => `${path.basename(w.path)} ${w.branch}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").includes(words)));
    if (hit) return { repo: r.name, repoPath: r.path, ...hit };
  }
  return null;
}

/**
 * Starts an agent on an existing worktree (a PR's, say) from a text, briefed with the recent conversation, and
 * runs its first turn. The agent shows up in the Agents tab, can be opened at the desk, and from then on every
 * turn's end is texted to them. If an agent already works that worktree it is reused.
 *
 * Args:
 *   task: What they asked for, in their words.
 *   hint: PR number, branch or worktree words that point at the worktree.
 *   context: Recent conversation lines (already from their thread) so the agent gets what Atlas knows.
 * Returns:
 *   Promise of { agent, reply } like startTextAgent.
 */
export async function startTextAgentOnWorktree(task, hint, context = "") {
  const wt = await findWorktree(hint);
  if (!wt) throw Object.assign(new Error(`no worktree found for "${String(hint).slice(0, 40)}"`), { status: 404 });
  const brief = `the user asked, by text through Atlas: ${JSON.stringify(task)}\n\nYou are working in the existing worktree ${wt.path} on branch ${wt.branch}. ` +
    `Atlas (their chief of staff) is steering you for them: do the work, commit in this worktree (never push), and end each turn with the report described in your rules. ` +
    `Recent conversation between the user and Atlas, for context (it may mention today's meetings or decisions; if something you need is unclear, stop and ask rather than guess):\n\n${context || "(none)"}\n\n${WHERE_TO_LOOK}`;
  let a = agents.find((x) => x.worktree === wt.path);
  if (!a) {
    const baseSha = await git(wt.path, "rev-parse", "HEAD");
    a = launch({
      id: crypto.randomUUID(), slug: slugify(hint || task), task: String(task).slice(0, 120), repo: wt.repo, repoPath: wt.repoPath,
      worktree: wt.path, branch: wt.branch, base: wt.branch, baseSha, engine: "claude", created: new Date().toISOString(), status: "starting", adopted: true,
    }, brief, true);
  }
  const rec = find(a.id);
  const { reply } = await textAgentTurn(rec.id, rec.kickoff ? "" : `${brief.split("\n\nYou are working")[0]}\n\nContinue with this on the same worktree.`);
  return { agent: { id: rec.id, slug: rec.slug, title: rec.title || rec.task, worktree: rec.worktree }, reply };
}

/**
 * Resumes an agent the user already has (started from FOCUS, TODAY or + NEW) so they can drive it by text.
 * If it's running at their desk, the text is relayed into that live session (see relayToLive).
 *
 * Args:
 *   id: The agent id.
 * Returns:
 *   Promise of { agent, reply, tookOver } where reply is where the agent says things stand.
 */
export async function resumeTextAgent(id) {
  const rec = find(id);
  const { reply, tookOver } = await textAgentTurn(rec.id, rec.kickoff ? "" : "the user picked this back up by text. Say where it stands and what you'd do next.");
  return { agent: { id: rec.id, slug: rec.slug, title: rec.title || rec.task, worktree: rec.worktree || null }, reply, tookOver };
}
