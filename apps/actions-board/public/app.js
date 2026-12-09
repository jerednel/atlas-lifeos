// Atlas · Actions board. Vanilla JS: one state object, render functions, event delegation.
const LISTS = {
  inbox: { label: "Inbox", key: "i", c: "var(--inbox)", sub: "Captured and extracted. Clarify each one: is it actionable, and what's the next step?" },
  next: { label: "Next Actions", key: "n", c: "var(--next)", sub: "Concrete next steps you own." },
  waiting: { label: "Waiting For", key: "w", c: "var(--waiting)", sub: "Owed to you or delegated. Chase these in your weekly review." },
  review: { label: "In Review", short: "Review", key: "v", c: "var(--review)", sub: "Done on your side, waiting on review. Confirmed Jira links can move to In Review." },
  someday: { label: "Someday / Maybe", key: "s", c: "var(--someday)", sub: "Not now. Revisit in your weekly review." },
  reference: { label: "Reference", key: "r", c: "var(--reference)", sub: "Other people's actions from your meetings, kept for search." },
  done: { label: "Done", key: "x", c: "var(--done)", sub: "Finished. Nice work." },
};
const CONTEXTS = ["@computer", "@email", "@call", "@agenda", "@office", "@errands", "@home"];
const JIRA_TARGETS = { review: "In Review", done: "Done" }; // mirrors lib/store.mjs
const ORIGINS = { explicit: "Explicit", inferred: "Inferred", captured: "Captured" };

const state = {
  agents: {}, // action id -> { id, status } for tasks with an open agent session (from the console)
  store: { actions: [] },
  view: { kind: "list", key: "inbox" },
  origins: new Set(Object.keys(ORIGINS)),
  jiraOnly: false,
  q: "",
  sel: null,
  open: null,
  live: false,
  undo: null,
};

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hue = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
const initials = (n) => String(n).split(/[\s/]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
const byId = (id) => state.store.actions.find((a) => a.id === id);
const fmtDate = (d) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
const ago = (iso) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};
const today = () => new Date().toLocaleDateString("en-CA");
const wsShort = (ws) => (ws ? ws.split("/").pop() : "Unsorted");

// ---------- data ----------
async function load() {
  state.store = await (await fetch("/api/actions")).json();
  render();
}

