// Atlas console UI: tabs, live feed, chat with streaming replies and permission prompts.
const $ = (s) => document.querySelector(s);
const S = { feed: [], jobs: [], actions: {}, messages: [], seen: new Set(), busy: false, unread: 0, linked: false, thread: "" };

const TABS = ["comms", "focus", "board", "notes", "feed", "sys", "mem", "agents"]; // same order as the header buttons and the app menu (⌘1-8)
const GLYPH = { ok: "●", alert: "▲", failed: "✖", silent: "·", running: "◌", brief: "◆", empty: "○" };
const STATE_WORD = { ok: "NOMINAL", silent: "NOMINAL", alert: "ALERT", failed: "FAILURE", running: "RUNNING", empty: "NO OUTPUT" };
const SUGGESTIONS = ["What's on my plate today?", "Anything I promised someone this week?", "Why are the jobs failing?", "What's coming up at home?"];

const esc = (s = "") => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const api = (path, body) => fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}).then((r) => r.json());

function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
const stamp = (iso) => new Date(iso).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }).toUpperCase();
const firstLine = (e) => e.title || (e.text || "").split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "")).find((l) => l.trim()) || "(no output)";

/* ---------------- Boot ---------------- */
function boot(state) {
  const el = $("#boot");
  const lines = [
    "ATLAS OS · LIFEOS TERMINAL",
    "CHIEF OF STAFF MODULE",
    "",
    `> LINKING VAULT ${state.lifeos} ........ OK`,
    `> SCANNING JOB TELEMETRY ............. ${state.jobs.length} SUBSYSTEMS`,
    `> SIGNAL BUFFER ...................... ${state.feed.length} ENTRIES`,
    `> SHORT-TERM MEMORY .................. ${state.memory.length} BYTES`,
    `> OPEN ACTIONS ....................... ${state.actions.open} (${state.actions.overdue} OVERDUE)`,
    `> CONVERSATION THREAD ................ ${state.chat.date}`,
    "",
    "READY.",
  ];
  let i = 0, done = false;
  const finish = () => { if (done) return; done = true; el.classList.add("done"); setTimeout(() => el.remove(), 700); $("#input").focus(); };
  const tick = () => {
    if (done) return;
    if (i >= lines.length) return setTimeout(finish, 450);
    el.textContent += lines[i++] + "\n";
    setTimeout(tick, 70 + Math.random() * 90);
  };
  el.addEventListener("click", finish);
  addEventListener("keydown", finish, { once: true });
  tick();
}

/* ---------------- Tabs ---------------- */
function showTab(name) {
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === `tab-${name}`));
  if (name === "feed") { S.unread = 0; renderBadge(); }
  if (name === "mem") loadMemory();
  if (name === "board") { const f = $("#board-frame"); if (!f.src) f.src = "http://localhost:4747"; }
  if (name === "notes") { window.notes?.open(); window.today?.refresh(); }
  document.body.classList.toggle("wide", name === "notes" || name === "agents" || name === "focus" || name === "board"); // these get the globe's column
  window.agents?.show(name === "agents");
  if (name === "comms") { $("#input").focus(); window.worklog?.refresh(); }
  if (name === "focus") window.focusTab?.refresh();
}
window.addEventListener("message", (e) => { // the embedded board asks to show the AGENTS tab after a send
  if (e.origin !== "http://localhost:4747") return;
  if (e.data?.atlas === "show-tab" && e.data.tab === "agents") showTab("agents");
  if (e.data?.atlas === "open-agent" && e.data.id) { showTab("agents"); window.agents?.open(e.data.id); }
});
$("#tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) showTab(b.dataset.tab); });
const currentTab = () => document.querySelector("#tabs button.on").dataset.tab;

/* ---------------- Transcript ---------------- */
function msgNode(m) {
  const div = document.createElement("div");
  div.className = `msg ${m.role}`;
  div.dataset.id = m.id;
  const via = m.via ? ` <span class="via" title="Sent by ${esc(m.via)}">✆ ${esc(m.via.toUpperCase())}</span>` : "";
  if (m.role === "user") div.innerHTML = `<div class="who">YOU${via}</div><div class="body">${esc(m.text)}</div>`;
  else if (m.role === "atlas") div.innerHTML = `<div class="who">ATLAS${via}</div><div class="body md">${md(m.text)}</div>`;
  else if (m.role === "nudge" && m.agent) { // a coding agent finished or needs approval
    const when = new Date(m.ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toUpperCase();
    div.innerHTML = `<div class="who">◉ ATLAS · AGENT ${when}</div><div class="body md">${md(m.text)}</div>
      <div class="replies"><button data-open>OPEN</button><button data-r="" title="Dismiss">✓</button></div>`;
    div.querySelector(".replies").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      div.classList.add("handled");
      if (b.dataset.open !== undefined) { showTab("agents"); window.agents?.open(m.agent); }
    });
  }
  else if (m.role === "nudge") {
    const when = new Date(m.ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toUpperCase();
    const copilot = String(m.source || "").startsWith("copilot/");
    div.innerHTML = `<div class="who">◉ ATLAS · ${copilot ? "COPILOT" : "HEARTBEAT"} ${when}</div><div class="body md">${md(m.text)}</div>
      <div class="replies">${copilot ? "<button data-focus>FOCUS</button>" : ""}<button data-r="Do it.">DO IT</button><button data-r="Snooze that until tomorrow morning.">SNOOZE</button><button data-r="Tell me more about that.">MORE</button><button data-r="" title="Dismiss">✓</button></div>`;
    div.querySelector(".replies").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.focus !== undefined) return showTab("focus");
      div.classList.add("handled");
      if (b.dataset.r) sendText(b.dataset.r); // ✓ just dismisses, no model call
    });
  }
  else if (m.role === "tool") div.innerHTML = `<span class="glyph">⟐</span>${esc(m.tool)} · ${esc(m.text)}`;
  else div.textContent = m.text;
  return div;
}

