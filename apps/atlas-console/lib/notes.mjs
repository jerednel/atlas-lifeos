// Daily notes: Daily/YYYY-MM-DD.md in lifeos (the same file Obsidian's Daily Notes plugin opens).
// Saves land on disk at once; a git commit follows once the note has been quiet for a few minutes,
// so typing doesn't make a commit per keystroke.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { LIFEOS, today } from "./paths.mjs";

export const DAILY = path.join(LIFEOS, "Daily");
const COMMIT_AFTER_MS = 3 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const timers = new Map(); // date -> pending commit timer

function fileFor(date) {
  if (!DATE.test(date)) throw Object.assign(new Error("bad date"), { status: 400 });
  return path.join(DAILY, `${date}.md`);
}

const mtimeOf = (file) => (fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0);

export function readNote(date = today()) {
  const file = fileFor(date);
  const exists = fs.existsSync(file);
  return { date, exists, text: exists ? fs.readFileSync(file, "utf8") : "", mtime: mtimeOf(file) };
}

// baseMtime is the version the editor started from. If the file changed underneath (Obsidian,
// a job), refuse and hand back the current text instead of overwriting it.
export function saveNote(date, text, baseMtime) {
  const file = fileFor(date);
  const current = mtimeOf(file);
  if (current && baseMtime !== undefined && Math.abs(current - baseMtime) > 1) {
    return { conflict: true, ...readNote(date) };
  }
  if (!text.trim() && !current) return { mtime: 0 }; // don't create empty notes
  fs.mkdirSync(DAILY, { recursive: true });
  fs.writeFileSync(file, text);
  scheduleCommit(date);
  return { mtime: mtimeOf(file) };
}

export function listNotes() {
  try {
    return fs.readdirSync(DAILY).filter((f) => DATE.test(f.slice(0, 10)) && f.endsWith(".md"))
      .map((f) => f.slice(0, 10)).sort().reverse();
  } catch { return []; }
}

function scheduleCommit(date) {
  clearTimeout(timers.get(date));
  timers.set(date, setTimeout(() => commit(date), COMMIT_AFTER_MS));
}

// Commits only this note's path, so anything else staged in lifeos is left alone.
function commit(date) {
  timers.delete(date);
  const rel = path.relative(LIFEOS, fileFor(date));
  try {
    execFileSync("git", ["-C", LIFEOS, "add", "--", rel]);
    execFileSync("git", ["-C", LIFEOS, "diff", "--cached", "--quiet", "--", rel]);
    return; // nothing changed since the last commit
  } catch { /* diff exits 1 when there are staged changes: commit them */ }
  try { execFileSync("git", ["-C", LIFEOS, "commit", "-q", "-m", `notes: daily ${date}`, "--", rel]); }
  catch (err) { console.error(`couldn't commit ${rel}: ${err.message}`); }
}

// On quit, commit anything still waiting so a note never sits uncommitted.
export function flushCommits() {
  for (const date of [...timers.keys()]) { clearTimeout(timers.get(date)); commit(date); }
}
