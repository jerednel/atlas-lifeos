// The TODAY panel beside the daily note: what's on today, live, with no model calls.
// Meetings come from Screenpipe's calendar and the heartbeat's briefs; actions come from the board
// (Actions/actions.json), and triage writes go through the board's own locked store.
// After 6 PM it becomes a shutdown view: done today, what slipped, and tomorrow's top 3.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { LIFEOS, STATE, BRIEFS, today, readJson, writeJson } from "./paths.mjs";
import { read as readStore, update as updateStore, applyUserPatch } from "../../actions-board/lib/store.mjs";
import { comingUp } from "./memory.mjs";
import { agentForAction, createContextAgent } from "./agents.mjs";

const run = promisify(execFile);
const STORE = path.join(LIFEOS, "Actions/actions.json");
const SNOOZE_FILE = path.join(STATE, "today-snooze.json"); // { date: [ids] } hidden until tomorrow
const PLAN_FILE = path.join(STATE, "today-plan.json");     // { date: [ids] } that day's top 3
const SHUTDOWN_HOUR = 18;
const OPEN = ["inbox", "next", "review"];
// Something the user said they'd do for someone. The board has no "promise" field, so read the quote.
const PROMISE = /\b(I'?ll|I will|I can|let me|I'?m going to|will (send|share|get|follow|check)|by (mon|tue|wed|thu|fri|eod|end of|tomorrow))/i;

function dayOffset(n) { const d = new Date(); d.setDate(d.getDate() + n); return today(d); }

/* ---------------- Calendar (Screenpipe, cached) ---------------- */

