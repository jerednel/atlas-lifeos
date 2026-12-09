// Asks Atlas (a headless Claude Code run in ~/lifeos, so AGENTS.md, SOUL.md and USER.md load) to answer a text.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const LIFEOS = process.env.LIFEOS || path.join(process.env.HOME, "lifeos");
const TIMEOUT_MS = 10 * 60 * 1000;

// The phone channel is the most exposed one (Apple's servers, a lock-screen preview), so it gets the
// strict job deny list rather than the console's lighter one. The voice rules are shared with the console
// (voice-rules.txt), which answers texts in its own thread when it's running.
const RULES = fs.readFileSync(path.join(import.meta.dirname, "voice-rules.txt"), "utf8").trim();

/**
 * Reads the deny list the jobs use, one rule per line (# comments allowed).
 *
 * Returns:
 *   Array of rule strings, empty if the file is missing.
 */
function denyRules() {
  try {
    return fs.readFileSync(path.join(LIFEOS, "jobs/denied-tools.common"), "utf8")
      .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  } catch { return []; }
}

/**
 * Runs `claude -p` once.
 *
 * Args:
 *   prompt: What the user said.
 *   sessionId: Session to resume, or null to start a new one.
 * Returns:
 *   Promise of { ok, text, sessionId } where text is Atlas's reply (or the error).
 */
function runClaude(prompt, sessionId) {
  const args = ["-p", prompt, "--permission-mode", "auto", "--output-format", "json", "--append-system-prompt", RULES];
  if (sessionId) args.push("--resume", sessionId);
  const deny = [...denyRules(), "Agent", "Task"]; // a helper started from a text can't be tracked or reported back
  if (deny.length) args.push("--disallowedTools", ...deny); // last: the flag is variadic
  return new Promise((resolve) => {
    const p = spawn("claude", args, { cwd: LIFEOS, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGTERM"), TIMEOUT_MS);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        resolve({ ok: code === 0 && !j.is_error, text: String(j.result || "").trim(), sessionId: j.session_id || sessionId });
      } catch {
        resolve({ ok: false, text: err.trim().slice(0, 300) || `claude exited ${code}`, sessionId });
      }
    });
  });
}

/**
 * Gets Atlas's reply to a text. Resumes the day's session so the conversation has memory; if that
 * session can't be resumed (cleaned up, say), it starts a fresh one instead of failing.
 *
 * Args:
 *   prompt: What the user said (several quick texts are joined by the caller).
 *   sessionId: Today's session id, or null.
 * Returns:
 *   Promise of { ok, text, sessionId }.
 */
export async function ask(prompt, sessionId) {
  const first = await runClaude(prompt, sessionId);
  if (first.ok || !sessionId) return first;
  return runClaude(prompt, null);
}