function renderTranscript() {
  const t = $("#transcript");
  t.innerHTML = "";
  if (!S.messages.length) {
    t.innerHTML = `<div class="empty-state"><h2>STANDING BY</h2>
      <div>Ask about anything: work, home, trips, what the jobs found. I'll check short-term memory first and dig through lifeos when I need to.</div>
      <div class="suggest">${SUGGESTIONS.map((s) => `<button>${esc(s)}</button>`).join("")}</div></div>`;
    t.querySelectorAll(".suggest button").forEach((b) => b.addEventListener("click", () => sendText(b.textContent)));
    return;
  }
  S.messages.forEach((m, i) => {
    const node = msgNode(m);
    // a nudge the user has already answered (any later message of theirs) loses its reply buttons
    if (m.role === "nudge" && S.messages.slice(i + 1).some((x) => x.role === "user")) node.classList.add("handled");
    t.appendChild(node);
  });
  t.scrollTop = t.scrollHeight;
}

function appendMessage(m) {
  const t = $("#transcript");
  if (!S.messages.length) t.innerHTML = "";
  if (S.messages.some((x) => x.id === m.id)) return;
  S.messages.push(m);
  const near = t.scrollHeight - t.scrollTop - t.clientHeight < 120;
  const node = msgNode(m);
  if (m.role === "atlas" && !m.text) node.querySelector(".body").classList.add("cursor");
  if (m.role === "nudge") { native("nudge", "Atlas", firstLine({ text: m.text })); core.pulse(); }
  t.appendChild(node);
  if (near || m.role === "user") t.scrollTop = t.scrollHeight;
}

// Streamed text arrives in small chunks; re-render the Markdown once per frame.
let dirty = new Set(), frameQueued = false;
function appendDelta({ id, text }) {
  const m = S.messages.find((x) => x.id === id);
  if (!m) return;
  m.text += text;
  dirty.add(id);
  core.set("talking"); core.kick(0.12);
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(() => {
    frameQueued = false;
    const t = $("#transcript");
    const near = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
    dirty.forEach((d) => {
      const msg = S.messages.find((x) => x.id === d);
      const body = t.querySelector(`.msg[data-id="${d}"] .body`);
      if (body && msg) { body.innerHTML = md(msg.text); body.classList.add("cursor"); }
    });
    dirty.clear();
    if (near) t.scrollTop = t.scrollHeight;
  });
}

