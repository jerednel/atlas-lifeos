// The feed: every job run (from ~/.local/state/lifeos/logs/<job>/<YYYY-MM-DD_HHMM>.md)
// and every heartbeat brief, newest first. A watcher calls onChange when anything new lands.
import fs from "node:fs";
import path from "node:path";
import { LOGS, BRIEFS } from "./paths.mjs";

const DAYS = 7;          // how far back the feed goes
const MAX = 300;         // cap on entries sent to the UI
const RUNNING_MIN = 45;  // an empty output younger than this is a run still in progress
// Jobs report their own failures in prose with exit 0, so scan the opening for trouble words.
const ALERT = /\b(fail(ed|ing|ure)?|denied|blocked|error|broken|stuck|can't|couldn't)\b/i;

function stampToDate(stamp) {
  const m = stamp.match(/^(\d{4})-(\d\d)-(\d\d)_(\d\d)(\d\d)/);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

function read(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

// One run: classify it as running, failed, alert, silent or ok.
function runEntry(job, file) {
  const stamp = path.basename(file, ".md");
  const at = stampToDate(stamp);
  if (!at) return null;
  const text = read(file).trim();
  const stderr = read(file.replace(/\.md$/, ".stderr.log")).trim();
  const exitRaw = read(file.replace(/\.md$/, ".exit")).trim(); // written by run-job.sh since the console
  const exit = exitRaw === "" ? null : Number(exitRaw);
  const ageMin = (Date.now() - fs.statSync(file).mtimeMs) / 60000;

  let status;
  if (exit !== null && exit !== 0) status = "failed";
  else if (!text && exit === null && ageMin < RUNNING_MIN) status = "running";
  else if (!text) status = stderr ? "failed" : "empty";
  else if (text === "[SILENT]") status = "silent";
  else if (ALERT.test(text.slice(0, 300))) status = "alert";
  else status = "ok";

  return {
    id: `${job}/${stamp}`, kind: "job", job, at: at.toISOString(), status,
    text: status === "failed" && !text ? stderr.slice(-2000) : text,
  };
}

function briefEntry(file) {
  const name = path.basename(file, ".md");
  const m = name.match(/^(\d{4}-\d\d-\d\d) (\d\d)(\d\d) (.*)$/);
  if (!m) return null;
  return {
    id: `brief/${name}`, kind: "brief", job: "brief",
    at: new Date(`${m[1]}T${m[2]}:${m[3]}:00`).toISOString(),
    status: "brief", title: m[4], text: read(file).trim(),
  };
}

function listMd(dir) {
  try { return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => path.join(dir, f)); }
  catch { return []; }
}

let cached = null;
// The most recent scan, without re-reading every log (the watcher keeps it fresh).
export const latestFeed = () => cached || scanFeed();

export function scanFeed() {
  const cutoff = Date.now() - DAYS * 86400000;
  const entries = [];
  for (const job of fs.existsSync(LOGS) ? fs.readdirSync(LOGS) : []) {
    const dir = path.join(LOGS, job);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of listMd(dir)) {
      const e = runEntry(job, file);
      if (e && Date.parse(e.at) >= cutoff) entries.push(e);
    }
  }
  for (const file of listMd(BRIEFS)) {
    const e = briefEntry(file);
    if (e && Date.parse(e.at) >= cutoff) entries.push(e);
  }
  cached = entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX);
  return cached;
}

// Latest run per job, for the SYS panel.
export function jobHealth(entries) {
  const latest = {};
  for (const e of entries) if (e.kind === "job" && !latest[e.job]) latest[e.job] = e;
  return Object.values(latest).sort((a, b) => a.job.localeCompare(b.job));
}

// Watch logs and briefs; debounce bursts (a run writes .md, .stderr.log and .exit together).
export function watchFeed(onChange) {
  let timer;
  const kick = () => { clearTimeout(timer); timer = setTimeout(onChange, 400); };
  for (const dir of [LOGS, BRIEFS]) {
    try { fs.watch(dir, { recursive: true }, kick); } catch { /* folder not there yet */ }
  }
  setInterval(onChange, 60000); // safety net: also flips "running" to done when nothing fires
}
