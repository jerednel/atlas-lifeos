// Hard stops for turns that arrive by text. Those turns can't show an approval prompt and the phone
// channel is the most exposed one, so they follow the strict job deny list (jobs/denied-tools.common):
// no pushes, no Jira or Confluence writes, no edits to Atlas's own rules. The console's own turns keep
// the lighter list in agents-denied-tools.
import fs from "node:fs";
import path from "node:path";
import { LIFEOS } from "./paths.mjs";

/**
 * Turns a deny-rule glob into a regular expression ("*" matches anything, "**" also crosses folders).
 *
 * Args:
 *   glob: The pattern from a rule, e.g. "git push*" or "/Users/x/lifeos/jobs/*\/SKILL.md".
 * Returns:
 *   A RegExp anchored to the whole string.
 */
function globToRegExp(glob) {
  const body = glob.split("**").map((part) => part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*");
  return new RegExp(`^${body}$`);
}

/**
 * Reads the deny list and sorts it into matchers.
 *
 * Returns:
 *   { bash: RegExp[], tools: Set of exact tool names, paths: RegExp[] }.
 */
function loadRules() {
  // Helpers started inside a text turn vanish: no Agents-tab entry, and nothing to report back later.
  const rules = { bash: [], tools: new Set(["Agent", "Task"]), paths: [] };
  let lines = [];
  try { lines = fs.readFileSync(path.join(LIFEOS, "jobs/denied-tools.common"), "utf8").split("\n"); } catch { return rules; }
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(\w+)\((.*)\)$/);
    if (!m) rules.tools.add(line);                              // a whole tool, e.g. an MCP write
    else if (m[1] === "Bash") rules.bash.push(globToRegExp(m[2]));
    else if (m[1] === "Edit") rules.paths.push(globToRegExp(m[2].replace(/^\/\//, "/")));
  }
  return rules;
}

const RULES = loadRules(); // read once; restart the console after editing the deny list

/**
 * Checks one tool call against the strict list.
 *
 * Args:
 *   tool: The tool name, e.g. "Bash" or "mcp__atlassian__editJiraIssue".
 *   input: The tool's input object.
 * Returns:
 *   A reason string if the call must be refused, otherwise null.
 */
export function textTurnBlocked(tool, input = {}) {
  const why = "Not allowed on a turn that came by text. Tell the user to do it in the console.";
  if (RULES.tools.has(tool)) return why;
  if (tool === "Bash" && RULES.bash.some((re) => re.test(String(input.command || "").trim()))) return why;
  if (["Edit", "Write", "NotebookEdit"].includes(tool) && RULES.paths.some((re) => re.test(String(input.file_path || input.notebook_path || "")))) return why;
  return null;
}