async function patch(id, body, { toast: msg, undoable } = {}) {
  const before = { ...byId(id) };
  const res = await fetch(`/api/actions/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) return toast((await res.json()).error || "Save failed");
  const updated = await res.json();
  Object.assign(byId(id), updated);
  if (msg) toast(msg, undoable ? () => patch(id, { gtd: before.gtd }, { toast: "Undone" }) : null);
  render();
}

async function capture(title) {
  const res = await fetch("/api/actions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
  if (!res.ok) return toast((await res.json()).error);
  state.store.actions.unshift(await res.json());
  toast("Captured to Inbox");
  render();
}

async function move(id, gtd) {
  const a = byId(id);
  if (!a || a.gtd === gtd) return;
  const jira = await jiraChoice(a, gtd);
  if (jira === null) return; // cancelled in the dialog
  if (gtd === "waiting" && !a.waiting_on && !a.mine) a.waiting_on = a.owner;
  const card = document.querySelector(`.card[data-id="${id}"]`);
  const body = { gtd, ...jira, ...(gtd === "waiting" && a.waiting_on ? { waiting_on: a.waiting_on } : {}) };
  const msg = `Moved to ${LISTS[gtd].label}${jira.jira_approve ? ` · ${a.jira.key} queued for ${JIRA_TARGETS[gtd]}` : ""}`;
  const go = () => patch(id, body, { toast: msg, undoable: true });
  if (card && state.view.kind === "list") {
    if (gtd === "done") card.classList.add("is-done");
    setTimeout(() => card.classList.add("leaving"), gtd === "done" ? 180 : 0);
    setTimeout(go, gtd === "done" ? 420 : 200);
  } else go();
}

// ---------- selectors ----------
function matches(a) {
  if (!state.origins.has(a.origin)) return false;
  if (state.jiraOnly && !a.jira) return false;
  if (!state.q) return true;
  const hay = [a.title, a.owner, a.notes, a.workstream, a.waiting_on, a.source?.title, a.source?.quote, a.jira?.key, a.jira?.summary, a.source?.meeting_id && `meeting ${a.source.meeting_id}`].join(" ").toLowerCase();
  return state.q.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
}

function visible() {
  const { kind, key } = state.view;
  return state.store.actions.filter((a) => (kind === "list" ? a.gtd === key : (a.workstream || "Unsorted") === key && a.gtd !== "reference") && matches(a));
}

function groups(items) {
  const { kind, key } = state.view;
  const by = (fn, order) => {
    const m = new Map();
    for (const a of items) {
      const g = fn(a);
      m.has(g) || m.set(g, []);
      m.get(g).push(a);
    }
    const entries = [...m.entries()];
    return order ? entries.sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0])) : entries.sort((x, y) => x[0].localeCompare(y[0]));
  };
  if (kind === "project") return by((a) => LISTS[a.gtd].label, Object.values(LISTS).map((l) => l.label));
  if (key === "waiting") return by((a) => a.waiting_on || a.owner || "Someone");
  if (key === "next") return by((a) => a.context || wsShort(a.workstream));
  if (key === "done") return by((a) => recency(a.completed), RECENCY);
  if (key === "inbox") return by((a) => recency(a.source?.date || a.created), RECENCY);
  return by((a) => wsShort(a.workstream));
}
const RECENCY = ["Today", "Yesterday", "This week", "Last week", "Earlier"];
function recency(d) {
  if (!d) return "Earlier";
  const days = Math.floor((new Date(today()) - new Date(d.slice(0, 10))) / 864e5);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : days < 14 ? "Last week" : "Earlier";
}

// ---------- render ----------
// URL hash keeps the view bookmarkable: #next, #project=Work/Research, optionally &open=<id>
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const list = [...p.keys()].find((k) => LISTS[k]);
  if (p.get("project")) state.view = { kind: "project", key: p.get("project") };
  else if (list) state.view = { kind: "list", key: list };
  state.open = p.get("open") || null;
}
function writeHash() {
  const v = state.view.kind === "list" ? state.view.key : `project=${encodeURIComponent(state.view.key)}`;
  history.replaceState(null, "", `#${v}${state.open ? `&open=${state.open}` : ""}`);
}

function render() {
  writeHash();
  const accent = state.view.kind === "list" ? LISTS[state.view.key].c : `hsl(${hue(state.view.key)} 70% 65%)`;
  document.documentElement.style.setProperty("--accent", accent);
  renderNav();
  renderHeader();
  renderStats();
  renderList();
  if (state.open && !$("#detail").contains(document.activeElement)) renderDetail();
}

function renderNav() {
  const all = state.store.actions;
  const count = (k) => all.filter((a) => a.gtd === k).length;
  $("#nav-lists").innerHTML = Object.entries(LISTS)
    .map(([k, l], i) => {
      const n = count(k);
      const active = state.view.kind === "list" && state.view.key === k;
      return `<button class="nav-item ${active ? "active" : ""}" data-list="${k}" style="--c:${l.c}" title="${i + 1}">
        <span class="dot"></span><span class="label">${l.label}</span>
        <span class="count ${k === "inbox" && n ? "hot" : ""}">${k === "done" ? "" : n}</span></button>`;
    })
    .join("");

  const ws = new Map();
  for (const a of all) if (a.gtd !== "reference" && a.gtd !== "done") ws.set(a.workstream || "Unsorted", (ws.get(a.workstream || "Unsorted") || 0) + 1);
  $("#nav-projects").innerHTML =
    [...ws.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([w, n]) => {
        const active = state.view.kind === "project" && state.view.key === w;
        return `<button class="nav-item ${active ? "active" : ""}" data-project="${esc(w)}" style="--c:hsl(${hue(w)} 70% 65%)">
          <span class="ws-glyph"></span><span class="label">${esc(w)}</span><span class="count">${n}</span></button>`;
      })
      .join("") || `<div class="nav-item" style="cursor:default">No open projects</div>`;

  $("#filters").innerHTML =
    Object.entries(ORIGINS).map(([k, l]) => `<button class="chip ${state.origins.has(k) ? "on" : ""}" data-origin="${k}">${l}</button>`).join("") +
    `<button class="chip ${state.jiraOnly ? "on" : ""}" data-jira>Linked to Jira</button>`;

  const s = state.store;
  const lastJob = s.last_extract ? ago(s.last_extract) : "not run yet";
  $("#sync-status").innerHTML = `<span class="live ${state.live ? "" : "off"}">${state.live ? "Live" : "Reconnecting…"}</span>
    <span>Saved ${ago(s.updated)}</span><span>Extraction job: ${esc(lastJob)}</span>`;
}

function renderHeader() {
  const { kind, key } = state.view;
  $("#view-title").textContent = kind === "list" ? LISTS[key].label : key;
  $("#view-sub").textContent = kind === "list" ? LISTS[key].sub : "Everything open in this project, by list.";
  $("#process-btn").hidden = !(kind === "list" && key === "inbox" && visible().length);
  $("#tidy-btn").hidden = !(kind === "list" && key === "inbox" && state.store.actions.some((a) => a.gtd === "inbox" && ageDays(a) > 7));
}

function renderStats() {
  const a = state.store.actions;
  const open = a.filter((x) => x.mine && !["done", "reference"].includes(x.gtd));
  const linked = open.filter((x) => x.jira).length;
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const doneWeek = a.filter((x) => x.gtd === "done" && (x.completed || "") > weekAgo).length;
  const n = (k) => a.filter((x) => x.gtd === k).length;
  const max = Math.max(1, open.length);
  const stat = (num, label, c, pct) => `<div class="stat" style="--c:${c}"><div class="n">${num}</div><div class="k">${label}</div><div class="bar"><i style="width:${Math.min(100, pct)}%"></i></div></div>`;
  $("#stats").innerHTML =
    stat(n("inbox"), "to clarify", "var(--inbox)", (n("inbox") / max) * 100) +
    stat(n("next"), "next actions", "var(--next)", (n("next") / max) * 100) +
    stat(n("waiting"), "waiting for", "var(--waiting)", (n("waiting") / max) * 100) +
    stat(`${linked}<span style="color:var(--text-3);font-size:14px"> / ${open.length}</span>`, `linked to Jira · ${doneWeek} done this week`, "var(--jira-progress)", (linked / max) * 100);
}

const JIRA_ICON = `<svg class="jl" viewBox="0 0 16 16"><path fill="currentColor" d="M15.4 7.5 8.5.6 8 0 2.9 5.1.6 7.5a.7.7 0 0 0 0 .9l4.8 4.8L8 16l5.1-5.1.1-.1 2.2-2.3a.7.7 0 0 0 0-1ZM8 10.4 5.6 8 8 5.6 10.4 8 8 10.4Z"/></svg>`;
const LINK_ICON = `<svg viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M7 4.5l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L10.5 8M9 11.5l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L5.5 8"/></svg>`;

function jiraBadge(j) {
  if (!j) return "";
  const cat = j.missing ? "missing" : j.statusCategory || "new";
  if (j.missing) return `<a class="jira js-missing" href="${esc(j.url)}" target="_blank" rel="noopener" title="Not found in Jira on the last sync (deleted or moved?)">${JIRA_ICON}${esc(j.key)}<span class="st">not found</span></a>`;
  return `<a class="jira js-${esc(cat)} ${j.match === "suggested" ? "suggested" : ""}" href="${esc(j.url)}" target="_blank" rel="noopener" title="${esc(j.summary || "")}${j.match === "suggested" ? " (suggested match)" : ""}">${JIRA_ICON}${esc(j.key)}<span class="st">${esc(j.status || "")}</span></a>`;
}

function sourceLabel(s) {
  if (!s) return "";
  if (s.meeting_id) return `meeting ${s.meeting_id}`;
  if (s.type === "manual") return "captured";
  if (s.type === "fellow") return "Fellow";
  const parts = (s.file || s.type || "").replace(/\.md$/, "").split("/");
  // "Work/Research/MEMORY.md" reads better as "Research MEMORY"
  return parts.length > 1 && /^MEMORY|^\d{4}-\d{2}$/.test(parts.at(-1)) ? `${parts.at(-2) === "Meetings" ? parts.at(-3) : parts.at(-2)} ${parts.at(-1)}` : parts.at(-1);
}

function card(a) {
  const owner = a.mine ? "" : `<span><i class="avatar" style="--h:${hue(a.owner)}">${esc(initials(a.owner))}</i>${esc(a.owner)}</span>`;
  const conf = a.origin === "inferred" ? `<span class="conf" title="${esc(a.confidence)} confidence">${["low", "medium", "high"].map((c, i) => `<i class="${i <= ["low", "medium", "high"].indexOf(a.confidence) ? "on" : ""}"></i>`).join("")}</span>` : "";
  const overdue = a.due && a.due < today() && a.gtd !== "done";
  const quick = ["next", "waiting", "someday"].filter((k) => k !== a.gtd).map((k) => `<button class="qbtn" data-move="${k}" style="--c:${LISTS[k].c}" title="${LISTS[k].label} (${LISTS[k].key.toUpperCase()})">${LISTS[k].key.toUpperCase()}</button>`).join("");
  const sug = a.suggest
    ? `<div class="suggest"><span>Job suggests <b>${esc(LISTS[a.suggest.gtd]?.label)}</b>: ${esc(a.suggest.reason)}</span>
       <button class="btn sm" data-suggest="accept">Accept</button><button class="btn sm ghost" data-suggest="dismiss">Dismiss</button></div>`
    : "";
  return `<article class="card ${state.agents[a.id] ? "has-agent" : ""} ${a.origin === "inferred" ? "inferred" : ""} ${a.gtd === "done" ? "is-done" : ""} ${state.sel === a.id ? "sel" : ""}" data-id="${a.id}">
    <button class="check" data-done title="Done (X)"><svg viewBox="0 0 12 12"><path d="M2.5 6.3l2.3 2.3 4.7-5"/></svg></button>
    <div>
      <div class="title">${esc(a.title)}</div>
      <div class="meta">
        <span class="pill ${a.origin}">${ORIGINS[a.origin] || a.origin}${conf ? " " + conf : ""}</span>
        ${owner}
        ${a.waiting_on && a.gtd === "waiting" && a.waiting_on !== a.owner ? `<span>from ${esc(a.waiting_on)}</span>` : ""}
        ${a.workstream ? `<span class="ws" style="--c:hsl(${hue(a.workstream)} 70% 65%)">${esc(wsShort(a.workstream))}</span>` : ""}
        ${a.context ? `<span class="ctx">${esc(a.context)}</span>` : ""}
        <span class="src">${LINK_ICON}${esc(sourceLabel(a.source))}${a.source?.date ? ` · ${fmtDate(a.source.date)}` : ""}</span>
        ${jiraBadge(a.jira)}${syncPill(a)}
        ${a.due ? `<span class="due ${overdue ? "overdue" : ""}">Due ${fmtDate(a.due)}</span>` : ""}
      </div>
    </div>
    <div class="quick">${state.agents[a.id] ? `<button class="qbtn agent-open" data-agent title="An agent session is open for this task">OPEN AGENT</button>` : `<button class="qbtn" data-agent title="Send to a Claude agent (Atlas console)" style="--c:#8ab4ff">⟐</button>`}${quick}</div>
    ${sug}
  </article>`;
}

function renderList() {
  const items = visible();
  if (!items.find((a) => a.id === state.sel)) state.sel = items[0]?.id || null;
  if (!items.length) {
    const msg = {
      inbox: ["◎", "Inbox zero", "Everything is clarified. New actions land here after the nightly extraction."],
      next: ["→", "No next actions", "Process your Inbox to decide what's next."],
      waiting: ["⧗", "Not waiting on anyone", ""],
      review: ["◇", "Nothing in review", "Move finished work here (V). Confirmed Jira links can follow."],
    }[state.view.key] || ["·", state.q ? "No matches" : "Nothing here", ""];
    $("#list").innerHTML = `<div class="empty"><div class="glyph">${msg[0]}</div><h3>${msg[1]}</h3><div>${msg[2]}</div></div>`;
    return;
  }
  setTimeout(() => $("#list").classList.add("settled"), 400);
  $("#list").innerHTML = groups(items)
    .map(([g, list]) => `<div class="group"><div class="group-head"><h3>${esc(g)}</h3><span class="n">${list.length}</span><span class="rule"></span></div>${list.map(card).join("")}</div>`)
    .join("");
}

function obsidian(file) {
  return `obsidian://open?vault=lifeos&file=${encodeURIComponent(file.replace(/\.md$/, ""))}`;
}

function renderDetail() {
  const a = byId(state.open);
  const el = $("#detail");
  if (!a) return closeDetail();
  const s = a.source || {};
  const j = a.jira;
  el.innerHTML = `
    <div class="d-top"><span>${ORIGINS[a.origin]} action${a.origin === "inferred" ? ` · ${esc(a.confidence)} confidence` : ""}</span>
      <button class="btn icon sm" data-close title="Close (Esc)">✕</button></div>
    <textarea class="d-title" data-field="title" rows="1">${esc(a.title)}</textarea>
    <div class="seg">${Object.entries(LISTS).map(([k, l]) => `<button data-move="${k}" class="${a.gtd === k ? "on" : ""}" style="--c:${l.c}">${l.short || l.label.split(" ")[0]}</button>`).join("")}</div>
    <div class="fields">
      <label class="field"><span>Owner</span><input value="${esc(a.owner)}" disabled /></label>
      <label class="field"><span>Waiting on</span><input data-field="waiting_on" value="${esc(a.waiting_on || "")}" placeholder="Name" /></label>
      <label class="field"><span>Due</span><input type="date" data-field="due" value="${esc(a.due || "")}" /></label>
      <label class="field"><span>Context</span><select data-field="context"><option value="">None</option>${CONTEXTS.map((c) => `<option ${a.context === c ? "selected" : ""}>${c}</option>`).join("")}</select></label>
      <label class="field full"><span>Project</span><input data-field="workstream" value="${esc(a.workstream || "")}" placeholder="e.g. Work/Research" /></label>
      <label class="field full"><span>Notes</span><textarea data-field="notes" placeholder="Next step, links, context…">${esc(a.notes)}</textarea></label>
    </div>
    <div class="block"><h4>Source <span>${esc(s.type || "")}</span></h4>
      ${s.title ? `<div class="row"><span>From</span><span>${esc(s.title)}</span></div>` : ""}
      ${s.date ? `<div class="row"><span>Date</span><span>${fmtDate(s.date)}, ${s.date.slice(0, 4)}</span></div>` : ""}
      ${s.meeting_id ? `<div class="row"><span>Meeting id</span><span>${s.meeting_id}</span></div>` : ""}
      ${s.quote ? `<blockquote>${esc(s.quote)}</blockquote>` : ""}
      ${s.file ? `<div class="path">${esc(s.file)}</div>` : ""}
      <div class="links">
        <button class="btn sm" data-agent>${state.agents[a.id] ? "Open agent" : "Send to agent"}</button>
        ${s.file ? `<a class="btn sm" href="${obsidian(s.file)}">Open in Obsidian</a>` : ""}
        ${s.meeting_id ? `<a class="btn sm" href="screenpipe://meeting/${s.meeting_id}">Open in Screenpipe</a>` : ""}
      </div>
    </div>
    <div class="block"><h4>Jira <span>${j ? `synced ${ago(j.synced)}` : ""}</span></h4>
      ${
        j
          ? `<div class="row"><span>Ticket</span>${jiraBadge(j)}</div>
             ${j.summary ? `<div class="row"><span>Summary</span><span style="text-align:right">${esc(j.summary)}</span></div>` : ""}
             ${j.assignee ? `<div class="row"><span>Assignee</span><span>${esc(j.assignee)}</span></div>` : ""}
             <div class="row"><span>Match</span><span>${j.match === "suggested" ? `Suggested by the job <button class="btn sm" data-confirm-match>Confirm link</button>` : "Confirmed"}</span></div>
             ${syncRow(a)}`
          : `<div style="color:var(--text-3);font-size:13px">Not linked. The extraction job matches actions to Jira tickets each run.</div>`
      }
    </div>
    ${a.suggest ? `<div class="block"><h4>Suggestion</h4><div style="font-size:13px">Move to <b>${esc(LISTS[a.suggest.gtd]?.label)}</b>: ${esc(a.suggest.reason)}</div>${a.suggest.evidence ? `<div class="path" style="margin-top:6px">${esc(a.suggest.evidence)}</div>` : ""}
      <div class="links"><button class="btn sm" data-suggest="accept">Accept</button><button class="btn sm ghost" data-suggest="dismiss">Dismiss</button></div></div>` : ""}
    <div class="d-foot">${a.id} · created ${ago(a.created)} · updated ${ago(a.updated)}</div>`;
  el.classList.add("open");
  el.setAttribute("aria-hidden", "false");
}

function syncRow(a) {
  const s = a.jira_sync;
  if (!s) return "";
  const label = { pending: `Queued: move to ${esc(s.target)} on the next sweep <button class="btn sm ghost" data-cancel-sync>Cancel</button>`, applied: `Moved to ${esc(s.target)} ${ago(s.at)}`, failed: `Failed: ${esc(s.message || "unknown error")}`,
    changed: `Held: ${esc(s.message || "the ticket changed in Jira")} <button class="btn sm" data-reconfirm>Re-confirm</button>` }[s.status];
  return `<div class="row"><span>Sync</span><span class="sync-${s.status}" style="text-align:right">${label}</span></div>`;
}

function openDetail(id) {
  state.open = id;
  state.sel = id;
  writeHash();
  renderDetail();
  renderList();
}
function closeDetail() {
  state.open = null;
  writeHash();
  $("#detail").classList.remove("open");
  $("#detail").setAttribute("aria-hidden", "true");
}

// ---------- Jira sync confirmation ----------
// Moving a Jira-linked card to In Review or Done asks before queueing the ticket move.
// The sweep applies it; Done always goes through In Review first.
const jiraAt = (j, target) => (target === "Done" ? j.statusCategory === "done" : /in review/i.test(j.status || "") || j.statusCategory === "done");
const jiraPath = (j, target) => {
  const from = j.status || "Current status";
  return target === "Done" && !/in review/i.test(j.status || "") ? [from, "In Review", "Done"] : [from, target];
};

// Resolves to {} (just move), { jira_approve: true } (move and queue), or null (cancel).
function jiraChoice(a, gtd) {
  const target = JIRA_TARGETS[gtd];
  if (!target || !a.jira || jiraAt(a.jira, target)) return Promise.resolve({});
  if (a.jira.match !== "confirmed") {
    toast(`${a.jira.key} is only a suggested match, so Jira won't change. Confirm the link in details first.`);
    return Promise.resolve({});
  }
  const el = $("#confirm");
  const path = jiraPath(a.jira, target);
  el.innerHTML = `<div class="modal confirm">
    <div class="step"><span>Update Jira too?</span><span>applied on the next sweep</span></div>
    <div class="ptitle">${esc(a.title)}</div>
    <div class="block">
      <div class="row"><span>Ticket</span>${jiraBadge(a.jira)}</div>
      ${a.jira.summary ? `<div class="row"><span>Summary</span><span style="text-align:right">${esc(a.jira.summary)}</span></div>` : ""}
      ${a.jira.assignee ? `<div class="row"><span>Assignee</span><span>${esc(a.jira.assignee)}</span></div>` : ""}
      <div class="path-steps">${path.map((p, i) => `<span class="${i === 0 ? "from" : ""}">${esc(p)}</span>`).join("<i>→</i>")}</div>
    </div>
    <p class="fine">Status as of the last sync (${ago(a.jira.synced)}). Move the card back before the sweep to cancel.</p>
    <div class="confirm-actions">
      <button class="btn ghost" data-jc="cancel">Cancel <kbd>Esc</kbd></button>
      <button class="btn" data-jc="move">Just move the card <kbd>M</kbd></button>
      <button class="btn primary" data-jc="sync">Move and update ${esc(a.jira.key)} <kbd>↵</kbd></button>
    </div>
  </div>`;
  el.hidden = false;
  return new Promise((resolve) => {
    jiraChoice.resolve = (choice) => {
      el.hidden = true;
      jiraChoice.resolve = null;
      resolve(choice === "sync" ? { jira_approve: true } : choice === "move" ? {} : null);
    };
  });
}
$("#confirm").addEventListener("click", (e) => {
  const b = e.target.closest("[data-jc]");
  if (b) jiraChoice.resolve?.(b.dataset.jc);
  else if (e.target.id === "confirm") jiraChoice.resolve?.("cancel");
});

function syncPill(a) {
  const s = a.jira_sync;
  if (!s || s.status === "applied") return "";
  if (s.status === "pending") return `<span class="sync pending" title="Approved ${esc(ago(s.approved))}; applied on the next sweep">⟳ Jira → ${esc(s.target)}</span>`;
  if (s.status === "changed") return `<span class="sync failed" title="${esc(s.message || "")}">Changed in Jira · re-confirm</span>`;
  return `<span class="sync failed" title="${esc(s.message || "")}">Jira update failed</span>`;
}

// ---------- tidy: bulk-move old inbox items ----------
const ageDays = (a) => Math.floor((Date.now() - new Date(a.source?.date || a.created)) / 864e5);
function tidy(days = 21) {
  const old = state.store.actions.filter((a) => a.gtd === "inbox" && ageDays(a) > days);
  const el = $("#confirm");
  el.innerHTML = `<div class="modal confirm">
    <div class="step"><span>Tidy the inbox</span><span>${state.store.actions.filter((a) => a.gtd === "inbox").length} in Inbox</span></div>
    <div class="ptitle">Move <b style="color:var(--someday)">${old.length}</b> inbox items older than
      <select data-tidy-days>${[7, 14, 21, 30, 45].map((d) => `<option ${d === days ? "selected" : ""}>${d}</option>`).join("")}</select> days to Someday?</div>
    <p class="fine">Nothing is deleted. Someday keeps them searchable, and you can undo right after.</p>
    <div class="tidy-preview">${old.slice(0, 6).map((a) => `<div>${esc(a.title)} <span>${fmtDate(a.source?.date)}</span></div>`).join("")}${old.length > 6 ? `<div class="more">and ${old.length - 6} more</div>` : ""}</div>
    <div class="confirm-actions">
      <button class="btn ghost" data-tidy="cancel">Cancel <kbd>Esc</kbd></button>
      <button class="btn primary" data-tidy="go" ${old.length ? "" : "disabled"}>Move ${old.length} to Someday</button>
    </div></div>`;
  el.hidden = false;
  tidy.ids = old.map((a) => a.id);
}
async function bulkMove(ids, gtd) {
  const res = await fetch("/api/actions/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, gtd }) });
  if (!res.ok) return toast((await res.json()).error || "Move failed");
  await load();
  return (await res.json()).moved;
}
$("#confirm").addEventListener("change", (e) => e.target.matches("[data-tidy-days]") && tidy(Number(e.target.value)));
$("#confirm").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tidy]");
  if (!b) return;
  $("#confirm").hidden = true;
  if (b.dataset.tidy !== "go") return;
  const ids = tidy.ids;
  const n = await bulkMove(ids, "someday");
  toast(`Moved ${n} to Someday`, () => bulkMove(ids, "inbox").then(() => toast("Undone")));
});

