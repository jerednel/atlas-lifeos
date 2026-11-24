// The console chat: one Claude Code session per day, run in ~/lifeos through the Agent SDK so
// AGENTS.md, SOUL.md and USER.md load. It runs in auto mode; calls the safety check won't clear come to the UI as prompts.
// At rollover (or /new) the old thread is summarized into Atlas/chats/<date>.md and committed.
import path from "node:path";
import crypto from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { LIFEOS, STATE, today, readJson, writeJson } from "./paths.mjs";
import { buildShortTerm, CONSOLE_PREAMBLE } from "./memory.mjs";
import { denied } from "./agents.mjs";

const STATE_FILE = path.join(STATE, "chat.json");
const SETTINGS = ["user", "project", "local"]; // "project" is what loads AGENTS.md

const fresh = () => ({ date: today(), sessionId: null, memHash: null, messages: [], always: [], nudges: [] });
let state = readJson(STATE_FILE, fresh());
state.always ||= [];
const pending = new Map();       // permission id -> { resolve, suggestions }
let emit = () => {};

export function onChatEvent(fn) { emit = fn; }
export function chatState() {
  return { date: state.date, busy, messages: state.messages, pending: [...pending.values()].map((p) => p.request) };
}

const save = () => writeJson(STATE_FILE, state);
const id = () => crypto.randomUUID().slice(0, 8);

function push(msg) {
  const m = { id: id(), ts: new Date().toISOString(), ...msg };
  state.messages.push(m);
  save();
  emit("chat:message", m);
  return m;
}

// One readable line per tool call, for the transcript and the permission prompt.
function describe(tool, input = {}) {
  const v = input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.description;
  return v ? String(v).slice(0, 400) : JSON.stringify(input).slice(0, 400);
}

// "Always this session" approvals, kept here for the day's thread. Each message runs a fresh
// Claude Code process, so rules handed back to the CLI would be forgotten by the next turn.
const CHAINED = /[;&|`\n]|\$\(/; // a prefix rule must not also approve "git status; rm -rf …"
function matchesAlways(toolName, input) {
  const target = describe(toolName, input);
  return state.always.some((r) => {
    if (r.toolName !== toolName) return false;
    if (r.exact !== undefined) return r.exact === target;
    if (!r.ruleContent) return true; // whole tool
    if (r.ruleContent.endsWith(":*")) return target.startsWith(r.ruleContent.slice(0, -2)) && !CHAINED.test(target);
    if (r.ruleContent.endsWith("**")) return target.startsWith(r.ruleContent.slice(0, -2).replace(/^\/\//, "/"));
    return r.ruleContent === target;
  });
}

function rememberAlways(p) {
  const rules = (p.suggestions || [])
    .filter((u) => u.type === "addRules" && u.behavior === "allow")
    .flatMap((u) => u.rules);
  state.always.push(...(rules.length ? rules : [{ toolName: p.request.tool, exact: p.request.detail }]));
  save();
}

// Asks the UI and waits, unless the user already said "always" for this call today.
// Plain read-only lookups never get here: Claude Code's own rules allow them.
function askPermission(toolName, input, opts) {
  if (matchesAlways(toolName, input)) {
    push({ role: "system", text: `Allowed (always this session): ${toolName} · ${describe(toolName, input)}` });
    return Promise.resolve({ behavior: "allow" });
  }
  return new Promise((resolve) => {
    const request = {
      id: id(), tool: toolName, detail: describe(toolName, input),
      title: opts.title || `Atlas wants to use ${toolName}`,
      description: opts.description || opts.decisionReason || "",
      canAlways: !opts.suppressAlwaysAllowRule && !!opts.suggestions?.length,
      defaultToNo: !!opts.defaultToNo,
    };
    pending.set(request.id, { request, resolve, suggestions: opts.suggestions });
    emit("chat:permission", request);
    opts.signal?.addEventListener("abort", () => answerPermission(request.id, "deny"));
  });
}

export function answerPermission(reqId, answer) {
  const p = pending.get(reqId);
  if (!p) return false;
  pending.delete(reqId);
  emit("chat:permission-done", { id: reqId, answer });
  push({ role: "system", text: `${answer === "deny" ? "Denied" : "Allowed"}: ${p.request.tool} · ${p.request.detail}` });
  if (answer === "always") rememberAlways(p);
  if (answer === "deny") p.resolve({ behavior: "deny", message: "The user denied this in the Atlas console." });
  else p.resolve({ behavior: "allow", ...(answer === "always" && p.suggestions ? { updatedPermissions: p.suggestions } : {}) });
  return true;
}

// Writes the finished thread to Atlas/chats/<date>.md and files durable facts. Runs unattended,
// so it gets file edits in lifeos plus git add/commit, and nothing else.
async function summarize(old) {
  if (!old.sessionId || !old.messages.some((m) => m.role === "user")) return;
  emit("chat:status", { text: `Filing the ${old.date} thread to long-term memory…` });
  const prompt = `This console thread is closing. Write a summary of it to Atlas/chats/${old.date}.md
(append under a new "## <time>" heading if the file exists): what the user asked, what you answered or
did, open threads, and anything they asked you to remember. Under 300 words, cite files. Then file any
durable facts or rules per "Where things go" in AGENTS.md, if they aren't filed already. Commit with
\`git add\` and \`git commit -m "atlas-console: chat summary ${old.date}"\`. Reply with one line.`;
  try {
    const q = query({
      prompt,
      options: {
        cwd: LIFEOS, resume: old.sessionId, settingSources: SETTINGS, permissionMode: "acceptEdits",
        canUseTool: async (tool, input) =>
          tool === "Bash" && /^git (add|commit)\b/.test(input.command || "")
            ? { behavior: "allow" }
            : { behavior: "deny", message: "Only edits and git add/commit are allowed while filing a summary." },
      },
    });
    for await (const msg of q) {
      if (msg.type === "result") push({ role: "system", text: `Filed ${old.date} thread: ${msg.result || msg.subtype}` });
    }
  } catch (err) {
    push({ role: "system", text: `Couldn't file the ${old.date} thread: ${err.message}` });
  }
}

