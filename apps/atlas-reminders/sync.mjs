// Two-way sync between the Actions board (the source of truth, Actions/actions.json) and Apple Reminders.
// One pass, no model: run by its own LaunchAgent every 5 minutes (service.sh), or by hand with --dry to
// print the plan without changing anything.
//
//   Phase 1, Reminders -> board: a check-off marks the action done; a rename or new due date is taken when
//     the board hasn't changed that field since the last sync; moving a reminder to Waiting/Inbox/a
//     workstream list moves the action; a reminder with no marker (typed on the phone) becomes a captured action.
//   Phase 2, board -> Reminders: all of the user's open items are created in the GTD list for their stage (Inbox, Next, Waiting), and titles, due dates, lists, notes and done
//     state follow the board. If both sides changed the same field, the board wins.
//
// Each synced reminder carries "[atlas:<action id>]" in its notes, so the link survives a lost state file.
// The board is only written through its own store module, like the console's TODAY panel does.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { read as readBoard, update as updateBoard, applyUserPatch, makeAction } from "../actions-board/lib/store.mjs";
import { readReminders, applyOps } from "./reminders.mjs";
import { GTD_OF_LIST, listFor, isEligible, composeBody, patchFromList } from "./rules.mjs";

const DIR = process.env.REMINDERS_STATE || path.join(os.homedir(), ".local/state/lifeos/reminders-sync");
const STATE_FILE = path.join(DIR, "state.json");
const DRY = process.argv.includes("--dry");
const MAX_CREATES = Number(process.env.REMINDERS_MAX_CREATES || 40); // a flood guard; raise it for a deliberate bulk load
const MARK = /\[atlas:(act_\w+)\]/;

const log = (...a) => console.log(new Date().toISOString(), ...a); // ids and counts only
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 8);

/**
 * Loads the sync state: when syncing began, which action maps to which reminder (with the values as of
 * the last sync, to tell who changed what), and actions whose reminder was deleted on the phone.
 *
 * Returns:
 *   { inboxSince, map, gone }.
 */
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); }
  catch { return { inboxSince: new Date().toISOString(), map: {}, gone: {} }; }
}

/**
 * Phase 1: works out what the phone changed and writes it to the board.
 *
 * Args:
 *   state: The sync state (mapping entries for deleted reminders are retired here).
 *   rems: Every reminder, as read from Reminders.
 * Returns:
 *   { patches, captures } as applied (or only planned, in a dry run).
 */
function phaseOne(state, rems) {
  const board = new Map(readBoard().actions.map((a) => [a.id, a]));
  const byRid = new Map(rems.map((r) => [r.id, r]));
  const patches = [];
  for (const [id, m] of Object.entries(state.map)) {
    const a = board.get(id), r = byRid.get(m.rid);
    if (!a) continue;
    if (!r) { state.gone[id] = true; delete state.map[id]; log(`reminder deleted on phone, unlinked ${id}`); continue; }
    const s = m.snap || { title: r.name, due: r.due, list: r.list, completed: r.completed };
    const patch = {};
    if (r.completed && !s.completed && a.gtd !== "done") patch.gtd = "done";
    else if (!r.completed && s.completed && a.gtd === "done") patch.gtd = "inbox"; // reopened on the phone
    if (r.name !== s.title && a.title === s.title && r.name.trim()) patch.title = r.name;
    if (r.due !== s.due && (a.due || null) === s.due) patch.due = r.due || "";
    if (r.list !== s.list && listFor(a) === s.list && !("gtd" in patch)) Object.assign(patch, patchFromList(r.list));
    if (Object.keys(patch).length) patches.push({ id, patch });
  }
  const today = new Date().toISOString().slice(0, 10);
  const captures = rems
    .filter((r) => !r.completed && r.name.trim() && !MARK.test(r.body))
    .map((r) => ({
      rid: r.id, list: r.list,
      action: makeAction({
        id: `act_r${sha(r.id)}`, title: r.name, mine: true, origin: "captured", due: r.due || null, notes: r.body || "",
        gtd: GTD_OF_LIST[r.list] || "inbox", // typed into Next or Waiting counts as already decided
        source: { type: "manual", date: today },
      }),
    }));
  if (!DRY && (patches.length || captures.length)) {
    updateBoard((store) => {
      for (const { id, patch } of patches) {
        const a = store.actions.find((x) => x.id === id);
        if (a) applyUserPatch(a, patch);
      }
      for (const c of captures) if (!store.actions.some((x) => x.id === c.action.id)) store.actions.push(c.action);
    });
    for (const c of captures) state.map[c.action.id] = { rid: c.rid, list: c.list, snap: null };
  }
  return { patches, captures };
}

/**
 * Phase 2: works out what the board changed and queues the matching Reminders operations.
 *
 * Args:
 *   state: The sync state (new entries without a reminder are not added here; see main()).
 *   rems: Every reminder, as read from Reminders.
 * Returns:
 *   { ops, meta } where meta[i] says what to record in the state once ops[i] succeeds.
 */