// ---------- process inbox (GTD clarify) ----------
const proc = { queue: [], i: 0, waiting: false };
function startProcess() {
  proc.queue = visible().filter((a) => a.gtd === "inbox").map((a) => a.id);
  proc.i = 0;
  proc.waiting = false;
  $("#process").hidden = false;
  renderProcess();
}
function renderProcess() {
  const el = $("#process");
  const a = byId(proc.queue[proc.i]);
  if (!a) {
    el.innerHTML = `<div class="modal process"><div class="celebrate"><div class="glyph">◎</div><h2>Inbox processed</h2><p style="color:var(--text-3)">${proc.queue.length} clarified. Press Esc to close.</p></div></div>`;
    return;
  }
  const pct = (proc.i / proc.queue.length) * 100;
  const choice = (k, label, hint, key) => `<button class="choice" data-pmove="${k}" style="--c:${LISTS[k].c}"><b>${label}<kbd>${key}</kbd></b><small>${hint}</small></button>`;
  el.innerHTML = `<div class="modal process">
    <div class="progress"><i style="width:${pct}%"></i></div>
    <div class="step"><span>Clarify ${proc.i + 1} of ${proc.queue.length}</span><span>${esc(sourceLabel(a.source))}${a.source?.date ? " · " + fmtDate(a.source.date) : ""}</span></div>
    <div class="ptitle">${esc(a.title)}</div>
    <div class="meta"><span class="pill ${a.origin}">${ORIGINS[a.origin]}</span>${a.mine ? "" : `<span>Owner: ${esc(a.owner)}</span>`}${jiraBadge(a.jira)}</div>
    ${a.source?.quote ? `<div class="block" style="margin-top:14px"><blockquote style="margin:0">${esc(a.source.quote)}</blockquote></div>` : ""}
    <div class="q">Is it actionable? What happens next?</div>
    <div class="choices">
      ${choice("next", "Next action", "I'll do it soon", "N")}
      ${choice("waiting", "Waiting for", "Someone else owes this", "W")}
      ${choice("done", "Done", "Already done, or under 2 minutes", "X")}
      ${choice("someday", "Someday / Maybe", "Not now", "S")}
      ${choice("reference", "Not mine", "Keep for reference", "R")}
      <button class="choice" data-pskip style="--c:var(--text-2)"><b>Skip<kbd>→</kbd></b><small>Decide later</small></button>
    </div>
    ${proc.waiting ? `<form class="waitfor" data-waitfor><input name="who" placeholder="Waiting on whom?" value="${esc(a.waiting_on || (a.mine ? "" : a.owner))}" autofocus /><button class="btn primary">Save</button></form>` : ""}
  </div>`;
  if (proc.waiting) $("[data-waitfor] input", el).focus();
}
async function processChoose(gtd, who) {
  const id = proc.queue[proc.i];
  if (gtd === "waiting" && who === undefined) {
    proc.waiting = true;
    return renderProcess();
  }
  const jira = await jiraChoice(byId(id), gtd);
  if (jira === null) return;
  await patch(id, { gtd, ...jira, ...(gtd === "waiting" ? { waiting_on: who || null } : {}) });
  proc.i++;
  proc.waiting = false;
  renderProcess();
}

