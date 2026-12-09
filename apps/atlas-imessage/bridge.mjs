// The iMessage bridge: a long-running process (its own LaunchAgent, see service.sh). Two jobs:
//   in:  poll chat.db for texts from the user to the Atlas account, ask Atlas, text the answer back.
//   out: send anything dropped in the outbox, so scheduled jobs and the speaker can talk to them.
// Outbox: write `<name>.tmp`, then rename it to `<name>.txt` (so a half-written file is never sent).
// Config and state live outside git in ~/.local/state/lifeos/imessage/.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { maxRowid, newMessages, sendMessage } from "./imessage.mjs";
import { ask } from "./agent.mjs";
import * as tg from "./telegram.mjs";
import { AGENT_HINT, agentTargets, candidates, classify } from "./router.mjs";

const DIR = process.env.IMESSAGE_STATE || path.join(os.homedir(), ".local/state/lifeos/imessage");
const OUTBOX = path.join(DIR, "outbox");
const SENT = path.join(DIR, "sent");
const STATE_FILE = path.join(DIR, "state.json");
const TRANSCRIPT = path.join(DIR, "transcript.jsonl"); // read by the console, which shows these in its thread
const POLL_MS = 3000;
const BATCH_WAIT_MS = 2000;   // rapid-fire texts become one question
const AGENT_IDLE_MS = 2 * 60 * 60 * 1000; // agent mode ends after two hours of silence
const MAX_CHARS = 1200;       // a text, not an essay

const config = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8"));
const CONSOLE_URL = config.consoleUrl || "http://127.0.0.1:4748";
const TELEGRAM = config.transport === "telegram";
const VIA = TELEGRAM ? "telegram" : "imessage";
let state = { lastRowid: null, tgOffset: null, sessionId: null, sessionDate: null, agentMode: null, lastReply: "" };
try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) }; } catch { /* first run */ }
let busy = false;
let typingTimer = null; // the "typing…" refresh while Atlas works on a Telegram reply

/** Sends one text to the user over the active transport (outbox and replies). */
const deliver = (text) => (TELEGRAM ? tg.send(text) : sendMessage(config.sendTo, text));

const log = (...a) => console.log(new Date().toISOString(), ...a); // ids and lengths only, never message content
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const todayStr = () => new Date().toLocaleDateString("en-CA"); // local date, YYYY-MM-DD

/**
 * Turns Atlas's markdown-ish answer into something that reads right in Messages.
 *
 * Args:
 *   text: The raw reply.
 * Returns:
 *   Plain text, clipped to MAX_CHARS at a sentence or line end where possible.
 */
function toText(text, max = MAX_CHARS) {
  const plain = text
    .replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^#+\s*/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"));
  return `${cut.slice(0, end > 400 ? end + 1 : max).trim()}\n(more in the console)`;
}

/**
 * Adds lines to the shared transcript the console imports into its thread.
 *
 * Args:
 *   entries: [{ role: "user" | "atlas", text }] in order.
 * Returns:
 *   Nothing.
 */
function appendTranscript(entries) {
  const ts = new Date().toISOString();
  fs.appendFileSync(TRANSCRIPT, entries.map((e) => JSON.stringify({ ts, via: VIA, ...e })).join("\n") + "\n");
}

/**
 * POSTs JSON to the console and waits for the answer.
 *
 * Args:
 *   route: The console path, e.g. "/api/imessage".
 *   payload: The JSON body.
 *   timeoutMs: How long to wait (agent turns can run for many minutes).
 * Returns:
 *   Promise of the parsed JSON reply, or null if the console isn't reachable (not running, an older
 *   version without the route) so the caller can fall back.
 */
function postConsole(route, payload, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.request(`${CONSOLE_URL}${route}`, { method: "POST", headers: { "content-type": "application/json" }, timeout: timeoutMs }, (res) => {
      let raw = "";
      res.on("data", (d) => (raw += d));
      res.on("end", () => { try { resolve(res.statusCode === 200 ? JSON.parse(raw) : null); } catch { resolve(null); } });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, error: "timed out" }); });
    req.end(JSON.stringify(payload));
  });
}

