// AGENTS tab: real Claude Code sessions in terminals. "+" asks for a task and a repo, the server
// cuts a worktree and starts `claude` in it; this page is just the window onto each terminal.
// Each agent gets its own xterm and socket, kept while the page is open, so switching is instant.
import { Terminal } from "/vendor/@xterm/xterm/lib/xterm.mjs";
import { FitAddon } from "/vendor/@xterm/addon-fit/lib/addon-fit.mjs";

const $ = (s) => document.querySelector(s);
const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const A = { agents: [], repos: [], sel: null, terms: new Map(), visible: false, confirm: null, renaming: null, showArchived: false };

const STATUS = {
  starting: ["◌", "STARTING"], working: ["◌", "WORKING"], idle: ["●", "READY"],
  "needs-you": ["▲", "NEEDS YOU"], stopped: ["○", "STOPPED"],
};
// Terminal palettes, one per Atlas theme (theme.js); open terminals switch along with the page.
const TERM_THEMES = {
  phosphor: {
    background: "#010805", foreground: "#3dff8f", cursor: "#b9ffd6", cursorAccent: "#010805",
    selectionBackground: "rgba(61,255,143,.35)",
    black: "#0b3320", brightBlack: "#22b863", white: "#b9ffd6", brightWhite: "#ffffff",
    green: "#3dff8f", brightGreen: "#b9ffd6", red: "#ff6b5a", brightRed: "#ff8f80",
    yellow: "#ffc94d", brightYellow: "#ffe08a", blue: "#5fd7ff", brightBlue: "#9be7ff",
    magenta: "#d79bff", brightMagenta: "#e9c2ff", cyan: "#5fffd7", brightCyan: "#a6ffe9",
  },
  synthwave: {
    background: "#1b1428", foreground: "#f0e3ff", cursor: "#36f9f6", cursorAccent: "#1b1428",
    selectionBackground: "rgba(255,126,219,.3)",
    black: "#34294f", brightBlack: "#848bbd", white: "#f0e3ff", brightWhite: "#ffffff",
    green: "#72f1b8", brightGreen: "#a2ffd6", red: "#fe4450", brightRed: "#ff7a84",
    yellow: "#fede5d", brightYellow: "#fff2b0", blue: "#03edf9", brightBlue: "#7df9ff",
    magenta: "#ff7edb", brightMagenta: "#ffb3ec", cyan: "#36f9f6", brightCyan: "#a3fffd",
  },
  dracula: {
    background: "#282a36", foreground: "#f8f8f2", cursor: "#f8f8f2", cursorAccent: "#282a36",
    selectionBackground: "rgba(68,71,90,.9)",
    black: "#21222c", brightBlack: "#6272a4", white: "#f8f8f2", brightWhite: "#ffffff",
    green: "#50fa7b", brightGreen: "#69ff94", red: "#ff5555", brightRed: "#ff6e6e",
    yellow: "#f1fa8c", brightYellow: "#ffffa5", blue: "#bd93f9", brightBlue: "#d6acff",
    magenta: "#ff79c6", brightMagenta: "#ff92df", cyan: "#8be9fd", brightCyan: "#a4ffff",
  },
};
const termTheme = () => TERM_THEMES[window.theme?.current] || TERM_THEMES.phosphor;
addEventListener("atlas:theme", () => A.terms.forEach((t) => { t.term.options.theme = termTheme(); }));

/* ---------------- List ---------------- */

const name = (a) => a.title || a.slug;