function phaseTwo(state, rems) {
  const byRid = new Map(rems.map((r) => [r.id, r]));
  const ops = [], meta = [];
  let creates = 0;
  for (const a of readBoard().actions) {
    const m = state.map[a.id];
    if (!m) {
      if (state.gone[a.id] || !isEligible(a) || creates >= MAX_CREATES) continue;
      const list = listFor(a), body = composeBody(a);
      ops.push({ op: "create", key: a.id, list, name: a.title, body, due: a.due || null });
      meta.push({ kind: "create", id: a.id, snap: { title: a.title, due: a.due || null, list, completed: false, body } });
      creates++;
      continue;
    }
    const r = byRid.get(m.rid);
    if (!r) continue;
    if (["someday", "reference", "review"].includes(a.gtd)) {
      ops.push({ op: "delete", id: r.id, list: r.list });
      meta.push({ kind: "unlink", id: a.id });
      continue;
    }
    const s = m.snap || {};
    const done = a.gtd === "done", list = listFor(a), body = composeBody(a);
    const upd = { op: "update", id: r.id, list: r.list };
    if (r.name !== a.title) upd.name = a.title;
    if ((r.due || null) !== (a.due || null)) upd.due = a.due || null;
    if (!done && (body !== s.body || !MARK.test(r.body))) upd.body = body; // closed items keep their notes
    if (r.completed !== done) upd.completed = done;
    // After the one-time move into GTD lists, a reminder the user placed themselves stays put unless the board's stage changed.
    const move = !done && r.list !== list && (!state.migrated || list !== s.list);
    if (Object.keys(upd).length > 3) { ops.push(upd); meta.push({ kind: "touch", id: a.id }); }
    if (move) { ops.push({ op: "move", id: r.id, list: r.list, to: list }); meta.push({ kind: "touch", id: a.id }); }
    m.next = { title: a.title, due: a.due || null, list: move ? list : r.list, completed: done, body: done ? s.body : body };
  }
  return { ops, meta };
}

/**
 * Takes the single-run lock so two syncs never overlap (the LaunchAgent and a manual run, for example):
 * overlapping runs read the list while the other is changing it. A lock older than 15 minutes is a crashed run.
 *
 * Returns:
 *   True if this run holds the lock, false if another sync is running.
 */
function takeLock() {
  const lock = path.join(DIR, "lock");
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs < 15 * 60 * 1000) return false;
    fs.rmSync(lock);
  } catch { /* no lock */ }
  try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); return true; } catch { return false; }
}

/** One sync pass. */
async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  if (!DRY) {
    if (!takeLock()) return log("another sync is running, skipping");
    process.on("exit", () => fs.rmSync(path.join(DIR, "lock"), { force: true }));
  }
  const state = loadState();
  state.map ||= {}; state.gone ||= {};
  let rems = await readReminders();
  // Link by marker: adopts reminders missing from the state file (lost or reset state), and follows a
  // reminder whose id changed (Reminders gives a reminder a new id when it moves to another list).
  const live = new Set(rems.map((r) => r.id));
  for (const r of rems) {
    const id = r.body.match(MARK)?.[1];
    if (!id) continue;
    const m = state.map[id];
    if (!m) { if (!state.gone[id]) state.map[id] = { rid: r.id, list: r.list, snap: null }; }
    else if (!live.has(m.rid)) m.rid = r.id;
  }
  const one = phaseOne(state, rems);
  if (!DRY && (one.patches.length || one.captures.length)) rems = await readReminders();
  const { ops, meta } = phaseTwo(state, rems);
  log(`phase 1: ${one.patches.length} board change(s) from the phone, ${one.captures.length} new capture(s); phase 2: ${ops.length} reminder op(s)`);
  if (DRY) {
    for (const o of ops) console.log("  plan:", o.op, o.id || o.key, o.list || "", o.to ? `-> ${o.to}` : "");
    for (const { id, patch } of one.patches) console.log("  board:", id, JSON.stringify(patch));
    return;
  }
  const results = await applyOps(ops);
  results.forEach((res, i) => {
    const mt = meta[i];
    if (!res.ok) return log(`op failed for ${mt.id}: ${res.error}`);
    if (mt.kind === "create") state.map[mt.id] = { rid: res.id, list: mt.snap.list, snap: mt.snap };
    else if (mt.kind === "unlink") delete state.map[mt.id];
    else if (res.id && state.map[mt.id]) state.map[mt.id].rid = res.id; // recreated (a cleared due date)
  });
  const failed = new Set(results.flatMap((res, i) => (res.ok ? [] : [meta[i].id])));
  for (const [id, m] of Object.entries(state.map)) {
    if (m.next && !failed.has(id)) m.snap = m.next;
    delete m.next;
  }
  state.migrated = true;
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

main().catch((e) => { log("sync failed:", e.message); process.exit(1); });
