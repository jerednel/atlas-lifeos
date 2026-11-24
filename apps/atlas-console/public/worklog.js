// WORK LOG pane on COMMS: one day's timeline, newest first, from /api/worklog (the worklog job's
// Screenpipe blocks plus meetings, the work calendar, commits and actions done). On today, the
// rest of the day's meetings sit above a NOW line. WORK | ALL picks whether personal
// blocks show; WORK is the default and the choice is remembered. Refreshes every minute on today.
(function () {
  const el = document.getElementById("worklog");
  const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const localDay = (d = new Date()) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const shift = (date, n) => { const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + n); return localDay(d); };
  const ICON = { block: "▪", meeting: "◆", calendar: "◇", commit: "⎇", done: "✓" };
  const SUB = { meeting: "MEETING", calendar: "CALENDAR", commit: "COMMIT", done: "DONE" };
  let scope = "work";
  try { scope = localStorage.getItem("atlas.worklog.scope") || "work"; } catch { /* private mode */ }
  const W = { date: localDay(), view: null };

  el.innerHTML = `
    <div class="w-head"><h2>WORK LOG</h2>
      <span class="w-scope" role="radiogroup" aria-label="Show">
        <label><input type="radio" name="w-scope" value="work"> WORK</label>
        <label><input type="radio" name="w-scope" value="all"> ALL</label>
      </span></div>
    <div class="w-nav"><button data-nav="-1" title="Previous day">◀</button><span class="w-date"></span>
      <button data-nav="1" title="Next day">▶</button><button class="w-today" data-nav="0">TODAY</button></div>
    <div class="w-list"></div>`;
  el.querySelector(`input[value="${scope}"]`).checked = true;
  const list = el.querySelector(".w-list");

  function row(i) {
    const time = i.end ? `${i.start}–${i.end}` : i.start;
    const sub = [i.upcoming ? "UPCOMING" : SUB[i.kind], i.area, i.ref].filter(Boolean).map(esc).join(" · ");
    return `<div class="w-item ${i.kind} ${i.scope}${i.upcoming ? " upcoming" : ""}"><span class="w-time">${time}</span><span class="w-icon">${ICON[i.kind] || "·"}</span>
      <div><div class="w-text">${esc(i.calendar || i.text)}</div><div class="w-sub">${sub}</div></div></div>`;
  }

  function render() {
    const today = localDay();
    el.querySelector(".w-date").textContent = new Date(`${W.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }).toUpperCase();
    el.querySelector('[data-nav="1"]').disabled = W.date >= today;
    el.querySelector(".w-today").hidden = W.date === today;
    const v = W.view;
    if (!v) { list.innerHTML = `<div class="w-empty">LOADING…</div>`; return; }
    const items = v.items.filter((i) => scope === "all" || i.scope === "work");
    // An hour label each time the hour changes, so a long day scans quickly.
    let hour = null, html = "", nowShown = false;
    const now = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    for (const i of items) {
      if (W.date === today && !i.upcoming && !nowShown) { nowShown = true; hour = null; html += `<div class="w-now">NOW ${now}</div>`; }
      const h = i.start.slice(0, 2);
      if (h !== hour) { hour = h; html += `<div class="w-hour">${h}:00</div>`; }
      html += row(i);
    }
    if (W.date === today && !nowShown && html) html += `<div class="w-now">NOW ${now}</div>`; // everything left is still to come
    const hidden = v.items.length - items.length;
    list.innerHTML = (html || `<div class="w-empty">NOTHING LOGGED${scope === "work" && hidden ? " FOR WORK" : ""} ON THIS DAY.</div>`)
      + `<div class="w-foot">${v.through ? `Screenpipe blocks through ${v.through}.` : "No Screenpipe blocks yet: the worklog job runs hourly at :45."}${hidden ? ` ${hidden} personal hidden.` : ""}</div>`;
  }

  async function refresh() {
    try {
      const r = await fetch(`/api/worklog?date=${W.date}`);
      if (r.ok) W.view = await r.json();
    } catch { /* server restarting; next tick retries */ }
    render();
  }

  el.addEventListener("change", (e) => {
    if (e.target.name !== "w-scope") return;
    scope = e.target.value;
    try { localStorage.setItem("atlas.worklog.scope", scope); } catch { /* private mode */ }
    render();
  });
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-nav]");
    if (!b) return;
    const n = Number(b.dataset.nav);
    W.date = n === 0 ? localDay() : shift(W.date, n);
    W.view = null; render(); refresh();
  });
  setInterval(() => {
    if (document.getElementById("tab-comms").classList.contains("on") && W.date === localDay()) refresh();
  }, 60_000);

  window.worklog = { refresh };
  refresh();
})();