// Sidebar: pinned first, then newest; archived agents fold away at the bottom. Each row has
// hover actions: pin, rename, archive (or restore) and delete. Delete asks twice.
function rowHTML(a) {
  const [g, word] = STATUS[a.status] || ["○", a.status.toUpperCase()];
  const confirm = A.confirm?.id === a.id ? A.confirm.step : null;
  const nm = A.renaming === a.id
    ? `<input class="ag-rename" value="${esc(name(a))}" maxlength="80" aria-label="Agent name">`
    : `<span class="nm">${a.pinned ? "★ " : ""}${esc(name(a))}</span>`;
  return `<div class="ag ${a.id === A.sel ? "on" : ""} st-${a.status} ${a.archived ? "archived" : ""}" data-id="${a.id}" role="button" tabindex="-1">
    <span class="g">${g}</span>${nm}
    <span class="sub"><b class="eng eng-${a.engine || "claude"}">${a.engine === "copilot" ? "GH" : "CC"}</b> ${a.thread ? "focus" : a.action ? "today" : esc(a.repo)} · ${a.archived ? "ARCHIVED" : word}${a.merged ? " · MERGED" : ""}</span>
    <span class="ag-acts">
      ${a.archived ? "" : `<button data-row="pin" title="${a.pinned ? "Unpin" : "Pin to top"}">${a.pinned ? "☆" : "★"}</button>`}
      <button data-row="rename" title="Rename">✎</button>
      <button data-row="${a.archived ? "unarchive" : "archive"}" title="${a.archived ? "Restore to the list" : "Archive: hang up and tuck away (worktree and history kept)"}">${a.archived ? "↩" : "▣"}</button>
      <button data-row="delete" class="${confirm ? "danger" : ""}" title="Delete">${confirm === "force" ? "DISCARD WORK?" : confirm ? "DELETE?" : "✕"}</button>
    </span></div>`;
}

