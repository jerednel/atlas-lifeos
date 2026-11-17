// Read/modify/write for Actions/actions.json, shared by the board server and the job CLI.
// The file is the source of truth (it lives in lifeos under git), so every write re-reads it first
// and swaps it in atomically; a lock file keeps the board and the job from interleaving writes.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const GTD_LISTS = ["inbox", "next", "waiting", "review", "someday", "reference", "done"];

// Board lists that can push a status to the linked Jira ticket (after the user confirms, per ticket).
export const JIRA_TARGETS = { review: "In Review", done: "Done" };

// Fields the board (the user) owns. The job never changes these once an action exists.
export const USER_FIELDS = ["title", "gtd", "notes", "due", "context", "waiting_on", "workstream"];

export function storePath() {
  return process.env.ACTIONS_FILE || path.resolve(import.meta.dirname, "../../../Actions/actions.json");
}

const empty = () => ({ version: 1, updated: null, actions: [] });

export function read(file = storePath()) {
  if (!fs.existsSync(file)) return empty();
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(file, fn) {
  const lock = `${file}.lock`;
  for (let i = 0; ; i++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      // A lock older than 10s belongs to a crashed writer.
      const age = Date.now() - fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (age > 10_000) fs.rmSync(lock, { force: true });
      else if (i > 100) throw new Error(`actions store is locked: ${lock}`);
      else sleep(50);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// Apply `mutate(store)` and save. Returns whatever mutate returns.
export function update(mutate, file = storePath()) {
  return withLock(file, () => {
    const store = read(file);
    const result = mutate(store);
    store.updated = new Date().toISOString();
    store.actions.sort((a, b) => (b.source?.date || "").localeCompare(a.source?.date || "") || a.id.localeCompare(b.id));
    const tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n");
    fs.renameSync(tmp, file);
    return result;
  });
}

const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Stable id: the same action from the same source always gets the same id, so re-runs don't duplicate.
export function actionId(sourceFile, title) {
  const h = crypto.createHash("sha256").update(`${sourceFile || "manual"}|${normalize(title)}`).digest("hex");
  return `act_${h.slice(0, 10)}`;
}

export function initialGtd({ mine, waiting_on }) {
  if (mine) return "inbox";
  return waiting_on ? "waiting" : "reference";
}

// Build a new action from job or capture input. Unknown keys are dropped.
export function makeAction(input, now = new Date().toISOString()) {
  if (!input.title?.trim()) throw new Error("action needs a title");
  const mine = Boolean(input.mine);
  return {
    id: input.id || actionId(input.source?.file, input.title),
    title: input.title.trim(),
    owner: input.owner || (mine ? "The user" : "Unknown"),
    mine,
    origin: input.origin || "captured", // explicit | inferred | captured
    confidence: input.origin === "inferred" ? input.confidence || "medium" : null,
    workstream: input.workstream || null,
    source: input.source || { type: "manual", date: now.slice(0, 10) },
    jira: input.jira || null,
    gtd: GTD_LISTS.includes(input.gtd) ? input.gtd : initialGtd({ mine, waiting_on: input.waiting_on }),
    context: input.context || null,
    due: input.due || null,
    waiting_on: input.waiting_on || null,
    notes: input.notes || "",
    suggest: null,
    created: now,
    updated: now,
    completed: null,
  };
}

// Apply board edits. Only USER_FIELDS change; suggestion accept/dismiss and Jira approvals are handled here too.
//   jira_approve: true   queue the linked ticket's move to match the new list (the sweep applies it)
//   jira_approve: false  cancel a queued move
//   confirm_match: true  the user confirms a link the job only suggested
export function applyUserPatch(action, patch, now = new Date().toISOString()) {
  if (patch.suggest === "accept" && action.suggest?.gtd) patch = { ...patch, gtd: action.suggest.gtd };
  if (patch.suggest === "accept" || patch.suggest === "dismiss") action.suggest = null;
  if (patch.confirm_match && action.jira) action.jira.match = "confirmed";
  applyJiraApproval(action, patch, now);
  for (const key of USER_FIELDS) {
    if (!(key in patch)) continue;
    if (key === "gtd" && !GTD_LISTS.includes(patch.gtd)) throw new Error(`unknown list: ${patch.gtd}`);
    if (key === "title" && !String(patch.title).trim()) throw new Error("title can't be empty");
    action[key] = patch[key] === "" && key !== "notes" ? null : patch[key];
  }
  if ("gtd" in patch) action.completed = patch.gtd === "done" ? action.completed || now : null;
  action.updated = now;
  return action;
}

// A queued Jira move only stands while the card stays in the list it was approved for.
function applyJiraApproval(action, patch, now) {
  const pending = action.jira_sync?.status === "pending";
  const target = JIRA_TARGETS[patch.gtd];
  if (patch.jira_approve === true) {
    if (action.jira?.match !== "confirmed") throw new Error("confirm the Jira link before syncing it");
    if (!target) throw new Error(`the ${patch.gtd} list doesn't map to a Jira status`);
    // from / from_assignee are what the user saw when approving; the sweep holds the move if Jira has changed since.
    action.jira_sync = { target, status: "pending", approved: now, from: action.jira.status || null, from_assignee: action.jira.assignee || null };
  } else if (pending && (patch.jira_approve === false || ("gtd" in patch && JIRA_TARGETS[patch.gtd] !== action.jira_sync.target))) {
    action.jira_sync = null; // moved elsewhere before the sweep ran, so the approval no longer applies
  }
}
