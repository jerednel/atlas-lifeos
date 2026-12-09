// Notes in lifeos: daily notes (Daily/YYYY-MM-DD.md, the file Obsidian's Daily Notes plugin opens) and
// evergreen notes in Notes/ (any folders the user makes there). Only those two folders are reachable from here.
// Saves land on disk at once; a git commit follows once the note has been quiet for a few minutes,
// so typing doesn't make a commit per keystroke.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { LIFEOS, today } from "./paths.mjs";

export const DAILY = path.join(LIFEOS, "Daily");
export const NOTES = path.join(LIFEOS, "Notes");
const COMMIT_AFTER_MS = 3 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const timers = new Map(); // date -> pending commit timer

function fileFor(date) {
  if (!DATE.test(date)) throw Object.assign(new Error("bad date"), { status: 400 });
  return path.join(DAILY, `${date}.md`);
}

/**
 * Turns a note path from the browser (e.g. "Notes/Ideas/Pricing.md") into a safe absolute path.
 * Only .md files under Daily/ or Notes/ are allowed, with no "..", dot-files or odd characters.
 *
 * Args:
 *   rel: Path relative to lifeos.
 * Returns:
 *   The absolute file path.
 * Throws:
 *   Error (status 400) for anything outside those rules.
 */
function noteFile(rel) {
  const parts = String(rel || "").split("/");
  const ok = parts.length >= 2 && ["Daily", "Notes"].includes(parts[0]) && parts[parts.length - 1].endsWith(".md")
    && parts.every((p) => p && p !== ".." && !p.startsWith(".") && /^[^\\:*?"<>|\0]+$/.test(p));
  if (!ok) throw Object.assign(new Error("bad note path"), { status: 400 });
  const abs = path.join(LIFEOS, ...parts);
  if (parts[0] === "Daily" && (parts.length !== 2 || !DATE.test(parts[1].slice(0, 10)))) throw Object.assign(new Error("bad note path"), { status: 400 });
  return abs;
}

const mtimeOf = (file) => (fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0);

export function readNote(date = today()) { return { date, ...readPath(`Daily/${fileFor(date) && date}.md`) }; }

/**
 * Reads a note by path.
 *
 * Args:
 *   rel: Path relative to lifeos (Daily/... or Notes/...).
 * Returns:
 *   { path, exists, text, mtime }.
 */
export function readPath(rel) {
  const file = noteFile(rel);
  const exists = fs.existsSync(file);
  return { path: rel, exists, text: exists ? fs.readFileSync(file, "utf8") : "", mtime: mtimeOf(file) };
}

export function saveNote(date, text, baseMtime) { return savePath(`Daily/${fileFor(date) && date}.md`, text, baseMtime); }

/**
 * Saves a note by path. baseMtime is the version the editor started from; if the file changed underneath
 * (Obsidian, a job), refuse and hand back the current text instead of overwriting it.
 *
 * Args:
 *   rel: Path relative to lifeos.
 *   text: The new contents.
 *   baseMtime: The mtime the editor loaded.
 * Returns:
 *   { mtime } or { conflict: true, ...current note }.
 */
export function savePath(rel, text, baseMtime) {
  const file = noteFile(rel);
  const current = mtimeOf(file);
  if (current && baseMtime !== undefined && Math.abs(current - baseMtime) > 1) return { conflict: true, ...readPath(rel) };
  if (!text.trim() && !current) return { mtime: 0 }; // don't create empty notes
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  scheduleCommit(rel);
  return { mtime: mtimeOf(file) };
}

/**
 * Lists the tree for the sidebar: the daily notes (newest first) and everything under Notes/.
 *
 * Returns:
 *   { daily: [{ name, path }], notes: [node] } where a node is { name, path, type: "dir"|"file", children? }.
 */
export function noteTree() {
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return entries.filter((e) => !e.name.startsWith(".") && (e.isDirectory() || e.name.endsWith(".md")))
      .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
      .map((e) => e.isDirectory()
        ? { name: e.name, path: `${rel}/${e.name}`, type: "dir", children: walk(path.join(dir, e.name), `${rel}/${e.name}`) }
        : { name: e.name.replace(/\.md$/, ""), path: `${rel}/${e.name}`, type: "file" });
  };
  return { daily: listNotes().map((d) => ({ name: d, path: `Daily/${d}.md` })), notes: walk(NOTES, "Notes") };
}

/**
 * Cleans a user-typed file or folder name.
 *
 * Args:
 *   name: What they typed.
 * Returns:
 *   The trimmed name.
 * Throws:
 *   Error (status 400) if it is empty or has slashes or other path characters.
 */
function cleanName(name) {
  const n = String(name || "").trim().replace(/\.md$/i, "");
  if (!n || n.startsWith(".") || /[\\/:*?"<>|\0]/.test(n) || n.length > 100) throw Object.assign(new Error("use letters, numbers and spaces, no slashes"), { status: 400 });
  return n;
}

/**
 * Resolves a parent folder under Notes/ ("Notes" itself or "Notes/Sub/Folder").
 *
 * Args:
 *   dir: Folder path relative to lifeos.
 * Returns:
 *   Absolute path of an existing folder.
 */
function notesDir(dir) {
  const parts = String(dir || "Notes").split("/");
  if (parts[0] !== "Notes" || parts.some((p) => !p || p === ".." || p.startsWith("."))) throw Object.assign(new Error("new items go under Notes/"), { status: 400 });
  const abs = path.join(LIFEOS, ...parts);
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}

/**
 * Makes a folder under Notes/.
 *
 * Args:
 *   dir: Parent folder (relative to lifeos, under Notes).
 *   name: New folder name.
 * Returns:
 *   { path } of the new folder.
 */
export function makeFolder(dir, name) {
  const target = path.join(notesDir(dir), cleanName(name));
  if (fs.existsSync(target)) throw Object.assign(new Error("that folder already exists"), { status: 409 });
  fs.mkdirSync(target);
  return { path: path.relative(LIFEOS, target).split(path.sep).join("/") };
}

/**
 * Makes an evergreen note under Notes/ that starts with its title as a heading.
 *
 * Args:
 *   dir: Parent folder (relative to lifeos, under Notes).
 *   name: The note's title (also its file name).
 * Returns:
 *   { path } of the new note.
 */
export function makeNote(dir, name) {
  const title = cleanName(name);
  const file = path.join(notesDir(dir), `${title}.md`);
  if (fs.existsSync(file)) throw Object.assign(new Error("a note with that name already exists"), { status: 409 });
  fs.writeFileSync(file, `# ${title}\n\n`);
  const rel = path.relative(LIFEOS, file).split(path.sep).join("/");
  scheduleCommit(rel);
  return { path: rel };
}

export function listNotes() {
  try {
    return fs.readdirSync(DAILY).filter((f) => DATE.test(f.slice(0, 10)) && f.endsWith(".md"))
      .map((f) => f.slice(0, 10)).sort().reverse();
  } catch { return []; }
}

function scheduleCommit(rel) {
  clearTimeout(timers.get(rel));
  timers.set(rel, setTimeout(() => commit(rel), COMMIT_AFTER_MS));
}

// Commits only this note's path, so anything else staged in lifeos is left alone.
function commit(rel) {
  timers.delete(rel);
  try {
    execFileSync("git", ["-C", LIFEOS, "add", "--", rel]);
    execFileSync("git", ["-C", LIFEOS, "diff", "--cached", "--quiet", "--", rel]);
    return; // nothing changed since the last commit
  } catch { /* diff exits 1 when there are staged changes: commit them */ }
  const label = rel.startsWith("Daily/") ? `daily ${rel.slice(6, 16)}` : rel.replace(/\.md$/, "");
  try { execFileSync("git", ["-C", LIFEOS, "commit", "-q", "-m", `notes: ${label}`, "--", rel]); }
  catch (err) { console.error(`couldn't commit ${rel}: ${err.message}`); }
}

// On quit, commit anything still waiting so a note never sits uncommitted.
export function flushCommits() {
  for (const rel of [...timers.keys()]) { clearTimeout(timers.get(rel)); commit(rel); }
}