function renderList() {
  const list = $("#agent-list");
  const byOrder = (a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.created.localeCompare(a.created);
  const active = A.agents.filter((a) => !a.archived).sort(byOrder);
  const archived = A.agents.filter((a) => a.archived).sort(byOrder);
  list.innerHTML = (active.map(rowHTML).join("") || `<div class="ag-empty">No agents yet. Press + to start one.</div>`) +
    (archived.length ? `<button class="ag-fold" data-row="fold">${A.showArchived ? "▾" : "▸"} ARCHIVED (${archived.length})</button>
      ${A.showArchived ? archived.map(rowHTML).join("") : ""}` : "");
  const input = list.querySelector(".ag-rename");
  if (input) { input.focus(); input.select(); }
  const running = A.agents.filter((a) => a.live).length;
  $("#agent-count").textContent = `${running} LIVE · ${active.length} TOTAL`;
  const badge = A.agents.filter((a) => a.status === "needs-you").length;
  $("#agents-badge").textContent = badge ? `▲${badge}` : "";
}

function renderHead() {
  const a = A.agents.find((x) => x.id === A.sel);
  $("#agent-head").innerHTML = a ? `
    <div class="ah-title"><b>${esc(name(a))}</b><span>${a.worktree ? `${esc(a.branch)} · ${esc(a.worktree.replace(/^\/Users\/[^/]+/, "~"))}` : `from ${a.thread ? "FOCUS" : "TODAY"} · ${esc(a.thread || a.action || "")} · in lifeos, no worktree yet`}</span></div>
    <div class="ah-acts">
      ${a.worktree ? `<button data-act="diff">DIFF</button>
      <button data-act="merge" title="Merge ${esc(a.branch)} into the main checkout's current branch. Local only, never pushed.">MERGE</button>` : ""}
      ${a.live ? `<button data-act="stop" title="Hang up the session. Open it again to resume.">STOP</button>` : `<button data-act="resume">RESUME</button>`}
      <button data-act="archive" title="Hang up and tuck away; worktree and history are kept">${a.archived ? "RESTORE" : "ARCHIVE"}</button>
      <button data-act="delete" class="${A.confirm?.id === a.id ? "danger" : ""}">${A.confirm?.id === a.id ? (A.confirm.step === "force" ? "DISCARD UNMERGED WORK?" : "DELETE?") : "DELETE"}</button>
    </div>` : "";
}

/* ---------------- Terminals ---------------- */

function termFor(a) {
  if (A.terms.has(a.id)) return A.terms.get(a.id);
  const host = document.createElement("div");
  host.className = "term";
  $("#agent-terms").appendChild(host);
  const term = new Terminal({ theme: termTheme(), fontFamily: "Menlo, ui-monospace, monospace", fontSize: 13, cursorBlink: true, scrollback: 5000, allowProposedApi: false });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  const t = { host, term, fit, ws: null };
  term.onData((d) => t.ws?.readyState === 1 && t.ws.send(JSON.stringify({ t: "in", d })));
  A.terms.set(a.id, t);
  return t;
}

function connect(id, t) {
  const ws = new WebSocket(`ws://${location.host}/api/agents/term?id=${encodeURIComponent(id)}`);
  t.ws = ws;
  ws.onopen = () => { t.term.reset(); sendSize(t); };
  ws.onmessage = (e) => t.term.write(e.data);
  ws.onclose = () => { if (t.ws === ws) t.ws = null; };
}

function sendSize(t) {
  if (!t.host.offsetParent) return;
  try { t.fit.fit(); } catch { return; }
  if (t.ws?.readyState === 1) t.ws.send(JSON.stringify({ t: "resize", cols: t.term.cols, rows: t.term.rows }));
}

// A stopped agent shows a placeholder until RESUME, so just opening the tab never spawns Claude.
function select(id, { focus = true, resume = false } = {}) {
  A.sel = id; A.confirm = null;
  $("#agent-diff").hidden = true;
  const a = A.agents.find((x) => x.id === id);
  A.terms.forEach((t, k) => { t.host.hidden = k !== id; });
  renderList(); renderHead(); reportFocus();
  const idle = $("#agent-idle");
  if (!a) { idle.hidden = false; idle.innerHTML = `<div>NO AGENT SELECTED</div>`; return; }
  const t = A.terms.get(a.id);
  // An archived agent never reconnects on its own: opening its socket would un-archive it.
  const parked = !a.live || a.archived;
  if (parked && !resume && !t) {
    idle.hidden = false;
    idle.innerHTML = `<div>${esc(name(a))} IS ${a.archived ? "ARCHIVED" : "STOPPED"}</div><div class="sub">${esc(a.task.slice(0, 200))}</div>
      ${a.last ? `<div class="sub">Last reply: ${esc(a.last.slice(0, 300))}</div>` : ""}
      <button data-act="resume">RESUME SESSION</button><div class="sub">Opening an agent from the list resumes it.</div>`;
    return;
  }
  idle.hidden = true;
  const term = termFor(a);
  term.host.hidden = false;
  if (!term.ws && (resume || !parked)) connect(a.id, term);
  requestAnimationFrame(() => { sendSize(term); if (focus) term.term.focus(); });
}

new ResizeObserver(() => { const t = A.terms.get(A.sel); if (t) sendSize(t); }).observe($("#agent-terms"));

/* ---------------- New agent ---------------- */

// The engine last used (Claude Code or Copilot) is the default for + NEW and TODAY's ⚙.
function lastEngine() { try { return localStorage.getItem("atlas.agent.engine") || "claude"; } catch { return "claude"; } }

function openForm(engine = lastEngine()) {
  const f = $("#agent-new");
  $("#agent-engine").value = engine;
  let last = "lifeos";
  try { last = localStorage.getItem("atlas.agent.repo") || last; } catch { /* private mode */ }
  $("#agent-repo").innerHTML = A.repos.map((r) => `<option ${r === last ? "selected" : ""}>${esc(r)}</option>`).join("");
  f.hidden = false;
  $("#agent-task").focus();
}

async function startAgent() {
  const task = $("#agent-task").value.trim(), repo = $("#agent-repo").value, engine = $("#agent-engine").value;
  if (!task) return $("#agent-task").focus();
  try { localStorage.setItem("atlas.agent.repo", repo); localStorage.setItem("atlas.agent.engine", engine); } catch { /* private mode */ }
  $("#agent-go").textContent = "CUTTING WORKTREE…";
  const r = await post("/api/agents", { task, repo, engine });
  $("#agent-go").textContent = "START";
  if (r.error) return window.flash?.(r.error.toUpperCase());
  $("#agent-task").value = ""; $("#agent-new").hidden = true;
  A.agents = [r, ...A.agents.filter((x) => x.id !== r.id)];
  select(r.id, { resume: true });
}

$("#agent-plus").addEventListener("click", () => openForm());
$("#agent-engines").addEventListener("click", (e) => { const b = e.target.closest("[data-engine]"); if (b) openForm(b.dataset.engine); });
$("#agent-go").addEventListener("click", startAgent);
$("#agent-cancel").addEventListener("click", () => { $("#agent-new").hidden = true; });
$("#agent-task").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); startAgent(); }
  if (e.key === "Escape") { e.stopPropagation(); $("#agent-new").hidden = true; }
});
// Clicking an agent resumes it if it was stopped, like opening a session in the desktop app.
// Archived agents open to their placeholder; RESUME there brings them back.
$("#agent-list").addEventListener("click", (e) => {
  if (e.target.closest(".ag-rename")) return;
  const rowBtn = e.target.closest("button[data-row]");
  if (rowBtn?.dataset.row === "fold") { A.showArchived = !A.showArchived; return renderList(); }
  const b = e.target.closest(".ag");
  if (!b) return;
  if (rowBtn) return rowAct(b.dataset.id, rowBtn.dataset.row);
  const a = A.agents.find((x) => x.id === b.dataset.id);
  select(b.dataset.id, { resume: !a?.archived });
});

