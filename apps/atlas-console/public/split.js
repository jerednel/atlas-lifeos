// Draggable pane splitters. Each one sets a width variable on its grid container (style.css
// reads it in grid-template-columns) and remembers it in localStorage. Double-click resets.
(function () {
  const SPLITS = [
    // key, grid container, the pane that owns the handle, which edge of it, the CSS variable, min/max px
    { key: "aside", box: "main", pane: "aside", edge: "left", prop: "--aside-w", min: 220, max: 640 },
    { key: "today", box: ".notes-body", pane: "#today", edge: "left", prop: "--today-w", min: 240, max: 900 },
    { key: "focus", box: ".focus-body", pane: "#focus-side", edge: "left", prop: "--focus-w", min: 240, max: 640 },
    { key: "worklog", box: ".comms-body", pane: "#worklog", edge: "left", prop: "--worklog-w", min: 240, max: 760 },
    { key: "agents", box: ".agents-body", pane: ".agent-side", edge: "right", prop: "--side-w", min: 170, max: 560 },
  ];
  const store = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } };
  const load = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  for (const s of SPLITS) {
    const box = document.querySelector(s.box), pane = document.querySelector(s.pane);
    if (!box || !pane) continue;
    const saved = load(`atlas.split.${s.key}`);
    if (saved) box.style.setProperty(s.prop, `${saved}px`);

    // The handle lives in the container (panes like #today re-render their contents) and
    // follows the pane's edge as things resize.
    const h = document.createElement("div");
    h.className = "splitter";
    h.title = "Drag to resize · double-click to reset";
    box.append(h);
    const place = () => {
      const x = pane.offsetLeft + (s.edge === "right" ? pane.offsetWidth : 0);
      h.style.left = `${x - 4}px`;
      h.hidden = !pane.offsetWidth || getComputedStyle(box).gridTemplateColumns.split(" ").length < 2;
    };
    new ResizeObserver(place).observe(box);
    new ResizeObserver(place).observe(pane);

    h.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      document.body.classList.add("resizing");
      const start = e.clientX, w0 = pane.getBoundingClientRect().width;
      // Keep at least 300px for the other side.
      const max = Math.min(s.max, box.getBoundingClientRect().width - 300);
      const move = (ev) => {
        const dx = ev.clientX - start;
        const w = Math.round(Math.max(s.min, Math.min(max, s.edge === "left" ? w0 - dx : w0 + dx)));
        box.style.setProperty(s.prop, `${w}px`);
        store(`atlas.split.${s.key}`, w);
      };
      const up = () => {
        h.removeEventListener("pointermove", move);
        document.body.classList.remove("resizing");
      };
      h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", up, { once: true });
      h.addEventListener("pointercancel", up, { once: true });
    });
    h.addEventListener("dblclick", () => { box.style.removeProperty(s.prop); store(`atlas.split.${s.key}`, null); });
  }
})();
