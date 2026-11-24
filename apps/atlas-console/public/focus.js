// FOCUS tab: Atlas in copilot mode. Shows the ranked stack the copilot job keeps in
// Copilot/focus.json (deadline, progress, next action, trail), today's meetings and open asks.
// PIN / SNOOZE / DONE write the user's overrides; AGENT sends the thread to a coding agent that works it as far as
// it can (or reopens the one already on it); WHAT NOW? runs a copilot pass on demand.
// Live: the server pushes a "focus" event whenever the job rewrites the stack.
(function () {
  const main = document.getElementById("focus-main"), side = document.getElementById("focus-side");
  const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const F = { view: null, open: new Set(), showAll: false };

  const days = (a, b) => Math.round((new Date(`${a}T12:00:00`) - new Date(`${b}T12:00:00`)) / 864e5);
  function due(t, today) {
    if (!t.deadline) return "";
    const n = days(t.deadline, today);
    const label = n < 0 ? `OVERDUE ${-n}D` : n === 0 ? "DUE TODAY" : n === 1 ? "DUE TOMORROW"
      : `DUE ${new Date(`${t.deadline}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "numeric", day: "numeric" }).toUpperCase()}`;
    return `<span class="f-due ${n <= 0 ? "hot" : n <= 2 ? "warm" : ""}" title="${esc(t.deadline_src || "")}">${label}</span>`;
  }
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const mins = (s) => { const [h, m] = String(s).split(":").map(Number); return h * 60 + m; };
  const clock = (iso) => iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toUpperCase() : "";

  function thread(t, today) {
    const open = F.open.has(t.id);
    const bar = Math.max(0, Math.min(100, Number(t.progress) || 0));
    const next = t.status === "waiting"
      ? `WAITING${t.for ? ` ON ${esc(t.for).toUpperCase()}` : ""}${t.chase_on ? ` · CHASE ${esc(t.chase_on)}` : ""}${t.next ? ` · ${esc(t.next)}` : ""}`
      : esc(t.next || "");
    const detail = open ? `<div class="f-detail">
        ${(t.trail || []).slice().reverse().map((x) => `<div class="f-trail"><span>${esc(x.date)}</span>${esc(x.note)}</div>`).join("") || `<div class="f-trail">No progress logged yet.</div>`}
        <div class="f-src">${[...(t.jira || []), ...(t.sources || [])].map(esc).join(" · ")}</div>
      </div>` : "";
    return `<div class="f-thread ${esc(t.status || "")}${t.pinned ? " pinned" : ""}${t.snoozed ? " snoozed" : ""}" data-id="${esc(t.id)}">
      <div class="f-row">
        <span class="f-rank">${t.pinned ? "★" : t.status === "done" ? "✓" : esc(t.rank ?? "·")}</span>
        <span class="f-title">${esc(t.title)}</span>
        ${t.promise ? `<span class="f-promise" title="You promised this">PROMISED${t.for ? ` → ${esc(t.for).toUpperCase()}` : ""}</span>` : ""}
        <span class="f-status">${esc((t.status || "").toUpperCase())}</span>
        ${due(t, today)}
        ${t.agent ? `<span class="f-agent">◉ AGENT</span>` : ""}
      </div>
      <div class="f-bar"><i style="width:${bar}%"></i><span>${bar}%</span></div>
      ${next ? `<div class="f-next">▸ ${next}</div>` : ""}
      ${t.why ? `<div class="f-why">${esc(t.why)}</div>` : ""}
      ${t.snoozed ? `<div class="f-why">Snoozed until ${esc(t.snoozed)}.</div>` : ""}
      ${detail}
      <div class="f-acts">
        ${t.status === "done" ? "" : `<button data-agent title="${t.agent ? "Open the agent working this thread" : "Send to an agent: it does what it can to finish this, then hands back what only you can do"}">${t.agent ? "OPEN AGENT" : "SEND TO AGENT"}</button>`}
        <button data-op="${t.pinned ? "unpin" : "pin"}">${t.pinned ? "UNPIN" : "PIN"}</button>
        <button data-op="${t.snoozed ? "unsnooze" : "snooze"}">${t.snoozed ? "WAKE" : "SNOOZE"}</button>
        <button data-op="${t.status === "done" ? "undone" : "done"}">${t.status === "done" ? "UNDO" : "DONE"}</button>
      </div>
    </div>`;
  }

  function render() {
    const v = F.view;
    if (!v) { main.innerHTML = `<div class="f-empty">LOADING…</div>`; side.innerHTML = ""; return; }
    const today = v.today;
    const all = v.threads || [];
    const shown = all.filter((t) => F.showAll || (t.status !== "done" && !t.snoozed));
    const hidden = all.length - shown.length;
    const nowT = all.find((t) => t.id === v.now?.thread);
    const stale = v.planned_on && v.planned_on !== today;

    main.innerHTML = `
      <div class="f-head">
        <h2>FOCUS</h2>
        <span class="f-meta">${v.updated ? `UPDATED ${clock(v.updated)}${v.trigger ? ` · ${esc(String(v.trigger).split(":")[0].toUpperCase())}` : ""}` : "NOT RUN YET"}${stale ? " · YESTERDAY'S PLAN" : ""}</span>
        <button class="f-go" ${v.running ? "disabled" : ""}>${v.running ? "THINKING…" : "WHAT NOW?"}</button>
      </div>
      ${v.now ? `<div class="f-now">
        <div class="f-now-label">▶ NOW${v.now.until ? ` · UNTIL ${esc(v.now.until)}` : ""}${nowT ? ` · ${esc(nowT.title).toUpperCase()}` : ""}</div>
        <div class="f-now-action">${esc(v.now.action)}</div>
        ${v.now.why ? `<div class="f-why">${esc(v.now.why)}</div>` : ""}
      </div>` : v.headline ? `<div class="f-now"><div class="f-now-action">${esc(v.headline)}</div></div>` : ""}
      <div class="f-list">
        ${shown.map((t) => thread(t, today)).join("") || `<div class="f-empty">No stack yet. The copilot builds it on weekday mornings, or press WHAT NOW? to build it now (takes a few minutes).</div>`}
        ${hidden || F.showAll ? `<button class="f-more">${F.showAll ? "HIDE DONE AND SNOOZED" : `SHOW ${hidden} DONE OR SNOOZED`}</button>` : ""}
      </div>`;

    const m = nowMin();
    const meetings = (v.meetings || []).slice().sort((a, b) => mins(a.start) - mins(b.start));
    const fresh = v.planned_on === today;
    side.innerHTML = `
      <div class="f-side-h">TODAY</div>
      ${fresh && meetings.length ? meetings.map((x) => {
        const cls = x.end && mins(x.end) <= m ? "past" : mins(x.start) <= m ? "live" : "";
        return `<div class="f-meet ${cls}"><span>${esc(x.start)}${x.end ? `–${esc(x.end)}` : ""}</span>${esc(x.title)}</div>`;
      }).join("") : `<div class="f-empty">${fresh ? "No meetings today." : "Calendar loads with the morning plan."}</div>`}
      <div class="f-side-h">OPEN ASKS</div>
      ${(v.asks || []).map((a) => `<div class="f-ask"><div class="f-ask-who">${esc(a.from)} · ${esc(a.app)} · ${esc(a.at)}</div>${esc(a.ask)}</div>`).join("") || `<div class="f-empty">Nothing waiting on you.</div>`}`;
  }

  async function refresh() {
    try { const r = await fetch("/api/focus"); if (r.ok) F.view = await r.json(); } catch { /* server restarting */ }
    render();
  }

  main.addEventListener("click", async (e) => {
    if (e.target.closest(".f-go")) {
      F.view.running = true; render();
      await fetch("/api/focus/now", { method: "POST" }).catch(() => {});
      return;
    }
    if (e.target.closest(".f-more")) { F.showAll = !F.showAll; return render(); }
    const card = e.target.closest(".f-thread");
    if (!card) return;
    if (e.target.closest("[data-agent]")) {
      const t = F.view.threads.find((x) => x.id === card.dataset.id);
      let r = t.agent ? { id: t.agent } : null;
      if (!r) {
        const res = await fetch("/api/focus/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: t.id, engine: window.agents?.engine() }) });
        if (!res.ok) return window.flash?.("COULDN'T START THE AGENT");
        r = await res.json();
        t.agent = r.id;
        window.flash?.("AGENT STARTED: WORKING THE THREAD");
      }
      showTab("agents");
      window.agents?.open(r.id, r.slug ? r : null);
      return;
    }
    const b = e.target.closest("[data-op]");
    if (b) {
      const r = await fetch("/api/focus/act", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: card.dataset.id, op: b.dataset.op }) });
      if (r.ok) F.view = await r.json();
      return render();
    }
    if (getSelection().toString()) return; // selecting text shouldn't toggle the card
    F.open.has(card.dataset.id) ? F.open.delete(card.dataset.id) : F.open.add(card.dataset.id);
    render();
  });

  // Meetings go past and the NOW line ages, so re-render each minute while the tab is showing.
  setInterval(() => { if (document.getElementById("tab-focus").classList.contains("on")) render(); }, 60_000);

  window.focusTab = { refresh, update(v) { F.view = v; render(); } };
  refresh();
})();
