// Theme switch: phosphor (green CRT), synthwave and dracula. Loaded in <head> so the saved theme
// applies before first paint. Colours live in style.css as tokens; the canvas globe and the agent
// terminals listen for "atlas:theme" and repaint.
(function () {
  const THEMES = ["phosphor", "synthwave", "dracula"];
  const root = document.documentElement;
  let current = "phosphor";
  try { current = localStorage.getItem("atlas.theme") || current; } catch { /* private mode */ }
  if (!THEMES.includes(current)) current = "phosphor";

  function set(name) {
    current = THEMES.includes(name) ? name : "phosphor";
    root.dataset.theme = current;
    try { localStorage.setItem("atlas.theme", current); } catch { /* private mode */ }
    const btn = document.getElementById("theme-btn");
    if (btn) btn.textContent = `◐ ${current.toUpperCase()}`;
    dispatchEvent(new CustomEvent("atlas:theme", { detail: current }));
  }

  root.dataset.theme = current;
  window.theme = {
    list: THEMES,
    get current() { return current; },
    set,
    next() { set(THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]); },
    // a token's value, e.g. theme.token("--ph-rgb"), for code that draws on a canvas
    token: (name) => getComputedStyle(root).getPropertyValue(name).trim(),
  };
  addEventListener("DOMContentLoaded", () => {
    const btn = document.getElementById("theme-btn");
    if (!btn) return;
    btn.textContent = `◐ ${current.toUpperCase()}`;
    btn.addEventListener("click", () => window.theme.next());
  });
})();