const STEP_LABEL = [
  [/^(Read|NotebookRead)$/, "📖 Reading"], [/^(Edit|Write|NotebookEdit)$/, "✏️ Editing"], [/^Bash$/, "⚙️ Running a command"],
  [/^(Grep|Glob)$/, "🔎 Searching files"], [/search|glean|fetch/i, "🔎 Searching"], [/^(WebFetch|WebSearch)$/, "🌐 Looking online"],
  [/^(Agent|Task)$/, "🤖 Asking a helper"], [/^mcp__/, "🗂 Checking a connected tool"],
];

/**
 * Builds the status text: only generic icons and verbs, never tool inputs (those can name clients or systems).
 *
 * Args:
 *   steps: Tool names used so far.
 * Returns:
 *   Multi-line status string.
 */
function statusText(steps) {
  const counts = new Map();
  for (const t of steps) {
    const label = (STEP_LABEL.find(([re]) => re.test(t)) || [0, "🛠 Working"])[1];
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const lines = [...counts].slice(-5).map(([l, n]) => (n > 1 ? `${l} ×${n}` : l));
  return ["🧠 Working on it…", ...lines].join("\n");
}

/**
 * Shows a live "working" message in Telegram while the console works on a text: it appears after a few
 * seconds (quick answers get none), updates as tools run, and is deleted before the answer is sent.
 *
 * Returns:
 *   Async function that stops the updates and removes the message.
 */
function watchProgress() {
  let id = null, last = "", stopped = false;
  const started = Date.now();
  const timer = setInterval(async () => {
    if (stopped || Date.now() - started < 4000) return;
    const p = await new Promise((resolve) => http.get(`${CONSOLE_URL}/api/imessage/progress`, { timeout: 2000 }, (res) => {
      let raw = ""; res.on("data", (d) => (raw += d)); res.on("end", () => { try { resolve(JSON.parse(raw)); } catch { resolve(null); } });
    }).on("error", () => resolve(null)));
    if (stopped) return;
    const text = statusText(p?.steps || []);
    if (id === null) { id = 0; id = await tg.sendStatus(text); last = text; if (stopped && id) tg.deleteMessage(id); } // 0 = send in flight
    else if (id && text !== last) { last = text; await tg.editStatus(id, text); }
  }, 2500);
  return async () => { stopped = true; clearInterval(timer); await sleep(50); if (id) await tg.deleteMessage(id); };
}

/**
 * Asks the console to answer a text in today's thread (same session and memory as typing there).
 *
 * Args:
 *   text: What the user texted.
 * Returns:
 *   Promise of Atlas's reply text, or null if the console couldn't take it (closed, older version, or busy),
 *   in which case the caller answers on its own.
 */
async function askConsole(text) {
  const stop = TELEGRAM ? watchProgress() : () => {};
  let j;
  try { j = await postConsole("/api/imessage", { text, via: VIA }, 20 * 60 * 1000); } finally { await stop(); }
  if (!j) return null;
  if (j.ok) return j.reply || "";
  log("console said:", j.error);
  if (j.error === "console busy") return null;
  return j.error === "timed out" ? "Still working on that. Check the console." : "I hit an error on that one. Try again, or open the console.";
}

/**
 * Handles texts about driving a coding agent: starting one on a task (matched from their board), talking to
 * it, switching, or stopping. Anything else while an agent is active pauses agent mode and goes to normal
 * chat. Agent work needs the Atlas app open, because the app owns the worktrees and sessions.
 *
 * Args:
 *   text: What the user texted.
 * Returns:
 *   Promise of { body, prefix, note }: body is the reply text if this was agent business (null means "answer
 *   as normal chat"), prefix is a line to put before the chat answer, note a line to add after.
 */
async function routeAgent(text) {
  let note = "";
  if (state.agentMode && Date.now() - state.agentMode.lastAt > AGENT_IDLE_MS) {
    note = `(I stopped driving the ${state.agentMode.label} agent after two hours.)`;
    state.agentMode = null;
  }
  const mode = state.agentMode;
  if (!mode && !AGENT_HINT.test(text)) return { body: null, note };
  const cands = candidates(), agents = agentTargets();
  const d = await classify({ text, mode, cands, agents, lastReply: state.lastReply });
  log(`routed: ${d.intent}`);

  const call = async (payload, label) => {
    const slow = setTimeout(() => deliver(`On it: ${label}.`).catch(() => {}), 15000);
    try { return await postConsole("/api/imessage/agent", payload, 35 * 60 * 1000); } finally { clearTimeout(slow); }
  };
  const answer = (r, label) => {
    if (!r) return "Agents need the Atlas app open. Open it and text me again.";
    if (!r.ok) return `The ${label} agent hit a snag: ${String(r.error).slice(0, 160)}`;
    return `[${label}] ${toText(r.reply, 3000) || "Done."}`;
  };

  if (mode && d.intent === "continue") {
    const r = await call({ op: "turn", agentId: mode.agentId, text }, mode.label);
    if (r?.ok) state.agentMode.lastAt = Date.now();
    return { body: answer(r, mode.label), note };
  }
  if ((d.intent === "start" || d.intent === "switch") && d.agentId) { // an agent they already have
    const g = agents.find((x) => x.id === d.agentId);
    const label = d.label || g.title.split(/\s+/).slice(0, 4).join(" ");
    const r = await call({ op: "resume", agentId: d.agentId }, label);
    if (r?.ok) state.agentMode = { agentId: d.agentId, title: g.title, label, lastAt: Date.now() };
    return { body: answer(r, label), note };
  }
  if ((d.intent === "start" || d.intent === "switch") && d.actionId) {
    const c = cands.find((x) => x.id === d.actionId);
    const label = d.label || c.title.split(/\s+/).slice(0, 4).join(" ");
    const r = await call({ op: "start", actionId: d.actionId }, label);
    if (r?.ok) state.agentMode = { agentId: r.agent.id, title: c.title, label, lastAt: Date.now() };
    return { body: answer(r, label), note };
  }
  if ((d.intent === "start" || d.intent === "switch") && d.hint) { // a PR or branch, not a board task
    const label = d.label || d.hint;
    const r = await call({ op: "task", text, hint: d.hint }, label);
    if (r?.ok) state.agentMode = { agentId: r.agent.id, title: r.agent.title, label, lastAt: Date.now() };
    return { body: answer(r, label), note };
  }
  if ((d.intent === "start" || d.intent === "switch") && d.options.length > 1) {
    return { body: `Which one? ${d.optionLabels.map((l, i) => `${i + 1}) ${l || d.options[i]}`).join("  ")}`, note };
  }
  if ((d.intent === "start" || d.intent === "switch") && agents.length) { // wants an agent but didn't say which
    const recent = agents.slice(0, 4).map((g, i) => `${i + 1}) ${g.title.split(/\s+/).slice(0, 6).join(" ")}`);
    return { body: `Which agent? ${recent.join("  ")}`, note };
  }
  if (mode && d.intent === "stop") {
    state.agentMode = null;
    return { body: `Okay, I stopped driving the ${mode.label} agent. It's in your AGENTS tab whenever you sit down.`, note };
  }
  if (mode) { // something else entirely: leave agent mode and answer as normal chat
    state.agentMode = null;
    return { body: null, prefix: `Pausing the ${mode.label} agent.`, note };
  }
  return { body: null, note };
}

