// TODAY panel, beside the daily note. Live view of the day: top 3, meetings, what the user promised,
// what's due, next actions, stale waiting-fors and what's coming up. Triage writes to the actions
// board; "+" copies an item into the note as plain text. After 6 PM it becomes a shutdown view.
// ⚙ sends an action to a coding agent that gathers context first (or reopens the one on it).
// Keys (with the panel focused): J/K move, X done, N next, W waiting, Z snooze, A agent, + or Enter add to note.
(function () {
  const el = document.getElementById("today");
  const T = { view: null, mode: null, picks: new Set(), sel: 0 };

  const meta = (a) => [a.overdue ? `<b class="od">OVERDUE ${a.due.slice(5)}</b>` : a.due ? `due ${a.due.slice(5)}` : "",
    a.waiting_on ? `on ${esc(a.waiting_on)}` : "", a.workstream ? esc(a.workstream) : "",
    a.agent ? `<b class="t-agent">◉ AGENT</b>` : ""].filter(Boolean).join(" · ");

  const BUTTONS = {
    done: `<button data-op="done" title="Done (X)">✓</button>`,
    next: `<button data-op="next" title="Next (N)">→</button>`,
    waiting: `<button data-op="waiting" title="Waiting (W)">⏳</button>`,
    snooze: `<button data-op="snooze" title="Hide until tomorrow (Z)">z</button>`,
    agent: `<button data-op="agent" title="Send to agent (A)">⚙</button>`,
  };
  const ALL = ["done", "next", "waiting", "snooze", "agent"];

  // ops: which triage buttons the row offers ("+ add to note" is always there).
  function row(a, { ops = ALL, pick = false } = {}) {
    return `<div class="t-item" data-id="${esc(a.id)}">
      ${pick ? `<input type="checkbox" class="t-pick" ${T.picks.has(a.id) ? "checked" : ""} aria-label="Pick for tomorrow">` : ""}
      <div class="t-main"><div class="t-title">${esc(a.title)}</div><div class="t-meta">${meta(a)}</div></div>
      <div class="t-acts">
        ${ops.map((op) => op === "agent" && a.agent ? BUTTONS.agent.replace("Send to agent", "Open its agent") : BUTTONS[op]).join("")}
        <button data-op="note" title="Add to note (+)">+</button>
      </div></div>`;
  }

  const section = (title, body, count) => body ? `<div class="t-sec"><h4>${title}${count !== undefined ? ` <span>${count}</span>` : ""}</h4>${body}</div>` : "";

  function dayHTML(v) {
    const m = v.meetings;
    const meetings = m.list.map((x) => `<div class="t-meet ${x.past ? "past" : ""}">
        <span class="t-time">${esc(x.time)}</span><span class="t-title">${esc(x.title)}</span>
        ${x.brief ? `<button class="t-brief" title="Show brief">◆ BRIEF</button><div class="t-brieftext md">${md(x.brief)}</div>` : ""}
      </div>`).join("");
    const meetNote = `<div class="t-note">${m.error ? `Calendar unavailable: ${esc(m.error)}. ` : ""}Personal calendar plus heartbeat briefs; the Outlook calendar isn't connected.</div>`;
    const soon = [
      ...m.week.map((e) => ({ date: e.date, text: `${e.time ? e.time + " " : ""}${e.title}` })),
      ...v.life.map((l) => ({ date: l.date, text: l.text })),
    ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8)
      .map((x) => `<div class="t-soon"><span class="t-time">${x.date.slice(5)}</span><span>${esc(x.text)}</span></div>`).join("");
    return [
      section("TOP 3", v.top3.map((a) => row(a)).join("")),
      section("MEETINGS", (meetings || `<div class="t-empty">Nothing on the calendar.</div>`) + meetNote),
      section("YOU PROMISED", v.promised.map((a) => row(a)).join(""), v.promised.length),
      section("DUE AND OVERDUE", v.due.map((a) => row(a)).join(""), v.due.length),
      section("NEXT", v.next.map((a) => row(a)).join("")),
      section("CHASE (WAITING 7+ DAYS)", v.waiting.stale.map((a) => row(a, { ops: ["done", "snooze", "agent"] })).join(""), `${v.waiting.stale.length} of ${v.waiting.total}`),
      section("COMING UP", soon),
      `<div class="t-foot">INBOX ${v.inbox} · <a href="http://localhost:4747" target="_blank" rel="noopener">OPEN BOARD</a>${v.snoozed ? ` · ${v.snoozed} SNOOZED TODAY` : ""}</div>`,
    ].join("");
  }

  function shutdownHTML(v) {
    const candidates = [...v.top3, ...v.promised, ...v.due, ...v.next];
    if (!T.picks.size && v.shutdown.tomorrow.length) v.shutdown.tomorrow.forEach((id) => T.picks.add(id));
    return [
      section("DONE TODAY", v.shutdown.done.map((a) => row(a, { ops: [] })).join("") || `<div class="t-empty">Nothing closed on the board today.</div>`, v.shutdown.done.length),
      section("SLIPPED", v.shutdown.slipped.map((a) => row(a)).join(""), v.shutdown.slipped.length),
      section(`TOMORROW'S TOP 3 <span class="t-picks">${T.picks.size}/3</span>`, candidates.map((a) => row(a, { ops: [], pick: true })).join("")),
      `<button class="t-write">WRITE SHUTDOWN TO NOTE</button>`,
    ].join("");
  }

  function render() {
    const v = T.view;
    if (!v) return;
    const mode = T.mode || v.mode;
    const openBriefs = [...el.querySelectorAll(".t-meet.open .t-title")].map((n) => n.textContent);
    el.innerHTML = `<div class="t-head"><span>${mode === "shutdown" ? "SHUTDOWN" : "TODAY"}</span>
        <button class="t-mode">${mode === "shutdown" ? "DAY VIEW" : "SHUTDOWN"}</button></div>
      <div class="t-body">${mode === "shutdown" ? shutdownHTML(v) : dayHTML(v)}</div>`;
    el.querySelectorAll(".t-meet").forEach((n) => { if (openBriefs.includes(n.querySelector(".t-title").textContent)) n.classList.add("open"); });
    select(T.sel);
  }

  async function refresh() {
    try { T.view = await api("/api/today"); render(); } catch { /* server restarting; next tick retries */ }
  }

  const items = () => [...el.querySelectorAll(".t-item")];
  function select(i) {
    const list = items();
    T.sel = Math.max(0, Math.min(i, list.length - 1));
    list.forEach((n, k) => n.classList.toggle("sel", k === T.sel && document.activeElement === el));
  }

  function findItem(id) {
    const v = T.view;
    return [...v.top3, ...v.promised, ...v.due, ...v.next, ...v.waiting.stale, ...v.shutdown.done, ...v.shutdown.slipped].find((a) => a.id === id);
  }

  // "Waiting on whom?" asked inline (WKWebView has no prompt()). Enter confirms, Esc cancels.
  function askWaiting(node, a) {
    return new Promise((resolve) => {
      const acts = node.querySelector(".t-acts");
      const saved = acts.innerHTML;
      acts.innerHTML = `<input class="t-wait" placeholder="waiting on…" value="${esc(a.waiting_on || "")}">`;
      const input = acts.querySelector("input");
      input.focus(); input.select();
      const done = (val) => { acts.innerHTML = saved; el.focus(); resolve(val); };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") done(input.value.trim());
        if (e.key === "Escape") done(null);
      });
      input.addEventListener("blur", () => setTimeout(() => input.isConnected && done(null), 150));
    });
  }

  async function act(id, op) {
    const a = findItem(id);
    if (!a) return;
    if (op === "note") return window.notes?.insert(`- ${a.title} (${a.id})`);
    if (op === "agent") {
      const r = a.agent ? { id: a.agent } : await api("/api/today/agent", { id, engine: window.agents?.engine() });
      if (r.error) return flash(r.error.toUpperCase());
      if (!a.agent) flash("AGENT STARTED: GATHERING CONTEXT");
      showTab("agents");
      window.agents?.open(r.id, r.slug ? r : null);
      return refresh();
    }
    const node = el.querySelector(`.t-item[data-id="${CSS.escape(id)}"]`);
    let waiting_on;
    if (op === "waiting") { waiting_on = await askWaiting(node, a); if (waiting_on === null) return; }
    node?.classList.add("leaving");
    const r = await api("/api/today/act", { id, op, waiting_on });
    if (r.error) { node?.classList.remove("leaving"); return flash(r.error.toUpperCase()); }
    flash(op === "snooze" ? "HIDDEN UNTIL TOMORROW" : `MOVED TO ${op.toUpperCase()}`);
    refresh();
  }

  el.addEventListener("click", async (e) => {
    if (e.target.closest(".t-wait")) return;
    const b = e.target.closest("button, input.t-pick");
    if (!b) return;
    if (b.classList.contains("t-mode")) { T.mode = (T.mode || T.view.mode) === "shutdown" ? "day" : "shutdown"; return render(); }
    if (b.classList.contains("t-brief")) return b.closest(".t-meet").classList.toggle("open");
    if (b.classList.contains("t-pick")) {
      const id = b.closest(".t-item").dataset.id;
      if (b.checked && T.picks.size >= 3) { b.checked = false; return flash("PICK THREE AT MOST"); }
      b.checked ? T.picks.add(id) : T.picks.delete(id);
      el.querySelector(".t-picks").textContent = `${T.picks.size}/3`;
      return;
    }
    if (b.classList.contains("t-write")) {
      const r = await api("/api/today/shutdown", { top3: [...T.picks] });
      if (r.markdown) { await window.notes?.insert(r.markdown); flash("SHUTDOWN WRITTEN TO TODAY'S NOTE"); }
      return refresh();
    }
    if (b.dataset.op) act(b.closest(".t-item").dataset.id, b.dataset.op);
  });

  el.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.matches("input")) return;
    const cur = items()[T.sel]?.dataset.id;
    const op = { x: "done", n: "next", w: "waiting", z: "snooze", a: "agent", "+": "note", "=": "note", Enter: "note" }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); select(T.sel + 1); items()[T.sel]?.scrollIntoView({ block: "nearest" }); }
    else if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); select(T.sel - 1); items()[T.sel]?.scrollIntoView({ block: "nearest" }); }
    else if (op && cur) {
      e.preventDefault(); e.stopPropagation();
      // only what the row offers: e.g. chase rows have done and snooze, done-today rows only "+"
      const offered = op === "note" || items()[T.sel].querySelector(`[data-op="${op}"]`);
      if (offered) act(cur, op);
    }
  });
  el.addEventListener("focus", () => select(T.sel));
  el.addEventListener("blur", () => items().forEach((n) => n.classList.remove("sel")));

  window.today = { refresh };
  refresh();
  setInterval(() => { if (!document.hidden && document.getElementById("tab-notes").classList.contains("on")) refresh(); }, 60000);
})();
