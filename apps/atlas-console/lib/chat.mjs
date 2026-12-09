// The console chat: one Claude Code session per day, run in ~/lifeos through the Agent SDK so
// AGENTS.md, SOUL.md and USER.md load. It runs in auto mode; calls the safety check won't clear come to the UI as prompts.
// At rollover (or /new) the old thread is summarized into Atlas/chats/<date>.md and committed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { LIFEOS, STATE, today, readJson, writeJson } from "./paths.mjs";
import { buildShortTerm, CONSOLE_PREAMBLE } from "./memory.mjs";
import { denied } from "./agents.mjs";
import { textTurnBlocked } from "./textrules.mjs";

const STATE_FILE = path.join(STATE, "chat.json");
const TRANSCRIPT = path.join(process.env.IMESSAGE_STATE || path.join(os.homedir(), ".local/state/lifeos/imessage"), "transcript.jsonl");
const TEXT_OFFSET_FILE = path.join(STATE, "imessage-offset.json");
// One copy of the texting voice rules, shared with the iMessage bridge's standalone fallback.
const TEXT_RULES = fs.readFileSync(path.join(LIFEOS, "apps/atlas-imessage/voice-rules.txt"), "utf8").trim();
const SETTINGS = ["user", "project", "local"]; // "project" is what loads AGENTS.md

