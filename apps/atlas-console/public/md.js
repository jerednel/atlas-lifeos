// Tiny Markdown renderer for Atlas replies and job reports: headings, lists, code, tables,
// bold/italic, links. Escapes HTML first, so nothing in a report can inject markup.
window.md = (function () {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<span title="$2"><u>$1</u></span>'); // local file links: show, don't navigate
  }

  const row = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

  return function render(src = "") {
    const lines = src.replace(/\r/g, "").split("\n");
    const out = [];
    let list = null; // "ul" | "ol"
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^```/.test(line)) {
        closeList();
        const code = [];
        while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
        out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-+/.test(lines[i + 1] || "")) {
        closeList();
        const head = row(line).map((c) => `<th>${inline(c)}</th>`).join("");
        const body = [];
        i++;
        while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) body.push(`<tr>${row(lines[++i]).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`);
        out.push(`<table><tr>${head}</tr>${body.join("")}</table>`);
      } else if (/^#{1,4}\s/.test(line)) {
        closeList();
        const n = line.match(/^#+/)[0].length;
        out.push(`<h${n}>${inline(line.replace(/^#+\s*/, ""))}</h${n}>`);
      } else if (/^\s*[-*]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        const kind = /^\s*\d/.test(line) ? "ol" : "ul";
        if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
        out.push(`<li>${inline(line.replace(/^\s*([-*]|\d+[.)])\s+/, ""))}</li>`);
      } else if (!line.trim()) {
        closeList();
      } else {
        closeList();
        out.push(`<p>${inline(line)}</p>`);
      }
    }
    closeList();
    return out.join("");
  };
})();