// One live Claude Code process per thread: messages stream into it, so replies start without a
// process launch each turn. It shuts down after IDLE_MS and comes back (same session) on demand.
const IDLE_MS = 20 * 60 * 1000;
let live = null;   // { q, push, idleTimer }
let busy = false;  // a turn is in progress
let current = null; // the Atlas message text is streaming into

function userMessage(text) {
  return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, origin: { kind: "human" } };
}

// Starts the process (if it isn't running) without sending anything, so it's warm by the time
// the user hits Enter. The UI calls this when they start typing.
export function warm() {
  if (state.date !== today() || live) return;
  const inbox = [];
  let wake = null;
  async function* input() {
    while (true) {
      while (inbox.length) yield inbox.shift();
      await new Promise((r) => { wake = r; });
      wake = null;
    }
  }
  const mem = buildShortTerm();
  const first = !state.sessionId;
  if (first) { state.memHash = mem.hash; save(); }
  const q = query({
    prompt: input(),
    options: {
      cwd: LIFEOS,
      settingSources: SETTINGS,
      includePartialMessages: true,
      // Auto mode, like the AGENTS tab: Claude Code's safety check approves routine calls, the hard
      // stops in agents-denied-tools always apply, and anything the check won't clear still comes
      // to the UI through askPermission.
      permissionMode: "auto",
      disallowedTools: denied(),
      canUseTool: askPermission,
      ...(first
        ? { systemPrompt: { type: "preset", preset: "claude_code", append: `${CONSOLE_PREAMBLE}\n\n${mem.text}`, snapshot: true },
            title: `Atlas console ${state.date}` }
        : { resume: state.sessionId }),
    },
  });
  live = { q, push: (text) => { inbox.push(userMessage(text)); wake?.(); }, idleTimer: null };
  pump(live);
  idle();
}

function idle() {
  if (!live) return;
  clearTimeout(live.idleTimer);
  live.idleTimer = setTimeout(() => { if (!busy) stopLive(); }, IDLE_MS);
}

