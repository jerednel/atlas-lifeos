// Where the console reads and writes. LIFEOS defaults to ~/lifeos, like jobs/run-job.sh,
// so the console sees the live vault (Heartbeat/ and job logs only exist there).
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const HOME = os.homedir();
export const LIFEOS = process.env.LIFEOS || path.join(HOME, "lifeos");
export const LOGS = process.env.ATLAS_LOGS || path.join(HOME, ".local/state/lifeos/logs");
export const STATE = process.env.ATLAS_STATE || path.join(HOME, ".local/state/lifeos/atlas-console"); // overridable for testing
export const CHATS = path.join(LIFEOS, "Atlas/chats"); // daily chat summaries: durable, committed
export const BRIEFS = path.join(LIFEOS, "Heartbeat/briefs");

fs.mkdirSync(STATE, { recursive: true });

// Local calendar date (YYYY-MM-DD), so the daily thread rolls over at local midnight, not UTC.
export function today(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

export function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
