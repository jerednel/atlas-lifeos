// Processes the Reminders Inbox: moves each item to its suggested GTD list (Next, or Waiting if it waits on
// someone). Items that need a human call stay in Inbox. The next sync pass turns each move into the board's
// GTD stage. Area tags can't be set by a script, so they stay the user's to apply.
//   node process.mjs --plan    show what would move and what would stay (JSON)
//   node process.mjs --apply   move the confident ones, then sync
import { spawnSync } from "node:child_process";
import path from "node:path";
import { read as readBoard } from "../actions-board/lib/store.mjs";
import { readReminders, applyOps } from "./reminders.mjs";
import { suggestFor } from "./rules.mjs";

const MARK = /\[atlas:(act_\w+)\]/;

/** Runs one sync pass first, so reminders typed on the phone are on the board (and marked) before they're judged. */
const sync = () => spawnSync(process.execPath, [path.join(import.meta.dirname, "sync.mjs")], { stdio: "inherit" });

/**
 * Decides what to do with each Inbox reminder.
 *
 * Returns:
 *   Promise of [{ rid, title, area, target, hold }]: target is the suggested list, hold is a reason to leave
 *   it in Inbox (or null).
 */
async function plan() {
  const board = new Map(readBoard().actions.map((a) => [a.id, a]));
  const inbox = (await readReminders()).filter((r) => r.list === "Inbox" && !r.completed);
  return inbox.map((r) => {
    const a = board.get(r.body.match(MARK)?.[1]);
    const base = { rid: r.id, title: r.name, area: a?.workstream || null, target: a ? suggestFor(a) : null };
    if (!a) return { ...base, hold: "not on the board yet" };
    if (a.origin === "inferred" && a.confidence === "low") return { ...base, hold: "low-confidence, inferred from a conversation" };
    if (!a.workstream) return { ...base, hold: "no area, so nothing to base a suggestion on" };
    return { ...base, hold: null };
  });
}

sync();
const items = await plan();
if (process.argv.includes("--apply")) {
  const moving = items.filter((i) => !i.hold);
  const results = await applyOps(moving.map((i) => ({ op: "move", id: i.rid, list: "Inbox", to: i.target })));
  const moved = moving.filter((_, i) => results[i].ok);
  sync(); // the board learns the new stages
  console.log(JSON.stringify({
    moved: moved.length, byList: moved.reduce((n, i) => ({ ...n, [i.target]: (n[i.target] || 0) + 1 }), {}),
    failed: moving.length - moved.length, stayed: items.filter((i) => i.hold).map((i) => ({ title: i.title, why: i.hold })),
  }, null, 2));
} else {
  console.log(JSON.stringify(items.map(({ title, area, target, hold }) => ({ title, area, target, hold })), null, 2));
}