/**
 * Collects the texts sent from the outbox in the last 12 hours (the speaker's and the jobs'), because the
 * reply session can't see them and their answer ("yes, do that") only makes sense next to the question.
 *
 * Returns:
 *   String to put in front of their message, or "" if nothing was sent recently.
 */
function recentSent() {
  const cutoff = Date.now() - 12 * 3600e3;
  const texts = fs.readdirSync(SENT).filter((f) => f.endsWith(".txt")).sort().slice(-3)
    .filter((f) => fs.statSync(path.join(SENT, f)).mtimeMs > cutoff)
    .map((f) => fs.readFileSync(path.join(SENT, f), "utf8").trim());
  return texts.length ? `[Texts you sent them recently, oldest first, so their reply makes sense:\n${texts.join("\n---\n")}]\n\nTheir message:\n` : "";
}

/**
 * Answers whatever new texts have arrived. The row pointer moves before Atlas runs, so a crash
 * can drop a text but never reply to it twice; a failure is reported by text instead.
 *
 * Returns:
 *   Promise that resolves when done (also when there was nothing new).
 */
async function handleIncoming() {
  const q = { accountLogin: config.accountLogin, handles: config.handles };
  const fetchNew = async () => {
    if (!TELEGRAM) return { msgs: await newMessages({ ...q, afterRowid: state.lastRowid }) };
    const r = await tg.poll(state.tgOffset);
    if (!r.msgs.length && r.next !== state.tgOffset) { state.tgOffset = r.next; save(); } // pairing chatter, strangers
    return r;
  };
  let { msgs } = await fetchNew();
  if (!msgs.length) return;
  await sleep(BATCH_WAIT_MS);
  const second = await fetchNew();
  msgs = second.msgs;
  if (!msgs.length) return;
  if (TELEGRAM) state.tgOffset = second.next; else state.lastRowid = msgs[msgs.length - 1].id;
  if (TELEGRAM) { tg.typing(); typingTimer = setInterval(() => tg.typing(), 4000); }
  if (state.sessionDate !== todayStr()) { state.sessionId = null; state.sessionDate = todayStr(); }
  save();
  log(`incoming ${msgs.length} message(s) via ${VIA}`);

  const text = msgs.map((m) => m.text).join("\n");
  const routed = await routeAgent(text);
  let body;
  if (routed.body !== null) { // agent business: it isn't in the console thread, so log it there
    body = routed.body;
    appendTranscript([{ role: "user", text }, { role: "atlas", text: body }]);
  } else {
    body = await askConsole(text);
    if (body === null) { // console closed: answer here, and log it so the console shows it next time it opens
      const reply = await ask(recentSent() + text, state.sessionId);
      state.sessionId = reply.sessionId;
      if (!reply.ok) log("claude failed:", reply.text.slice(0, 200));
      body = reply.ok && reply.text ? toText(reply.text) : "I hit an error on that one. Try again, or open the console.";
      appendTranscript([{ role: "user", text }, { role: "atlas", text: body }]);
    } else body = toText(body) || "Done.";
    if (routed.prefix) body = `${routed.prefix}\n${body}`;
  }
  if (routed.note) body = `${body}\n${routed.note}`;
  state.lastReply = body.slice(0, 300);
  save();
  clearInterval(typingTimer);
  await deliver(body);
  log(`replied (${body.length} chars)`);
}

