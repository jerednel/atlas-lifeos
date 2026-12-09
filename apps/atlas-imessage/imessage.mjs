// Talks to the Messages app: reads new texts from chat.db (needs Full Disk Access for the node binary
// that runs this) and sends through AppleScript. No dependencies; the sqlite3 CLI does the reading.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

const DB = path.join(os.homedir(), "Library/Messages/chat.db");
const SAFE = /^[\w.+@-]+$/; // handles and logins go into SQL, so only plain characters are allowed

/**
 * Runs a command and collects its output.
 *
 * Args:
 *   cmd: The executable to run.
 *   args: Its arguments (passed without a shell, so quoting can't break anything).
 * Returns:
 *   Promise of { code, stdout, stderr }.
 */
function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * Runs a read-only query against chat.db.
 *
 * Args:
 *   sql: The SELECT statement.
 * Returns:
 *   Promise of the rows as an array of objects (empty when there are none).
 * Throws:
 *   Error with sqlite's message, e.g. "authorization denied" when Full Disk Access is missing.
 */
async function query(sql) {
  const { code, stdout, stderr } = await run("/usr/bin/sqlite3", ["-readonly", "-json", DB, sql]);
  if (code !== 0) throw new Error(stderr.trim() || `sqlite3 exited ${code}`);
  return stdout.trim() ? JSON.parse(stdout) : [];
}

/**
 * Pulls the message text out of Messages' attributedBody blob. Recent macOS leaves the `text` column
 * empty for many messages and stores the body here as a typed stream: "NSString", a few bytes, a "+"
 * marker, then a length (one byte, or 0x81 plus two bytes) and the UTF-8 text.
 *
 * Args:
 *   hex: The blob as a hex string (from sqlite's hex()).
 * Returns:
 *   The decoded text, or "" if the blob isn't in the expected shape.
 */
export function decodeBody(hex) {
  if (!hex) return "";
  const buf = Buffer.from(hex, "hex");
  const ns = buf.indexOf("NSString");
  if (ns < 0) return "";
  const plus = buf.indexOf(0x2b, ns + 8);
  if (plus < 0 || plus > ns + 24) return "";
  let len = buf[plus + 1], start = plus + 2;
  if (len === 0x81) { len = buf.readUInt16LE(plus + 2); start = plus + 4; }
  return buf.toString("utf8", start, start + len);
}

/**
 * Finds the newest message row, so a first run starts from "now" instead of replaying history.
 *
 * Returns:
 *   Promise of the highest message rowid (0 if the table is empty).
 */
export async function maxRowid() {
  const [row] = await query("select max(rowid) as id from message");
  return row?.id ?? 0;
}

/**
 * Reads texts that arrived after a given row, from the allowed handles, in threads on the Atlas account only.
 * Everything else in chat.db (family, friends, other accounts) is filtered out in the query itself.
 *
 * Args:
 *   afterRowid: Only rows with a higher rowid are returned.
 *   accountLogin: The Atlas account as Messages stores it, e.g. "E:<your-apple-id>".
 *   handles: Sender addresses or numbers that may instruct Atlas.
 * Returns:
 *   Promise of [{ id, text }] oldest first, skipping empty and attachment-only messages.
 */
export async function newMessages({ afterRowid, accountLogin, handles }) {
  for (const v of [accountLogin.replace(/^E:/, ""), ...handles]) {
    if (!SAFE.test(v)) throw new Error(`unsafe value in config: ${v}`);
  }
  const list = handles.map((h) => `'${h}'`).join(",");
  const rows = await query(
    `select m.rowid as id, m.text as text, hex(m.attributedBody) as body
     from message m
     join handle h on h.rowid = m.handle_id
     join chat_message_join j on j.message_id = m.rowid
     join chat c on c.rowid = j.chat_id
     where m.rowid > ${Number(afterRowid)} and m.is_from_me = 0
       and c.account_login = '${accountLogin}' and h.id in (${list})
     order by m.rowid`
  );
  return rows
    .map((r) => ({ id: r.id, text: (r.text || decodeBody(r.body)).replace(/\uFFFC/g, "").trim() }))
    .filter((r) => r.text);
}

/**
 * Sends an iMessage from the signed-in Atlas account.
 *
 * Args:
 *   to: Recipient address or number.
 *   text: Message body (passed as an AppleScript argument, so quotes and newlines are safe).
 * Returns:
 *   Promise that resolves when Messages accepted it.
 * Throws:
 *   Error with osascript's message if sending failed.
 */
export async function sendMessage(to, text) {
  const script = [
    "on run argv",
    'tell application "Messages"',
    "set s to first service whose service type = iMessage",
    "send (item 2 of argv) to buddy (item 1 of argv) of s",
    "end tell",
    "end run",
  ];
  const { code, stderr } = await run("/usr/bin/osascript", [...script.flatMap((l) => ["-e", l]), to, text]);
  if (code !== 0) throw new Error(stderr.trim() || `osascript exited ${code}`);
}