let calendar = { at: 0, events: [], error: null };
async function calendarEvents() {
  if (Date.now() - calendar.at < 5 * 60000) return calendar;
  try {
    // Token from the bundled Screenpipe CLI at call time, never stored (per AGENTS.md).
    const cliDir = path.join(os.homedir(), ".screenpipe/cli");
    const version = JSON.parse(fs.readFileSync(path.join(cliDir, "receipt.json"), "utf8")).version;
    const { stdout } = await run(path.join(cliDir, version, "screenpipe"), ["auth", "token"], { timeout: 5000 });
    const res = await fetch("http://localhost:3030/connections/google-calendar/events?hours_back=12&hours_ahead=168", {
      headers: { authorization: `Bearer ${stdout.trim()}` }, signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Screenpipe calendar ${res.status}`);
    calendar = { at: Date.now(), events: await res.json(), error: null };
  } catch (err) {
    calendar = { at: Date.now() - 4 * 60000, events: calendar.events, error: err.message }; // retry in a minute
  }
  return calendar;
}

function briefsFor(date) {
  try {
    return fs.readdirSync(BRIEFS).filter((f) => f.startsWith(date) && f.endsWith(".md")).map((f) => {
      const m = f.match(/^\d{4}-\d\d-\d\d (\d\d)(\d\d) (.*)\.md$/);
      return m && { time: `${m[1]}:${m[2]}`, title: m[3], brief: fs.readFileSync(path.join(BRIEFS, f), "utf8").trim() };
    }).filter(Boolean);
  } catch { return []; }
}

const hhmm = (iso) => new Date(iso).toTimeString().slice(0, 5);

async function meetings(date) {
  const cal = await calendarEvents();
  const now = Date.now();
  const todays = cal.events
    .filter((e) => today(new Date(e.start)) === date)
    .map((e) => ({ time: e.isAllDay ? "all day" : hhmm(e.start), title: e.title, source: "calendar", past: !e.isAllDay && Date.parse(e.end) < now }));
  // A brief is the heartbeat's prep for a work meeting; attach it to a same-titled event or list it alone.
  for (const b of briefsFor(date)) {
    const match = todays.find((m) => m.title.toLowerCase().includes(b.title.toLowerCase().slice(0, 12)));
    if (match) match.brief = b.brief;
    else todays.push({ time: b.time, title: b.title, source: "brief", brief: b.brief, past: false });
  }
  const week = cal.events
    .filter((e) => { const d = today(new Date(e.start)); return d > date && d <= dayOffset(7); })
    .map((e) => ({ date: today(new Date(e.start)), time: e.isAllDay ? "" : hhmm(e.start), title: e.title }));
  return { list: todays.sort((a, b) => a.time.localeCompare(b.time)), week, error: cal.error };
}

/* ---------------- Actions ---------------- */

function slim(a, date) {
  return {
    id: a.id, title: a.title, due: a.due, gtd: a.gtd, workstream: a.workstream,
    waiting_on: a.waiting_on || (a.mine ? null : a.owner), quote: a.source?.quote || null,
    overdue: !!a.due && a.due < date && a.gtd !== "done", updated: a.updated,
    agent: agentForAction(a.id), // an agent already working on it (Send to agent)
  };
}

export async function todayView() {
  const date = today();
  const store = readStore(STORE);
  const snoozed = new Set(readJson(SNOOZE_FILE, {})[date] || []);
  const plans = readJson(PLAN_FILE, {});
  const byId = new Map(store.actions.map((a) => [a.id, a]));
  const mine = store.actions.filter((a) => a.mine && OPEN.includes(a.gtd) && !snoozed.has(a.id));
  const byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999");

  const shown = new Set();
  const take = (list) => list.map((a) => { shown.add(a.id); return slim(a, date); });
  const top3 = take((plans[date] || []).map((id) => byId.get(id)).filter((a) => a && OPEN.includes(a.gtd)));
  const promised = take(mine.filter((a) => !shown.has(a.id) && PROMISE.test(a.source?.quote || "")).sort(byDue).slice(0, 6));
  const due = take(mine.filter((a) => !shown.has(a.id) && a.due && a.due <= dayOffset(2)).sort(byDue));
  const next = take(mine.filter((a) => !shown.has(a.id) && a.gtd === "next").sort(byDue).slice(0, 5));
  const stale = Date.now() - 7 * 86400000;
  const waiting = store.actions.filter((a) => a.gtd === "waiting" && !snoozed.has(a.id));

  const hour = new Date().getHours();
  return {
    date,
    mode: hour >= SHUTDOWN_HOUR ? "shutdown" : "day",
    meetings: await meetings(date),
    top3, promised, due, next,
    inbox: mine.filter((a) => a.gtd === "inbox").length,
    waiting: {
      total: waiting.length,
      stale: waiting.filter((a) => Date.parse(a.updated || a.created || 0) < stale).slice(0, 5).map((a) => slim(a, date)),
    },
    life: comingUp().slice(0, 8),
    shutdown: {
      done: store.actions.filter((a) => a.completed && today(new Date(a.completed)) === date).map((a) => slim(a, date)),
      slipped: store.actions.filter((a) => a.mine && OPEN.includes(a.gtd) && a.due && a.due <= date).map((a) => slim(a, date)),
      tomorrow: plans[dayOffset(1)] || [],
    },
    snoozed: snoozed.size,
  };
}

/* ---------------- Send to agent ---------------- */

export function sendToAgent({ id, engine }) {
  const a = readStore(STORE).actions.find((x) => x.id === id);
  if (!a) throw Object.assign(new Error("no such action"), { status: 404 });
  return createContextAgent(a, engine);
}

/* ---------------- Triage ---------------- */

const LISTS = { done: "done", next: "next", waiting: "waiting", someday: "someday" };

export function triage({ id, op, waiting_on }) {
  const date = today();
  if (op === "snooze") { // hide from TODAY until tomorrow; the board itself is untouched
    const s = readJson(SNOOZE_FILE, {});
    writeJson(SNOOZE_FILE, { [date]: [...new Set([...(s[date] || []), id])] }); // only today's list survives
    return { ok: true };
  }
  if (!LISTS[op]) throw Object.assign(new Error(`unknown op: ${op}`), { status: 400 });
  return updateStore((store) => {
    const a = store.actions.find((x) => x.id === id);
    if (!a) throw Object.assign(new Error("no such action"), { status: 404 });
    applyUserPatch(a, { gtd: LISTS[op], ...(op === "waiting" && waiting_on ? { waiting_on } : {}) });
    return { ok: true, gtd: a.gtd };
  }, STORE);
}

// Saves tomorrow's top 3 and returns the shutdown block for the note. Plain bullets, never
// "- [ ]", so actions-extract doesn't read the board's own items back in as new actions.
export async function shutdown({ top3 = [] }) {
  const plans = readJson(PLAN_FILE, {});
  const keep = Object.fromEntries(Object.entries(plans).filter(([d]) => d >= dayOffset(-7)));
  writeJson(PLAN_FILE, { ...keep, [dayOffset(1)]: top3.slice(0, 3) });
  const v = await todayView();
  const byId = new Map(readStore(STORE).actions.map((a) => [a.id, a]));
  const line = (a) => `- ${a.title} (${a.id})`;
  const parts = [`## Shutdown ${new Date().toTimeString().slice(0, 5)}`];
  parts.push("Done today:", ...(v.shutdown.done.length ? v.shutdown.done.map(line) : ["- nothing closed on the board"]));
  if (v.shutdown.slipped.length) parts.push("", "Slipped:", ...v.shutdown.slipped.map((a) => `${line(a)}, due ${a.due}`));
  const picks = top3.map((id) => byId.get(id)).filter(Boolean);
  if (picks.length) parts.push("", "Tomorrow's top 3:", ...picks.map((a, i) => `${i + 1}. ${a.title} (${a.id})`));
  return { ok: true, markdown: parts.join("\n") };
}
