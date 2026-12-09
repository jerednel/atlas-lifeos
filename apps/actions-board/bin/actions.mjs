#!/usr/bin/env node
// CLI the actions-extract job uses to write Actions/actions.json, so the agent never hand-edits JSON.
//
//   actions.mjs list [--all]        compact listing for dedupe (default: hides done items older than 30 days)
//   actions.mjs add <file.json>     add new actions (array); skips ones that already exist
//   actions.mjs jira <file.json>    set Jira snapshots: [{ id, jira: {...} | null }]
//   actions.mjs suggest <file.json> suggest a list move: [{ id, gtd, reason, evidence }]
//   actions.mjs pending             Jira moves the user approved on the board (JSON), for the sweep to apply
//   actions.mjs jira-sync <file.json> record each move's result: [{ id, status: "applied" | "changed" | "failed", message, jira? }]
//   actions.mjs stamp               record that an extraction run finished (shown on the board)
//
// The job may only write extraction fields. The user's fields (list, notes, due...) belong to the board.
import fs from "node:fs";
import { read, update, makeAction, GTD_LISTS } from "../lib/store.mjs";

const [cmd, arg] = process.argv.slice(2);
const load = (file) => {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(data) ? data : [data];
};
// A refresh of the same ticket merges into the old snapshot, and never downgrades a link the user confirmed.
function mergeJira(old, jira, now) {
  const same = old?.key === jira.key;
  const merged = { ...(same ? old : {}), ...jira, synced: now };
  if (process.env.JIRA_SITE) merged.url ||= `https://${process.env.JIRA_SITE}/browse/${jira.key}`; // e.g. yourco.atlassian.net
  if (same && old.match === "confirmed") merged.match = "confirmed";
  if (!jira.missing) delete merged.missing;
  return merged;
}
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const STOP = new Set("a an the to of for and on in with from by is be will that this it at as or our his her their up out".split(" "));
const tokens = (s) => new Set(norm(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w)));

/**
 * Whether two actions look like the same commitment worded differently: same owner (or one owner is just the
 * other's first name) and titles that share most of their meaningful words. A safety net behind the job's own
 * reconcile step, so a re-worded copy of an action doesn't land on the board.
 *
 * Args:
 *   a: An action already on the board.
 *   b: A candidate action.
 * Returns:
 *   True if b looks like a duplicate of a.
 */
function similar(a, b) {
  const oa = norm(a.owner || ""), ob = norm(b.owner || "");
  const sameOwner = oa === ob || (!oa.includes(" ") && ob.split(" ")[0] === oa) || (!ob.includes(" ") && oa.split(" ")[0] === ob);
  if (!sameOwner) return false;
  const ta = tokens(a.title), tb = tokens(b.title);
  if (ta.size < 3 || tb.size < 3) return false; // too short to judge by words alone
  const shared = [...ta].filter((w) => tb.has(w)).length;
  return shared / (ta.size + tb.size - shared) >= 0.7;
}

const commands = {
  list() {
    const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
    for (const a of read().actions) {
      if (arg !== "--all" && a.gtd === "done" && (a.completed || "") < cutoff) continue;
      const src = a.source?.meeting_id ? `meeting ${a.source.meeting_id}` : a.source?.file || a.source?.type;
      console.log([a.id, a.gtd, a.owner, a.origin, a.source?.date, src, (a.jira?.key || "-") + (a.jira_sync?.status === "pending" ? ` (queued: ${a.jira_sync.target})` : ""), a.title].join(" | "));
    }
  },

  add() {
    const report = update((store) => {
      const out = { added: [], skipped: [] };
      for (const input of load(arg)) {
        const action = makeAction(input);
        const recent = new Date(Date.now() - 60 * 864e5).toISOString();
        const open = (a) => a.gtd !== "done" || (a.completed || "") >= recent; // done long ago may legitimately recur
        const exact = store.actions.find(
          (a) => a.id === action.id || (norm(a.title) === norm(action.title) && a.owner === action.owner),
        );
        const near = !exact && store.actions.find((a) => open(a) && similar(a, action));
        if (exact) out.skipped.push(`${action.title} (exists as ${exact.id})`);
        else if (near) out.skipped.push(`~ ${action.title} (similar to ${near.id}: ${near.title})`);
        else {
          store.actions.push(action);
          out.added.push(`${action.id} ${action.gtd} ${action.title}`);
        }
      }
      return out;
    });
    console.log(`added ${report.added.length}, skipped ${report.skipped.length}`);
    report.added.forEach((l) => console.log(`+ ${l}`));
    report.skipped.forEach((l) => console.log(l.startsWith("~") ? l : `= ${l}`));
  },

  jira() {
    const now = new Date().toISOString();
    update((store) => {
      for (const { id, jira } of load(arg)) {
        const a = store.actions.find((x) => x.id === id);
        if (!a) console.log(`! no action ${id}`);
        else {
          a.jira = jira ? mergeJira(a.jira, jira, now) : null;
          console.log(`${id} -> ${jira?.key || "unlinked"}`);
        }
      }
    });
  },

  suggest() {
    const now = new Date().toISOString();
    update((store) => {
      for (const { id, gtd, reason, evidence } of load(arg)) {
        const a = store.actions.find((x) => x.id === id);
        if (!a || !GTD_LISTS.includes(gtd) || a.gtd === gtd) console.log(`! skipped ${id}`);
        else {
          a.suggest = { gtd, reason, evidence: evidence || null, at: now };
          console.log(`${id} suggest ${gtd}`);
        }
      }
    });
  },

  pending() {
    const out = read().actions
      .filter((a) => a.jira_sync?.status === "pending")
      .map((a) => ({
        id: a.id, key: a.jira.key, target: a.jira_sync.target, approved: a.jira_sync.approved,
        seen_status: a.jira_sync.from, seen_assignee: a.jira_sync.from_assignee, title: a.title,
      }));
    console.log(JSON.stringify(out, null, 2));
  },

  "jira-sync"() {
    const now = new Date().toISOString();
    update((store) => {
      for (const { id, status, message, jira } of load(arg)) {
        const a = store.actions.find((x) => x.id === id);
        // Only touch approvals still pending: the user may have moved the card back since the sweep read them.
        if (!a || a.jira_sync?.status !== "pending" || !["applied", "changed", "failed"].includes(status)) {
          console.log(`! skipped ${id}`);
          continue;
        }
        a.jira_sync = { ...a.jira_sync, status, message: message || null, at: now };
        if (jira) a.jira = mergeJira(a.jira, { key: a.jira.key, ...jira }, now);
        console.log(`${id} ${a.jira?.key} ${status}`);
      }
    });
  },

  stamp() {
    update((store) => (store.last_extract = new Date().toISOString()));
    console.log("stamped");
  },
};

if (!commands[cmd] || (!["list", "stamp", "pending"].includes(cmd) && !arg)) {
  console.error("usage: actions.mjs list [--all] | pending | stamp | add|jira|suggest|jira-sync <file.json>");
  process.exit(2);
}
commands[cmd]();