/* ---------------- Permissions ---------------- */
function renderPermission(p) {
  core.set("waiting"); setCoreState("AUTH REQUIRED", true);
  native("permission", "Atlas needs your approval", `${p.tool} · ${p.detail}`);
  const div = document.createElement("div");
  div.className = "perm";
  div.dataset.id = p.id;
  div.innerHTML = `<h3>▲ AUTHORIZATION REQUIRED</h3>
    <div>${esc(p.title)}</div>
    <code>${esc(p.tool)} · ${esc(p.detail)}</code>
    ${p.description ? `<div class="why">${esc(p.description)}</div><br>` : ""}
    <button data-a="allow">${p.defaultToNo ? "" : "[Y] "}ALLOW</button>
    ${p.canAlways ? `<button data-a="always">${p.defaultToNo ? "" : "[A] "}ALWAYS THIS SESSION</button>` : ""}
    <button data-a="deny">[N] DENY</button>`;
  div.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) answer(p.id, b.dataset.a); });
  $("#permissions").appendChild(div);
  showTab("comms");
  // Focus the prompt (on its safe choice) so Y/A/N work at once and a stray Enter denies.
  div.querySelector('[data-a="deny"]').focus();
  const t = $("#transcript");
  t.scrollTop = t.scrollHeight;
}
function answer(id, a) { api("/api/permission", { id, answer: a }); }
function removePermission(id) {
  document.querySelector(`.perm[data-id="${id}"]`)?.remove();
  if (!$("#permissions").children.length) {
    core.set(S.busy ? "thinking" : "idle"); setCoreState(S.busy ? "PROCESSING" : "IDLE");
    $("#input").focus();
  }
}

/* ---------------- Sending ---------------- */
async function sendText(text) {
  text = text.trim();
  if (!text) return;
  if (S.busy && text !== "/new") return flash("ATLAS IS STILL ANSWERING · ESC TO INTERRUPT");
  $("#input").value = ""; grow();
  await api("/api/chat", { text });
}
$("#composer").addEventListener("submit", (e) => { e.preventDefault(); sendText($("#input").value); });
const grow = () => { const i = $("#input"); i.style.height = "auto"; i.style.height = i.scrollHeight + "px"; };
let warmedAt = 0;
$("#input").addEventListener("input", () => {
  grow();
  if (Date.now() - warmedAt > 60000) { warmedAt = Date.now(); api("/api/warm", {}); } // start Atlas while you type
});
$("#input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendText(e.target.value); }
});

/* ---------------- Feed ---------------- */
function renderFeed(fresh = new Set()) {
  const showSilent = $("#show-silent").checked;
  const items = S.feed.filter((e) => showSilent || !["silent", "empty"].includes(e.status));
  $("#feed").innerHTML = items.map((e) => `
    <div class="sig ${fresh.has(e.id) ? "new" : ""}" data-id="${esc(e.id)}">
      <span class="st st-${e.status}" title="${e.status}">${GLYPH[e.status] || "?"}</span>
      <span class="src">${esc(e.job.toUpperCase())}</span>
      <span class="when">${ago(e.at)}</span>
      <span class="line">${esc(firstLine(e))}</span>
      <div class="detail"><div class="md"></div><div class="when">${stamp(e.at)}</div><button class="ask">ASK ATLAS ABOUT THIS</button></div>
    </div>`).join("") || `<div class="empty-state">NO SIGNALS</div>`;
}
$("#feed").addEventListener("click", (e) => {
  const sig = e.target.closest(".sig");
  if (!sig) return;
  const entry = S.feed.find((x) => x.id === sig.dataset.id);
  if (e.target.closest(".ask")) {
    showTab("comms");
    $("#input").value = `About the ${entry.job} report from ${stamp(entry.at)}: `;
    grow(); $("#input").focus();
    return;
  }
  if (e.target.closest(".detail")) return;
  const body = sig.querySelector(".detail .md");
  if (!body.innerHTML) body.innerHTML = md(entry.text || ""); // render a report only when it's opened
  sig.classList.toggle("open");
});
$("#show-silent").addEventListener("change", () => renderFeed());

function renderBadge() { $("#feed-badge").textContent = S.unread ? S.unread : ""; }

function renderLatest() {
  const e = S.feed.find((x) => !["silent", "empty", "running"].includes(x.status));
  $("#latest").innerHTML = e
    ? `<div><span class="st st-${e.status}">${GLYPH[e.status]}</span> <b>${esc(e.job.toUpperCase())}</b> · ${ago(e.at)}</div><div class="md">${md((e.text || "").slice(0, 600))}</div>`
    : "Nothing yet.";
}