/**
 * Sends each queued outbox file to the user, then moves it to sent/ (kept for audit).
 *
 * Returns:
 *   Promise that resolves when the outbox is empty or a send failed (it retries next tick).
 */
async function flushOutbox() {
  const files = fs.readdirSync(OUTBOX).filter((f) => f.endsWith(".txt")).sort();
  for (const f of files) {
    const text = fs.readFileSync(path.join(OUTBOX, f), "utf8").trim();
    const limit = f.startsWith("agent-") ? 3000 : MAX_CHARS; // agent updates are the detailed ones
    if (text) { if (!(await deliver(toText(text, limit)))) return; appendTranscript([{ role: "atlas", text: toText(text, limit) }]); }
    fs.renameSync(path.join(OUTBOX, f), path.join(SENT, f));
    log(`sent outbox ${f}`);
  }
}

/** One pass of the loop; errors are logged and retried on the next pass instead of killing the process. */
async function tick() {
  if (busy) return;
  busy = true;
  try {
    await handleIncoming();
    await flushOutbox();
  } catch (e) {
    log("tick failed:", e.message);
  } finally {
    clearInterval(typingTimer);
    busy = false;
  }
}

fs.mkdirSync(OUTBOX, { recursive: true });
fs.mkdirSync(SENT, { recursive: true });
if (!TELEGRAM && state.lastRowid == null) {
  try { state.lastRowid = await maxRowid(); save(); log(`first run, starting after row ${state.lastRowid}`); }
  catch (e) { log("cannot read chat.db (Full Disk Access for node?):", e.message); process.exit(1); }
}
log(`atlas bridge up (${VIA})`);
setInterval(tick, POLL_MS);