async function rowAct(id, op) {
  const a = A.agents.find((x) => x.id === id);
  if (!a) return;
  if (op === "rename") { A.renaming = id; return renderList(); }
  if (op === "pin") return update({ id, pinned: !a.pinned });
  if (op === "archive" || op === "unarchive") {
    if (op === "archive") closeTerm(id);
    await update({ id, archived: op === "archive" });
    if (op === "archive" && A.sel === id) select(id, { focus: false });
    return;
  }
  if (op === "delete") return del(a);
}

async function update(patch) {
  const r = await post("/api/agents/update", patch);
  if (r.error) return window.flash?.(r.error.toUpperCase());
  A.agents = A.agents.map((x) => (x.id === r.id ? r : x));
  renderList(); renderHead();
}

function closeTerm(id) {
  const t = A.terms.get(id);
  if (t) { t.ws?.close(); t.term.dispose(); t.host.remove(); A.terms.delete(id); }
}

// Two clicks to delete; a third if the worktree has unmerged commits or uncommitted changes.
async function del(a) {
  const step = A.confirm?.id === a.id ? A.confirm.step : null;
  if (!step) { A.confirm = { id: a.id, step: "ask" }; renderList(); renderHead(); return window.flash?.("CLICK AGAIN TO DELETE"); }
  const r = await post("/api/agents/remove", { id: a.id, force: step === "force" });
  if (r.unmerged) { A.confirm = { id: a.id, step: "force" }; renderList(); renderHead(); return window.flash?.(`${r.error.toUpperCase()}: CLICK AGAIN TO DISCARD`); }
  A.confirm = null;
  if (r.error) return window.flash?.(r.error.toUpperCase());
  closeTerm(a.id);
  A.agents = A.agents.filter((x) => x.id !== a.id);
  if (A.sel === a.id) select(A.agents.find((x) => !x.archived)?.id || null, { focus: false });
  else renderList();
  window.flash?.(a.worktree ? "AGENT, WORKTREE AND BRANCH DELETED" : "AGENT DELETED");
}

// Rename: Enter saves, Esc cancels, clicking away saves.
function saveRename(input) {
  if (!A.renaming) return;
  const id = A.renaming; A.renaming = null;
  update({ id, title: input.value });
}
$("#agent-list").addEventListener("keydown", (e) => {
  if (!e.target.matches(".ag-rename")) return;
  e.stopPropagation();
  if (e.key === "Enter") saveRename(e.target);
  if (e.key === "Escape") { A.renaming = null; renderList(); }
});
$("#agent-list").addEventListener("focusout", (e) => { if (e.target.matches(".ag-rename")) saveRename(e.target); });

/* ---------------- Diff, merge, stop, archive, delete ---------------- */

