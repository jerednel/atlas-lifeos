// FOCUS tab: Atlas in copilot mode. The copilot job (jobs/copilot) writes Copilot/focus.json, the
// ranked stack of what the user is driving; this module serves it with their overrides applied and
// writes those overrides (pin, snooze, done) to Copilot/overrides.json, which the job reads but never
// writes. WHAT NOW? runs the job on demand.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { LIFEOS, today, readJson, writeJson } from "./paths.mjs";
import { agentForThread, createThreadAgent } from "./agents.mjs";

const FOCUS = path.join(LIFEOS, "Copilot/focus.json");
const OVERRIDES = path.join(LIFEOS, "Copilot/overrides.json");
const blank = () => ({ pinned: [], snoozed: {}, done: {} });
let running = null; // { started } while an on-demand pass runs

export function focusView() {
  const focus = readJson(FOCUS, {});
  const mine = { ...blank(), ...readJson(OVERRIDES, {}) };
  const day = today();
  const threads = (focus.threads || []).map((t) => ({
    ...t,
    pinned: mine.pinned.includes(t.id),
    snoozed: mine.snoozed[t.id] > day ? mine.snoozed[t.id] : null,
    status: mine.done[t.id] ? "done" : t.status,
    agent: agentForThread(t.id),
  }));
  // The user's pins lead in their order; the rest keep the copilot's rank. Done sinks to the bottom.
  const order = (t) => (t.status === "done" ? 2 : t.pinned ? 0 : 1);
  threads.sort((a, b) => order(a) - order(b)
    || (a.pinned && b.pinned ? mine.pinned.indexOf(a.id) - mine.pinned.indexOf(b.id) : (a.rank ?? 99) - (b.rank ?? 99)));
  return { ...focus, threads, running: !!running, today: day };
}

// op: pin | unpin | snooze (until tomorrow, or `until`) | unsnooze | done | undone
export function focusAct({ id, op, until }) {
  if (!id || !["pin", "unpin", "snooze", "unsnooze", "done", "undone"].includes(op)) throw Object.assign(new Error("id and a valid op required"), { status: 400 });
  const mine = { ...blank(), ...readJson(OVERRIDES, {}) };
  const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return today(d); })();
  mine.pinned = mine.pinned.filter((x) => x !== id);
  if (op === "pin") mine.pinned.push(id);
  if (op === "snooze") mine.snoozed[id] = until || tomorrow;
  if (op === "unsnooze") delete mine.snoozed[id];
  if (op === "done") mine.done[id] = today();
  if (op === "undone") delete mine.done[id];
  // Overrides for threads that no longer exist would pile up forever; keep only live ids.
  const live = new Set((readJson(FOCUS, {}).threads || []).map((t) => t.id));
  for (const k of ["snoozed", "done"]) for (const x of Object.keys(mine[k])) if (!live.has(x)) delete mine[k][x];
  mine.pinned = mine.pinned.filter((x) => live.has(x));
  writeJson(OVERRIDES, mine);
  execFile("git", ["-C", LIFEOS, "commit", "-q", "-m", `copilot: ${op} ${id}`, "--", "Copilot/overrides.json"], () => {});
  return focusView();
}

// SEND TO AGENT: start an agent on the thread (or return the one already on it).
export function threadToAgent({ id, engine }) {
  const t = (readJson(FOCUS, {}).threads || []).find((x) => x.id === id);
  if (!t) throw Object.assign(new Error("no such thread"), { status: 404 });
  return createThreadAgent(t, engine);
}

// WHAT NOW?: one copilot pass right away. Its reply lands in the feed like any job run.
export function whatNow(onDone) {
  if (running) return { running: true };
  running = { started: Date.now() };
  const child = spawn("/bin/bash", [path.join(LIFEOS, "jobs/run-job.sh"), "copilot", "Trigger: now"], {
    cwd: LIFEOS, env: { ...process.env, SKIP_PRECHECK: "1" }, stdio: "ignore",
  });
  const finish = (code) => { running = null; onDone?.(code); };
  child.on("exit", finish);
  child.on("error", () => finish(-1));
  return { running: true };
}

// Tell the UI whenever the job rewrites the stack (atomic rename, so poll the stat).
export function watchFocus(cb) {
  fs.watchFile(FOCUS, { interval: 3000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) cb(); });
}
