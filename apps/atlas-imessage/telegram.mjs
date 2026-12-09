// Telegram transport for the bridge: polls the Bot API for the user's messages and sends replies.
// The bot token lives in ~/.local/state/lifeos/imessage/telegram.json (outside git, mode 600) along with
// the paired chat id. Only the paired chat is ever answered; everyone else is ignored.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FILE = path.join(process.env.IMESSAGE_STATE || path.join(os.homedir(), ".local/state/lifeos/imessage"), "telegram.json");

/**
 * Reads the Telegram config (token, paired chatId, one-time pairCode).
 *
 * Returns:
 *   The parsed config object.
 */
export function readConfig() { return JSON.parse(fs.readFileSync(FILE, "utf8")); }

/**
 * Saves the Telegram config back with owner-only permissions.
 *
 * Args:
 *   cfg: The config object to write.
 * Returns:
 *   Nothing.
 */
function writeConfig(cfg) { fs.writeFileSync(FILE, JSON.stringify(cfg), { mode: 0o600 }); }

/**
 * Calls one Bot API method.
 *
 * Args:
 *   method: The method name, e.g. "sendMessage".
 *   params: JSON body.
 * Returns:
 *   Promise of the API's `result`; throws on an API error (the message never includes the token).
 */
async function api(method, params = {}) {
  const { token } = readConfig();
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(20000),
  });
  const j = await res.json();
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description || res.status}`);
  return j.result;
}

/**
 * Sends plain text to the paired chat. Does nothing (returns false) if no chat is paired yet.
 *
 * Args:
 *   text: The message.
 * Returns:
 *   Promise of true if sent.
 */
export async function send(text) {
  const { chatId } = readConfig();
  if (!chatId) return false;
  await api("sendMessage", { chat_id: chatId, text: text.slice(0, 4096) });
  return true;
}

/**
 * Shows "typing…" in the chat (it lasts about five seconds).
 *
 * Returns:
 *   Promise that resolves quietly, also on failure.
 */
export async function typing() {
  const { chatId } = readConfig();
  if (chatId) await api("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
}

/**
 * Fetches new messages. Handles pairing (`/pair <code>`) and ignores unpaired chats itself.
 *
 * Args:
 *   offset: The next update id to read (null on first run).
 * Returns:
 *   Promise of { msgs: [{ text }] from the paired chat, next } where next is the offset to store once handled.
 */
export async function poll(offset) {
  const updates = await api("getUpdates", { offset: offset ?? undefined, timeout: 0, allowed_updates: ["message"] });
  const msgs = [];
  let next = offset ?? 0;
  for (const u of updates) {
    next = Math.max(next, u.update_id + 1);
    const m = u.message;
    if (!m?.text) continue;
    const cfg = readConfig();
    const reply = (t) => api("sendMessage", { chat_id: m.chat.id, text: t }).catch(() => {});
    if (!cfg.chatId) {
      const code = m.text.match(/^\/pair\s+(\d{6})\b/)?.[1];
      if (code && code === cfg.pairCode) {
        writeConfig({ ...cfg, chatId: m.chat.id, pairCode: null });
        await reply("Paired. This is Atlas. Talk to me here any time.");
      } else if (m.text.startsWith("/start")) await reply("Send /pair followed by the 6-digit code to connect.");
      continue;
    }
    if (m.chat.id !== cfg.chatId || m.chat.type !== "private") continue; // not them: ignore silently
    if (m.text.startsWith("/start")) { await reply("I'm here."); continue; }
    msgs.push({ text: m.text });
  }
  return { msgs, next };
}

/**
 * Posts a status message and returns its id so it can be edited, then deleted when the answer arrives.
 *
 * Args:
 *   text: The status text.
 * Returns:
 *   Promise of the message id, or null if nothing is paired or the send failed.
 */
export async function sendStatus(text) {
  const { chatId } = readConfig();
  if (!chatId) return null;
  try { return (await api("sendMessage", { chat_id: chatId, text, disable_notification: true })).message_id; } catch { return null; }
}

/**
 * Edits a status message in place (quietly ignores "not modified" and other failures).
 *
 * Args:
 *   id: The message id from sendStatus.
 *   text: The new text.
 * Returns:
 *   Promise that resolves either way.
 */
export async function editStatus(id, text) {
  const { chatId } = readConfig();
  await api("editMessageText", { chat_id: chatId, message_id: id, text }).catch(() => {});
}

/**
 * Deletes a message (the status line, once the answer is ready).
 *
 * Args:
 *   id: The message id.
 * Returns:
 *   Promise that resolves either way.
 */
export async function deleteMessage(id) {
  const { chatId } = readConfig();
  await api("deleteMessage", { chat_id: chatId, message_id: id }).catch(() => {});
}