function diffHTML(d) {
  const patch = esc(d.patch).split("\n").map((l) =>
    l.startsWith("+") && !l.startsWith("+++") ? `<span class="add">${l}</span>`
    : l.startsWith("-") && !l.startsWith("---") ? `<span class="del">${l}</span>`
    : l.startsWith("@@") ? `<span class="hunk">${l}</span>`
    : l.startsWith("diff --git") ? `<span class="file">${l}</span>` : l).join("\n");
  return `<div class="dv-bar"><span>CHANGES SINCE THE WORKTREE WAS CUT</span><button data-act="back">BACK TO TERMINAL</button></div>
    <div class="dv-body">
      <h4>COMMITS</h4><pre>${esc(d.log) || "none yet"}</pre>
      ${d.untracked ? `<h4>NEW, NOT YET ADDED</h4><pre>${esc(d.untracked)}</pre>` : ""}
      <h4>FILES</h4><pre>${esc(d.stat) || "no changes"}</pre>
      ${d.patch ? `<h4>DIFF${d.truncated ? " (TRUNCATED)" : ""}</h4><pre class="patch">${patch}</pre>` : ""}
    </div>`;
}

async function act(op) {
  const a = A.agents.find((x) => x.id === A.sel);
  if (!a) return;
  if (op === "back") { $("#agent-diff").hidden = true; return A.terms.get(a.id)?.term.focus(); }
  if (op === "diff") {
    const r = await fetch(`/api/agents/diff?id=${a.id}`).then((x) => x.json());
    if (r.error) return window.flash?.(r.error.toUpperCase());
    const dv = $("#agent-diff");
    dv.innerHTML = diffHTML(r); dv.hidden = false;
    return;
  }
  if (op === "resume") { a.archived = false; return select(a.id, { resume: true }); }
  if (op === "stop") return post("/api/agents/stop", { id: a.id });
  if (op === "merge") {
    const r = await post("/api/agents/merge", { id: a.id });
    return window.flash?.(r.error ? r.error.toUpperCase() : `MERGED INTO ${r.into.toUpperCase()} (LOCAL)`);
  }
  if (op === "archive") return rowAct(a.id, a.archived ? "unarchive" : "archive");
  if (op === "delete") return del(a);
}
$("#agent-head").addEventListener("click", (e) => { const b = e.target.closest("button[data-act]"); if (b) act(b.dataset.act); });
$("#agent-idle").addEventListener("click", (e) => { const b = e.target.closest("button[data-act]"); if (b) act(b.dataset.act); });
$("#agent-diff").addEventListener("click", (e) => { const b = e.target.closest("button[data-act]"); if (b) act(b.dataset.act); });

/* ---------------- Focus: no COMMS nudges for the agent on screen ---------------- */

let lastFocus;
function reportFocus() {
  const id = A.visible && document.hasFocus() && !document.hidden ? A.sel : null;
  if (id === lastFocus) return;
  lastFocus = id;
  post("/api/agents/focus", { id });
}
addEventListener("focus", reportFocus);
addEventListener("blur", reportFocus);
document.addEventListener("visibilitychange", reportFocus);

/* ---------------- Wiring ---------------- */

function updateList(list) {
  A.agents = list;
  if (A.sel && !list.some((a) => a.id === A.sel)) A.sel = null;
  renderList(); renderHead();
}

async function load() {
  const r = await fetch("/api/agents").then((x) => x.json());
  A.repos = r.repos;
  updateList(r.agents);
}

window.agents = {
  update: updateList,
  show(on) {
    A.visible = on;
    reportFocus();
    if (!on) return;
    if (!A.sel) select(A.agents[0]?.id || null, { focus: false });
    else if (A.sel) { const t = A.terms.get(A.sel); if (t) requestAnimationFrame(() => { sendSize(t); t.term.focus(); }); }
  },
  // From a COMMS nudge or the TODAY panel; `fresh` is a just-created agent the SSE update may not have brought yet.
  engine: lastEngine,
  open(id, fresh) {
    if (fresh && !A.agents.some((a) => a.id === id)) A.agents = [fresh, ...A.agents];
    select(id, { resume: true });
  },
};
load();