// ---------- toast ----------
let toastTimer;
function toast(msg, undo) {
  const el = $("#toast");
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button>Undo</button>` : ""}`;
  state.undo = undo;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
}
$("#toast").addEventListener("click", (e) => {
  if (e.target.tagName === "BUTTON" && state.undo) {
    state.undo();
    state.undo = null;
  }
});

// ---------- send to agent ----------
const CONSOLE = "http://127.0.0.1:4748";
/**
 * Sends a card to a new (or its existing) Claude agent through the Atlas console, which must be running.
 * When the board is embedded in the console's BOARD tab, also asks the console to show the AGENTS tab.
 *
 * Args:
 *   id: The action id.
 */
async function sendToAgent(id) {
  const open = (agentId) => window.parent !== window && window.parent.postMessage({ atlas: "open-agent", id: agentId }, "*");
  if (state.agents[id]) { // already has a session: go to it
    if (window.parent === window) toast("Open the Atlas app's AGENTS tab; that task's agent is listed there.");
    return open(state.agents[id].id);
  }
  try {
    const r = await fetch(`${CONSOLE}/api/today/agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    state.agents[id] = { id: j.id, status: j.status };
    toast("Sent to an agent. Open the AGENTS tab to follow it.");
    open(j.id);
    render();
  } catch (e) {
    toast(`Couldn't reach the Atlas console (${e.message}). Is the app open?`);
  }
}

/** Learns which tasks have an open agent session, so their cards can say so. Quiet if the console is closed. */
async function loadAgents() {
  try {
    const { byAction } = await (await fetch(`${CONSOLE}/api/today/agents`)).json();
    if (JSON.stringify(byAction) !== JSON.stringify(state.agents)) { state.agents = byAction; render(); }
  } catch { /* console not running: leave the marks as they were */ }
}
setInterval(loadAgents, 8000);
loadAgents();

// ---------- events ----------
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-list],[data-project],[data-origin],[data-jira],[data-done],[data-move],[data-confirm-match],[data-cancel-sync],[data-reconfirm],[data-suggest],[data-agent],[data-close],[data-pmove],[data-pskip],.card");
  if (!t || e.target.closest("a")) return;
  const cardId = t.closest(".card")?.dataset.id;
  const ctxId = cardId || (t.closest("#detail") && state.open);

  if (t.dataset.list) {
    state.view = { kind: "list", key: t.dataset.list };
    closeDetail();
  } else if (t.dataset.project) {
    state.view = { kind: "project", key: t.dataset.project };
    closeDetail();
  } else if (t.dataset.origin) {
    const s = state.origins;
    s.has(t.dataset.origin) ? s.delete(t.dataset.origin) : s.add(t.dataset.origin);
  } else if ("jira" in t.dataset) state.jiraOnly = !state.jiraOnly;
  else if ("done" in t.dataset) return move(cardId, byId(cardId).gtd === "done" ? "next" : "done");
  else if (t.dataset.move) return move(ctxId, t.dataset.move);
  else if ("agent" in t.dataset) return sendToAgent(ctxId);
  else if (t.dataset.suggest) return patch(ctxId, { suggest: t.dataset.suggest }, { toast: t.dataset.suggest === "accept" ? "Suggestion accepted" : "Dismissed" });
  else if ("close" in t.dataset) return closeDetail();
  else if ("confirmMatch" in t.dataset) return patch(state.open, { confirm_match: true }, { toast: "Jira link confirmed" });
  else if ("reconfirm" in t.dataset) {
    const a = byId(state.open);
    return jiraChoice(a, a.gtd).then((c) => c?.jira_approve && patch(a.id, { gtd: a.gtd, jira_approve: true }, { toast: `${a.jira.key} queued again` }));
  } else if ("cancelSync" in t.dataset) return patch(state.open, { jira_approve: false }, { toast: "Queued Jira update cancelled" });
  else if (t.dataset.pmove) return processChoose(t.dataset.pmove);
  else if ("pskip" in t.dataset) {
    proc.i++;
    return renderProcess();
  } else if (cardId) return openDetail(cardId);
  render();
});