function stopLive() {
  if (!live) return;
  clearTimeout(live.idleTimer);
  try { live.q.close(); } catch { /* already gone */ }
  live = null;
}

function setBusy(b) {
  busy = b;
  emit("chat:busy", { busy: b });
  if (!b) for (const reqId of pending.keys()) answerPermission(reqId, "deny");
}

// Reads everything the live process emits for as long as it runs.
async function pump(me) {
  try {
    for await (const msg of me.q) {
      if (msg.type === "system" && msg.subtype === "init") {
        if (state.sessionId !== msg.session_id) { state.sessionId = msg.session_id; save(); }
      } else if (msg.type === "stream_event" && !msg.parent_tool_use_id) {
        const ev = msg.event;
        if (ev.type === "content_block_start" && ev.content_block?.type === "text") {
          current = { id: id(), role: "atlas", text: "", ts: new Date().toISOString() };
          emit("chat:message", current);
        } else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && current) {
          current.text += ev.delta.text;
          emit("chat:delta", { id: current.id, text: ev.delta.text });
        } else if (ev.type === "content_block_stop" && current) {
          if (current.text.trim()) { state.messages.push(current); save(); }
          current = null;
        } else if (ev.type === "content_block_start" && ev.content_block?.type === "thinking") {
          emit("chat:status", { text: "Thinking…" });
        }
      } else if (msg.type === "assistant" && !msg.parent_tool_use_id) {
        for (const block of msg.message.content) {
          if (block.type === "tool_use") push({ role: "tool", tool: block.name, text: describe(block.name, block.input) });
        }
      } else if (msg.type === "result") {
        if (msg.is_error && msg.subtype !== "error_during_execution") {
          push({ role: "system", text: `Run ended with an error: ${msg.subtype}${msg.errors ? ` · ${msg.errors.join("; ")}` : ""}` });
        }
        emit("chat:done", { cost: msg.total_cost_usd, ms: msg.duration_ms });
        setBusy(false);
        idle();
      }
    }
  } catch (err) {
    if (live === me) push({ role: "system", text: `Atlas hit an error: ${err.message}` });
  } finally {
    if (live === me) live = null; // next message starts a fresh process on the same session
    if (busy) setBusy(false);
  }
}

// Close the current thread (if any) and start a clean one. Used at rollover and by /new.
export async function newThread() {
  stopLive();
  const old = state;
  state = fresh();
  save();
  emit("chat:reset", chatState());
  await summarize(old);
}

export async function send(text) {
  if (busy) throw new Error("Atlas is still answering. Press Esc to interrupt.");
  if (state.date !== today()) await newThread();

  push({ role: "user", text });
  const parts = [];
  // Nudges the heartbeat posted since the last message, so "do it" or "snooze" has a referent.
  if (state.nudges?.length) {
    parts.push(`<heartbeat-nudges>\nYour heartbeat posted these to the user in the console since their last message:\n${state.nudges.map((n) => `- ${n}`).join("\n")}\n</heartbeat-nudges>`);
    state.nudges = [];
  }
  // Short-term memory rides in the system prompt at the start of the day, then only when it changes.
  const mem = buildShortTerm();
  if (state.sessionId && mem.hash !== state.memHash) parts.push(`<short-term-memory>\n${mem.text}\n</short-term-memory>`);
  state.memHash = mem.hash;
  save();

  warm();
  setBusy(true);
  live.push([...parts, text].join("\n\n"));
}

export async function interrupt() {
  if (!busy || !live) return false;
  await live.q.interrupt();
  push({ role: "system", text: "Interrupted." });
  return true;
}

// A heartbeat nudge becomes a message from Atlas in today's thread. No model call: the text is
// the heartbeat's own report, and Atlas sees it with the user's next message.
export async function postNudge(text, source, extra = {}) { // extra: { agent } for coding-agent nudges
  if (state.messages.some((m) => m.role === "nudge" && m.source === source)) return;
  if (state.date !== today()) await newThread();
  state.nudges = [...(state.nudges || []), text.slice(0, 1500)];
  push({ role: "nudge", text, source, ...extra });
}
