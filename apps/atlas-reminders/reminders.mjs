// Node side of the Reminders bridge: runs reminders.jxa.js through osascript.
import { spawn } from "node:child_process";
import path from "node:path";

const SCRIPT = path.join(import.meta.dirname, "reminders.jxa.js");

/**
 * Runs one request through the JXA script.
 *
 * Args:
 *   req: The request object (see reminders.jxa.js).
 * Returns:
 *   Promise of the parsed JSON result.
 * Throws:
 *   Error with osascript's message, e.g. when Automation access to Reminders was refused.
 */
function call(req) {
  return new Promise((resolve, reject) => {
    const p = spawn("/usr/bin/osascript", ["-l", "JavaScript", SCRIPT, JSON.stringify(req)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(err.trim() || `osascript exited ${code}`));
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`unreadable output: ${out.slice(0, 200)}`)); }
    });
  });
}

/**
 * Reads every reminder in every list.
 *
 * Returns:
 *   Promise of [{ id, list, name, body, completed, due }], due as "YYYY-MM-DD" or null.
 */
export const readReminders = () => call({ op: "read" });

/**
 * Applies a batch of changes in one osascript run.
 *
 * Args:
 *   ops: Array of create, update, move or delete ops (see reminders.jxa.js).
 * Returns:
 *   Promise of one { ok, ... } result per op, in order.
 */
export const applyOps = (ops) => (ops.length ? call({ op: "apply", ops }) : Promise.resolve([]));