$("#detail").addEventListener("change", (e) => {
  const f = e.target.dataset.field;
  if (f) patch(state.open, { [f]: e.target.value.trim?.() ?? e.target.value });
});
$("#detail").addEventListener("keydown", (e) => {
  if (e.target.dataset.field === "title" && e.key === "Enter") {
    e.preventDefault();
    e.target.blur();
  }
});

$("#process").addEventListener("submit", (e) => {
  e.preventDefault();
  processChoose("waiting", new FormData(e.target).get("who").trim());
});
$("#process").addEventListener("click", (e) => e.target.id === "process" && ($("#process").hidden = true));
$("#help").addEventListener("click", () => ($("#help").hidden = true));
$("#help-btn").addEventListener("click", () => ($("#help").hidden = false));
$("#process-btn").addEventListener("click", startProcess);
$("#tidy-btn").addEventListener("click", () => tidy());

$("#capture").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#capture-input");
  if (input.value.trim()) capture(input.value.trim());
  input.value = "";
});
$("#search").addEventListener("input", (e) => {
  state.q = e.target.value.trim();
  renderList();
  renderHeader();
});

document.addEventListener("keydown", (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (!$("#confirm").hidden) {
    const choice = { Escape: "cancel", Enter: "sync", m: "move" }[e.key];
    if (!jiraChoice.resolve) return e.key === "Escape" && ($("#confirm").hidden = true);
    if (choice) e.preventDefault(), jiraChoice.resolve(choice);
    return;
  }
  if (e.key === "Escape") {
    if (!$("#process").hidden) return ($("#process").hidden = true), render();
    if (!$("#help").hidden) return ($("#help").hidden = true);
    if (typing) return document.activeElement.blur();
    return closeDetail();
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

  if (!$("#process").hidden) {
    const map = { n: "next", w: "waiting", x: "done", s: "someday", r: "reference" };
    if (map[e.key]) return e.preventDefault(), processChoose(map[e.key]);
    if (e.key === "ArrowRight") return proc.i++, renderProcess();
    return;
  }

  const ids = [...document.querySelectorAll(".card")].map((c) => c.dataset.id);
  const i = ids.indexOf(state.sel);
  const moves = { x: "done", n: "next", w: "waiting", v: "review", s: "someday", r: "reference", i: "inbox" };
  if (e.key === "j" || e.key === "ArrowDown") state.sel = ids[Math.min(ids.length - 1, i + 1)];
  else if (e.key === "k" || e.key === "ArrowUp") state.sel = ids[Math.max(0, i - 1)];
  else if (e.key === "Enter" && state.sel) return openDetail(state.sel);
  else if (moves[e.key] && state.sel) return move(state.sel, moves[e.key]);
  else if (e.key === "/") return e.preventDefault(), $("#search").focus();
  else if (e.key === "c") return e.preventDefault(), $("#capture-input").focus();
  else if (e.key === "p" && visible().some((a) => a.gtd === "inbox")) return startProcess();
  else if (e.key === "?") return ($("#help").hidden = false);
  else if (/^[1-7]$/.test(e.key)) {
    state.view = { kind: "list", key: Object.keys(LISTS)[e.key - 1] };
    closeDetail();
    return render();
  } else return;
  e.preventDefault();
  renderList();
  document.querySelector(".card.sel")?.scrollIntoView({ block: "nearest" });
  if (state.open && state.sel) openDetail(state.sel);
});

// Live updates: the server pings when actions.json changes (the job ran, or another tab saved).
function connect() {
  const es = new EventSource("/api/events");
  es.onopen = () => ((state.live = true), renderNav());
  es.addEventListener("changed", () => load());
  es.onerror = () => ((state.live = false), renderNav());
}

readHash();
load().then(connect);
setInterval(renderNav, 60_000); // keep "x ago" labels fresh
