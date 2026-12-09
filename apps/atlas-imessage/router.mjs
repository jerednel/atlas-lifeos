// Decides whether a text is about driving a coding agent (start one, keep talking to it, switch, stop) or
// ordinary chat. Only texts that look agent-related, or arrive while an agent is being driven, pay for a
// model call; the rest go straight to chat.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { read as readBoard } from "../actions-board/lib/store.mjs";

const NEUTRAL_DIR = path.join(os.homedir(), ".local/state/lifeos/imessage"); // no AGENTS.md here, so the call is quick

/** Cheap pre-filter: words that suggest starting, switching or stopping agent work. */
export const AGENT_HINT = /\b(agents?|worktrees?|work(ing)? on|start on|pick up|resume|switch to|tackle|stop|pause|that'?s all|done with)\b/i;

/**
 * Lists the tasks the user could mean: their own open board items that are in Next or Waiting, or that have a due date.
 *
 * Returns:
 *   Array of { id, title, workstream, due }, capped at 40.
 */
export function candidates() {
  return readBoard().actions
    .filter((a) => a.mine && (["next", "waiting"].includes(a.gtd) || (a.gtd === "inbox" && a.due)))
    .slice(0, 40)
    .map((a) => ({ id: a.id, title: a.title, workstream: a.workstream, due: a.due }));
}

/**
 * Lists the agents the user already has, read from the console's state file (so the bridge can describe them even
 * before it asks the console to do anything): not archived, and Claude agents only, since text can't drive Copilot.
 *
 * Returns:
 *   Array of { id, title, status, branch, repo }, newest first, capped at 25.
 */
export function agentTargets() {
  try {
    const file = path.join(os.homedir(), ".local/state/lifeos/atlas-console/agents.json");
    return JSON.parse(fs.readFileSync(file, "utf8"))
      .filter((a) => !a.archived && (a.engine || "claude") === "claude")
      .slice(0, 25)
      .map((a) => ({ id: a.id, title: a.title || a.task, status: a.status, branch: a.branch || null, repo: a.repo }));
  } catch { return []; }
}

/**
 * Runs a tool-less Haiku call and returns its text.
 *
 * Args:
 *   prompt: The full prompt.
 * Returns:
 *   Promise of the reply text ("" on any failure).
 */
function haiku(prompt) {
  const args = ["-p", prompt, "--model", "haiku", "--output-format", "json", "--tools", "", "--no-session-persistence", "--max-turns", "1"];
  return new Promise((resolve) => {
    const p = spawn("claude", args, { cwd: NEUTRAL_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => p.kill("SIGTERM"), 60000);
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => { clearTimeout(timer); try { resolve(String(JSON.parse(out).result || "")); } catch { resolve(""); } });
  });
}

/**
 * Classifies one text.
 *
 * Args:
 *   text: What the user texted.
 *   mode: The agent being driven, { title, agentId } or null.
 *   cands: Output of candidates().
 *   agents: Output of agentTargets().
 *   lastReply: Atlas's previous text to them, so "the second one" has a referent.
 * Returns:
 *   Promise of { intent: "continue"|"start"|"switch"|"stop"|"other", agentId, actionId, options, label, optionLabels }.
 *   Any failure or unclear answer comes back as intent "other", which is the safe default.
 */
export async function classify({ text, mode, cands, agents = [], lastReply }) {
  const prompt = `You route one text message from the user to Atlas. Reply with JSON only, no prose, no code fence.
Current state: ${mode ? `Atlas is driving a coding agent on "${mode.title}" (agent id ${mode.agentId}).` : "Atlas is not driving any agent."}
Atlas's last text to them: ${JSON.stringify(lastReply || "")}
Agents they already have (id | title | status | branch):
${agents.map((g) => `${g.id} | ${g.title} | ${g.status} | ${g.branch || "no worktree"}`).join("\n") || "(none)"}
Tasks they could start one on (id | title | workstream):
${cands.map((c) => `${c.id} | ${c.title} | ${c.workstream || ""}`).join("\n")}

Their message: ${JSON.stringify(text)}

Choose "intent":
- "continue": only while driving an agent, and the message is about that agent's task or an instruction to it.
- "start": they explicitly ask to work on, open, resume or pick up a task or an existing agent. If they are already driving an agent and name a different one, use "switch".
- "stop": they explicitly end or pause the agent work.
- "other": anything else, including unrelated questions or chat. When unsure, choose "other".
For start and switch: if one of their EXISTING agents clearly matches (by title, topic or branch), give its id as "agentId" and leave actionId null; otherwise "actionId" is the single task that clearly matches. If two or more fit equally well, leave both null and list them in "options" (agent or task ids) with matching "optionLabels" (plain words, at most 5 each, no company names). If none fit but they asks to work on a code change identified by a PR number, branch or worktree (not a board task), keep intent "start", leave both ids null, and put what they used to identify it (e.g. "PR 123" or the branch words) in "hint". Otherwise, if none fit, use "other".
"label" is at most 4 plain words naming the task, no company or system names.
JSON: {"intent":"other","agentId":null,"actionId":null,"hint":"","options":[],"optionLabels":[],"label":""}`;
  const raw = (await haiku(prompt)).replace(/^```(?:json)?|```$/gm, "").trim();
  try {
    const d = JSON.parse(raw);
    const ids = new Set([...cands, ...agents].map((c) => c.id));
    const intent = ["continue", "start", "switch", "stop", "other"].includes(d.intent) ? d.intent : "other";
    return {
      intent, label: String(d.label || "").slice(0, 40), hint: String(d.hint || "").slice(0, 80),
      actionId: cands.some((c) => c.id === d.actionId) ? d.actionId : null,
      agentId: agents.some((g) => g.id === d.agentId) ? d.agentId : null,
      options: (d.options || []).filter((x) => ids.has(x)).slice(0, 4),
      optionLabels: (d.optionLabels || []).map((x) => String(x).slice(0, 40)).slice(0, 4),
    };
  } catch { return { intent: "other", agentId: null, actionId: null, hint: "", options: [], optionLabels: [], label: "" }; }
}