/* ---------------- Sys + vitals + footer ---------------- */
function renderJobs() {
  $("#jobs").innerHTML = S.jobs.map((j) => `
    <div class="job ${j.status}">
      <div class="name">${esc(j.job.toUpperCase())}</div>
      <div class="state st-${j.status}">${STATE_WORD[j.status] || j.status.toUpperCase()}</div>
      <div class="meta">LAST RUN ${stamp(j.at)} · ${ago(j.at)}</div>
      <div class="peek">${esc(firstLine(j))}</div>
    </div>`).join("") || `<div class="empty-state">NO JOB TELEMETRY</div>`;
}

function renderVitals() {
  const healthy = S.jobs.filter((j) => ["ok", "silent", "running"].includes(j.status)).length;
  const total = S.jobs.length || 1;
  const a = S.actions;
  const cls = (n, bad) => (n ? (bad ? "bad" : "warn") : "");
  $("#vitals").innerHTML = `
    <div class="vital"><div class="k">SUBSYSTEMS</div><div class="v ${healthy < total ? "warn" : ""}">${healthy}/${S.jobs.length}</div><div class="bar"><i style="width:${(healthy / total) * 100}%"></i></div></div>
    <div class="vital"><div class="k">OPEN ACTIONS</div><div class="v">${a.open ?? "-"}</div><div class="bar"><i style="width:${Math.min(100, (a.open || 0) * 4)}%"></i></div></div>
    <div class="vital"><div class="k">OVERDUE</div><div class="v ${cls(a.overdue, true)}">${a.overdue ?? "-"}</div></div>
    <div class="vital"><div class="k">DUE ≤ 2D</div><div class="v ${cls(a.dueSoon)}">${a.dueSoon ?? "-"}</div></div>`;
  renderFooter();
}

let flashText = "";
function flash(t) { flashText = t; renderFooter(); setTimeout(() => { flashText = ""; renderFooter(); }, 4000); }
function renderFooter() {
  const day = S.feed.filter((e) => Date.now() - Date.parse(e.at) < 86400000 && !["silent", "empty"].includes(e.status)).length;
  const failing = S.jobs.filter((j) => ["failed", "alert"].includes(j.status)).length;
  $("#statusbar").innerHTML = `
    <span class="seg ${S.linked ? "" : "warn"}">LINK <b>${S.linked ? "▮ ONLINE" : "▯ LOST"}</b></span>
    <span class="seg">THREAD <b>${S.thread}</b></span>
    <span class="seg">SIGNALS 24H <b>${day}</b></span>
    <span class="seg ${failing ? "warn" : ""}">FAULTS <b>${failing}</b></span>
    <span class="grow"></span>
    ${flashText ? `<span class="seg warn"><b>${esc(flashText)}</b></span>` : `<span class="keys">${document.documentElement.classList.contains("native") ? "⌘1-8 TABS · ⌘N NEW THREAD" : "⌥1-8 TABS · /NEW THREAD"} · ESC STOP · Y/A/N AUTH</span>`}`;
}

function setCoreState(text, warn = false) { const el = $("#core-state"); el.textContent = text; el.classList.toggle("warn", warn); }

async function loadMemory() {
  const { memory } = await api("/api/memory");
  $("#memory").innerHTML = md(memory);
}
$("#mem-refresh").addEventListener("click", loadMemory);

/* ---------------- Live updates ---------------- */
function applyFeed({ feed, jobs, actions }, initial = false) {
  const fresh = new Set(feed.filter((e) => !S.seen.has(e.id)).map((e) => e.id));
  feed.forEach((e) => S.seen.add(e.id));
  Object.assign(S, { feed, jobs, actions });
  if (!initial && fresh.size) {
    core.pulse();
    const loudEntries = feed.filter((e) => fresh.has(e.id) && !["silent", "empty", "running"].includes(e.status));
    const loud = loudEntries.length;
    if (loud && currentTab() !== "feed") { S.unread += loud; renderBadge(); }
    loudEntries.filter((e) => e.job !== "heartbeat" && e.job !== "copilot").slice(0, 3).forEach((e) => // heartbeat reports arrive as nudges instead
    native("signal", `${e.job}${e.status === "alert" || e.status === "failed" ? " ▲" : ""}`, firstLine(e)));
  }
  renderFeed(initial ? new Set() : fresh); renderJobs(); renderVitals(); renderLatest();
}