const fresh = () => ({ date: today(), sessionId: null, memHash: null, messages: [], always: [], nudges: [], texts: [] });
let state = readJson(STATE_FILE, fresh());
state.always ||= [];
state.texts ||= [];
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
  if (turn?.via) { // no one is at the console to answer
    return Promise.resolve({ behavior: "deny", message: "This came by text, so I can't ask for approval. Tell the user what you need and stop." });
  }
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
let turn = null;    // { via, reply: [], resolve, reject } while a turn that came by text is running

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
      // Auto mode skips canUseTool for calls it clears, so the strict list for text turns is enforced here.
      hooks: { PreToolUse: [{ hooks: [async (input) => {
        const why = turn?.via ? textTurnBlocked(input.tool_name, input.tool_input) : null;
        return why ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } } : {};
      }] }] },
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
          current = { id: id(), role: "atlas", text: "", ts: new Date().toISOString(), ...(turn?.via && { via: turn.via }) };
          emit("chat:message", current);
        } else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && current) {
          current.text += ev.delta.text;
          emit("chat:delta", { id: current.id, text: ev.delta.text });
        } else if (ev.type === "content_block_stop" && current) {
          if (current.text.trim()) { state.messages.push(current); save(); turn?.reply.push(current.text.trim()); }
          current = null;
        } else if (ev.type === "content_block_start" && ev.content_block?.type === "thinking") {
          emit("chat:status", { text: "Thinking…" });
        }
      } else if (msg.type === "assistant" && !msg.parent_tool_use_id) {
        for (const block of msg.message.content) {
          if (block.type !== "tool_use") continue;
          push({ role: "tool", tool: block.name, text: describe(block.name, block.input) });
          if (turn?.via) turn.steps.push(block.name);
        }
      } else if (msg.type === "result") {
        if (msg.is_error && msg.subtype !== "error_during_execution") {
          push({ role: "system", text: `Run ended with an error: ${msg.subtype}${msg.errors ? ` · ${msg.errors.join("; ")}` : ""}` });
        }
        emit("chat:done", { cost: msg.total_cost_usd, ms: msg.duration_ms });
        if (turn) { turn.resolve(turn.reply.join("\n\n")); turn = null; }
        setBusy(false);
        idle();
      }
    }
  } catch (err) {
    if (live === me) push({ role: "system", text: `Atlas hit an error: ${err.message}` });
  } finally {
    if (live === me) live = null; // next message starts a fresh process on the same session
    if (turn) { turn.reject(new Error("Atlas stopped before answering")); turn = null; }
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

export async function send(text, { via } = {}) {
  if (busy) throw new Error("Atlas is still answering. Press Esc to interrupt.");
  if (state.date !== today()) await newThread();

  push({ role: "user", text, ...(via && { via }) });
  const parts = [];
  // Texts exchanged while the console was closed, and what Atlas texted on its own, so "yes, do that" has a referent.
  if (state.texts?.length) {
    parts.push(`<imessage-exchange>\nBy iMessage, since the last console message:\n${state.texts.map((t) => `- ${t}`).join("\n")}\n</imessage-exchange>`);
    state.texts = [];
  }
  if (via) parts.push(`<via-text>\nThis message arrived by ${via} on their phone, so answer as one text. ${TEXT_RULES}\n</via-text>`);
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

// When several heartbeat or copilot reports land together (the app was closed, or two jobs finished in the
// same minute) they become ONE message in human language instead of a stack of raw reports. A one-shot,
// tool-less model call writes it; if that fails, a plain "N reports came in" line replaces the dump.
export async function postDigest(items) {
  if (state.date !== today()) await newThread();
  const now = new Date().toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" });
  const prompt = `You are Atlas writing one short message to the user in the console. It is ${now} Central. ${items.length} reports from your background jobs arrived together, oldest first:

${items.map((it, i) => `--- report ${i + 1} (${it.source}) ---\n${it.text.slice(0, 1500)}`).join("\n\n")}

Write one message, three or four sentences at most, plain conversational language, no markdown or bullets and no file paths. Lead with what they should do first. Merge duplicates. Drop anything that is already over (a meeting whose start time has passed, a brief for something earlier today) unless it left something open. Leave out sign-in or tool-availability problems (they are usually fixed by now), and never mention job names. Reply with only the message.`;
  let text = "";
  try {
    const q = query({
      prompt,
      options: {
        cwd: LIFEOS, settingSources: [], maxTurns: 2, permissionMode: "default",
        canUseTool: async () => ({ behavior: "deny", message: "Answer from the reports above; no tools." }),
      },
    });
    for await (const msg of q) if (msg.type === "result" && !msg.is_error) text = String(msg.result || "").trim();
  } catch { /* fall through to the plain line */ }
  if (!text) text = `${items.length} reports came in while you were away. Open the FEED tab to read them.`;
  state.nudges = [...(state.nudges || []), text.slice(0, 1500)];
  push({ role: "nudge", text, source: `digest/${Date.now()}` });
}

// A text from the user's phone, run through today's console thread (same session and memory as typing here).
// Resolves with Atlas's reply for the bridge to text back. If they're mid-answer in the console, waits for it to finish.
export async function sendFromText(text, via = "imessage") {
  const deadline = Date.now() + 5 * 60 * 1000;
  while (busy && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000));
  if (busy) throw new Error("console busy");
  return new Promise((resolve, reject) => {
    turn = { via, reply: [], steps: [], resolve, reject };
    send(text, { via }).catch((err) => { turn = null; reject(err); });
  });
}

/**
 * Tool names used so far in the text turn that is running, for the phone's "working" status.
 *
 * Returns:
 *   { working, steps } where steps is an array of tool names (no inputs: those can name clients or systems).
 */
export function textProgress() { return { working: !!turn, steps: turn ? [...turn.steps] : [] }; }

// Texts the bridge handled without the console (it was closed) and texts Atlas sent on its own (the
// speaker's) arrive as lines in transcript.jsonl. Each becomes a message in today's thread flagged as
// iMessage, and goes into the next prompt so the session knows about it.
let importing = false;
export async function importTexts() {
  if (importing) return;
  importing = true;
  try {
    const { offset = 0 } = readJson(TEXT_OFFSET_FILE, {});
    const size = fs.existsSync(TRANSCRIPT) ? fs.statSync(TRANSCRIPT).size : 0;
    if (size <= offset) return;
    const fd = fs.openSync(TRANSCRIPT, "r");
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    const chunk = buf.toString("utf8");
    const complete = chunk.slice(0, chunk.lastIndexOf("\n") + 1); // a half-written last line waits for next time
    if (!complete) return;
    if (state.date !== today()) await newThread();
    for (const line of complete.split("\n").filter(Boolean)) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (!e.text || !["user", "atlas"].includes(e.role)) continue;
      push({ role: e.role, text: e.text, via: e.via || "imessage", ...(e.ts && { ts: e.ts }) });
      state.texts = [...state.texts, `${e.role === "user" ? "the user" : "You"}: ${e.text.slice(0, 500)}`].slice(-20);
    }
    save();
    writeJson(TEXT_OFFSET_FILE, { offset: offset + Buffer.byteLength(complete) });
  } finally { importing = false; }
}

// Pull in whatever is waiting now, then again whenever the bridge appends.
export function startTextSync() {
  importTexts();
  fs.watchFile(TRANSCRIPT, { interval: 2000 }, () => importTexts());
}