function connect() {
  const es = new EventSource("/api/events");
  es.onopen = () => { S.linked = true; renderFooter(); };
  es.onerror = () => { S.linked = false; renderFooter(); };
  const on = (name, fn) => es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  on("feed", (d) => { applyFeed(d); window.today?.refresh(); });
  on("today", () => window.today?.refresh());
  on("focus", (v) => window.focusTab?.update(v));
  on("agents", (list) => window.agents?.update(list));
  on("chat:message", appendMessage);
  on("chat:delta", appendDelta);
  on("chat:permission", renderPermission);
  on("chat:permission-done", ({ id }) => removePermission(id));
  on("chat:status", ({ text }) => flash(text.toUpperCase()));
  on("chat:reset", (c) => { S.messages = c.messages; S.thread = c.date; renderTranscript(); renderFooter(); });
  on("chat:busy", ({ busy }) => {
    S.busy = busy;
    document.body.classList.toggle("busy", busy);
    $("#send").textContent = busy ? "BUSY" : "SEND";
    if (!document.querySelector(".perm")) { core.set(busy ? "thinking" : "idle"); setCoreState(busy ? "PROCESSING" : "IDLE"); }
    if (!busy) document.querySelectorAll(".cursor").forEach((c) => c.classList.remove("cursor"));
    const last = S.messages[S.messages.length - 1];
    if (!busy && last?.role === "atlas") native("reply", "Atlas replied", last.text.slice(0, 160));
  });
}

// In Atlas.app, tell the native shell about things worth a notification. It only shows them
// while the app is in the background. In a browser this does nothing.
function native(type, title, body) {
  window.webkit?.messageHandlers?.atlas?.postMessage({ type, title, body });
}

/* ---------------- Keys + ambience ---------------- */

// Holding the tab modifier (⌘ in the app, ⌥ in a browser) shows each tab's number on its button.
TABS.forEach((name, i) => document.querySelector(`#tabs button[data-tab="${name}"]`)?.setAttribute("data-n", i + 1));
const tabMod = () => (document.documentElement.classList.contains("native") ? "Meta" : "Alt");
const showNumbers = (on) => $("#tabs").classList.toggle("show-n", on);
addEventListener("keydown", (e) => { if (e.key === tabMod()) showNumbers(true); });
addEventListener("keyup", (e) => { if (e.key === tabMod()) showNumbers(false); });
addEventListener("blur", () => showNumbers(false)); // ⌘-Tab away while holding it

addEventListener("keydown", (e) => {
  const typing = e.target.matches("textarea, input") || !!e.target.closest?.("[contenteditable=true]"); // includes the notes editor
  const tabKey = /^Digit[1-8]$/.test(e.code) ? Number(e.code.slice(-1)) : 0;
  if (e.target.closest?.(".xterm") && !(tabKey && e.altKey)) return; // an agent terminal owns its keys, Esc included
  if (e.key === "Escape") { if (S.busy) api("/api/interrupt", {}); else e.target.blur(); return; }
  if (tabKey && e.altKey) { e.preventDefault(); showTab(TABS[tabKey - 1]); return; } // ⌥1-4 works while typing
  if (typing) return;
  const perm = document.querySelector(".perm");
  if (perm && /^[yan]$/i.test(e.key)) {
    const a = { y: "allow", a: "always", n: "deny" }[e.key.toLowerCase()];
    const btn = perm.querySelector(`[data-a="${a}"]`);
    if (btn && (a === "deny" || btn.textContent.includes("["))) answer(perm.dataset.id, a); // no one-key approve when defaultToNo
    return;
  }
  if (/^[1-8]$/.test(e.key)) showTab(TABS[e.key - 1]);
  if (e.key === "/") { e.preventDefault(); showTab("comms"); }
});


function clock() {
  const d = new Date();
  $("#time").textContent = d.toLocaleTimeString("en-US", { hour12: false });
  $("#date").textContent = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }).toUpperCase();
}
setInterval(clock, 1000); clock();
setInterval(() => { renderFeed(); renderLatest(); }, 60000); // keep "5m ago" honest

/* ---------------- Start ---------------- */
(async function start() {
  const state = await api("/api/state");
  S.messages = state.chat.messages; S.thread = state.chat.date;
  applyFeed(state, true);
  renderTranscript();
  state.chat.pending.forEach(renderPermission);
  if (state.chat.busy) { S.busy = true; core.set("thinking"); setCoreState("PROCESSING"); }
  $("#memory").innerHTML = md(state.memory);
  connect();
  boot(state);
})();
