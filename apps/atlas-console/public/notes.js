// NOTES tab: a Logseq-style daily note with Obsidian-style live preview, saved to Daily/YYYY-MM-DD.md.
// Markdown renders as you type: headings grow, bold and italics show, list dashes become bullets,
// [ ] becomes a checkbox you can click, and the syntax marks only appear on the line you're editing.
import { EditorState, EditorSelection, RangeSetBuilder } from "@codemirror/state";
import { EditorView, ViewPlugin, Decoration, WidgetType, keymap, placeholder, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxTree, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { markdown, markdownLanguage, markdownKeymap } from "@codemirror/lang-markdown";
import { tags as t } from "@lezer/highlight";

const $ = (s) => document.querySelector(s);
const AUTOSAVE_MS = 500;   // save this long after the last keystroke
const POLL_MS = 5000;      // pick up edits made in Obsidian while the note is open

/* ---------------- Live preview ---------------- */

// Marks that hide unless the cursor is on their line, like Obsidian's live preview.
const HIDE = new Set(["HeaderMark", "EmphasisMark", "CodeMark", "StrikethroughMark", "LinkMark", "URL", "QuoteMark"]);
const HEADING_LINE = { ATXHeading1: "cm-h1", ATXHeading2: "cm-h2", ATXHeading3: "cm-h3", ATXHeading4: "cm-h4" };

class Bullet extends WidgetType {
  toDOM() { const s = document.createElement("span"); s.className = "cm-bullet"; s.textContent = "•"; return s; }
  eq() { return true; }
}

class Checkbox extends WidgetType {
  constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
  eq(o) { return o.checked === this.checked && o.pos === this.pos; }
  toDOM(view) {
    const box = document.createElement("span");
    box.className = `cm-task ${this.checked ? "done" : ""}`;
    box.textContent = this.checked ? "[■]" : "[ ]";
    box.onmousedown = (e) => { // click toggles [ ] <-> [x] in the text itself
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? " " : "x" } });
    };
    return box;
  }
  ignoreEvent() { return false; }
}

function decorate(view) {
  const { state } = view;
  const active = new Set();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number, b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) active.add(n);
  }
  const marks = [];
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter(node) {
        const line = state.doc.lineAt(node.from);
        const onActive = active.has(line.number);
        if (HEADING_LINE[node.name]) marks.push(Decoration.line({ class: HEADING_LINE[node.name] }).range(line.from));
        if (node.name === "Blockquote") marks.push(Decoration.line({ class: "cm-quote" }).range(line.from));
        if (node.name === "TaskMarker") {
          const checked = /x/i.test(state.sliceDoc(node.from, node.to));
          marks.push(Decoration.replace({ widget: new Checkbox(checked, node.from) }).range(node.from, node.to));
          if (checked) marks.push(Decoration.line({ class: "cm-done" }).range(line.from));
          return;
        }
        if (onActive) return;
        if (node.name === "ListMark" && /^[-*+]$/.test(state.sliceDoc(node.from, node.to))) {
          // a task's dash disappears entirely; a plain list dash becomes a bullet
          const isTask = /^\s*[-*+]\s+\[[ xX]\]/.test(line.text);
          marks.push((isTask ? Decoration.replace({}) : Decoration.replace({ widget: new Bullet() })).range(node.from, node.to));
        } else if (HIDE.has(node.name)) {
          // HeaderMark also swallows the space after it, so the heading text sits flush left
          const end = node.name === "HeaderMark" && state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          if (end > node.from) marks.push(Decoration.replace({}).range(node.from, end));
        }
      },
    });
  }
  marks.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
  const builder = new RangeSetBuilder();
  for (const m of marks) builder.add(m.from, m.to, m.value);
  return builder.finish();
}

const livePreview = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = decorate(view); }
  update(u) { if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = decorate(u.view); }
}, { decorations: (v) => v.decorations });

const phosphor = HighlightStyle.define([
  { tag: t.strong, fontWeight: "bold", color: "var(--ph-hi)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through", opacity: ".6" },
  { tag: t.link, textDecoration: "underline", color: "var(--ph-hi)" },
  { tag: t.url, color: "var(--ph-mid)" },
  { tag: t.monospace, background: "var(--ph-faint)", color: "var(--ph-hi)" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--ph-mid)" },
  { tag: t.quote, fontStyle: "italic", color: "var(--ph-mid)" },
]);

// ⌘B / ⌘I wrap the selection (or the word at the cursor) in ** or *.
function wrap(mark) {
  return (view) => {
    view.dispatch(view.state.changeByRange((r) => {
      const range = r.empty ? view.state.wordAt(r.head) || r : r;
      const text = view.state.sliceDoc(range.from, range.to);
      return {
        changes: { from: range.from, to: range.to, insert: `${mark}${text}${mark}` },
        range: EditorSelection.range(range.from + mark.length, range.to + mark.length),
      };
    }));
    return true;
  };
}

/* ---------------- State and saving ---------------- */

const N = { path: null, date: null, mtime: 0, saved: "", view: null, timer: null, saving: false }; // date is set only for daily notes
const dailyPath = (date) => `Daily/${date}.md`;

function setStatus(text, warn = false) {
  const el = $("#note-status");
  el.textContent = text;
  el.classList.toggle("warn", warn);
}

function label(date) {
  const d = new Date(`${date}T12:00:00`);
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" }).toUpperCase();
}

function shift(date, days) {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA"); // YYYY-MM-DD in local time
}

const todayStr = () => new Date().toLocaleDateString("en-CA");
const dirty = () => N.view && N.view.state.doc.toString() !== N.saved;

async function save() {
  clearTimeout(N.timer);
  if (!dirty() || N.saving) return;
  N.saving = true;
  const text = N.view.state.doc.toString();
  setStatus("SAVING…");
  try {
    const r = await fetch("/api/notes/file", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: N.path, text, baseMtime: N.mtime }),
    }).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    if (r.conflict) {
      // Someone else (Obsidian, a job) saved first: keep their version, but don't lose ours.
      load(r, `CHANGED ELSEWHERE · YOUR TEXT IS ON THE CLIPBOARD`);
      navigator.clipboard?.writeText(text).catch(() => {});
      return;
    }
    const wasNew = !N.mtime;
    N.mtime = r.mtime;
    N.saved = text;
    setStatus(`SAVED ${new Date().toLocaleTimeString("en-US", { hour12: false })} · ${N.path}`);
    if (wasNew) loadTree(); // a new daily note now exists on disk
  } catch (err) {
    setStatus(`NOT SAVED · ${err.message.toUpperCase()}`, true);
  } finally {
    N.saving = false;
    if (dirty()) N.timer = setTimeout(save, AUTOSAVE_MS); // typed during the save
  }
}

function load(note, status) {
  N.path = note.path;
  N.date = note.path.startsWith("Daily/") ? note.path.slice(6, 16) : null;
  N.mtime = note.mtime;
  N.saved = note.text;
  N.view.setState(makeState(note.text));
  const daily = !!N.date;
  for (const id of ["#note-prev", "#note-next", "#note-today"]) $(id).hidden = !daily; // day navigation only makes sense for daily notes
  $("#note-date").textContent = daily ? label(N.date) : note.path.replace(/\.md$/, "").split("/").join(" / ").toUpperCase();
  $("#note-today").classList.toggle("on", N.date === todayStr());
  setStatus(status || (note.exists ? note.path : `NEW NOTE · SAVES TO ${note.path}`));
  T.sel = note.path;
  renderTree();
}

/**
 * Opens a note by path, saving the current one first.
 *
 * Args:
 *   notePath: Path relative to lifeos (Daily/... or Notes/...).
 */
async function openPath(notePath) {
  await save(); // never drop unsaved text when switching notes
  const note = await fetch(`/api/notes/file?path=${encodeURIComponent(notePath)}`).then((r) => r.json());
  if (note.error) return setStatus(`CAN'T OPEN · ${note.error.toUpperCase()}`, true);
  load(note);
  N.view.focus();
}

const open = (date = todayStr()) => openPath(dailyPath(date));

async function poll() {
  if (!N.view || dirty() || N.saving || !$("#tab-notes").classList.contains("on")) return;
  const note = await fetch(`/api/notes/file?path=${encodeURIComponent(N.path)}`).then((r) => r.json()).catch(() => null);
  if (note && !note.error && Math.abs(note.mtime - N.mtime) > 1 && !dirty()) {
    const head = Math.min(N.view.state.selection.main.head, note.text.length);
    load(note, "UPDATED FROM DISK");
    N.view.dispatch({ selection: { anchor: head } });
  }
  loadTree(); // folders and notes made in Obsidian or by a job
}

function makeState(doc) {
  return EditorState.create({
    doc,
    extensions: [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage }), // GitHub flavour: tasks, strikethrough, tables
      syntaxHighlighting(phosphor),
      livePreview,
      placeholder("Start typing. - for a bullet, - [ ] for an action item, # for a heading."),
      keymap.of([
        { key: "Mod-s", run: () => { save(); return true; } },
        { key: "Mod-b", run: wrap("**") },
        { key: "Mod-i", run: wrap("*") },
        ...markdownKeymap, // Enter continues lists and tasks
        indentWithTab,
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        setStatus("EDITING…");
        clearTimeout(N.timer);
        N.timer = setTimeout(save, AUTOSAVE_MS);
      }),
    ],
  });
}


/* ---------------- File tree ---------------- */

// Daily/ (every daily note, today's included even before it exists) and Notes/ (folders and evergreen notes).
// Folders expand and collapse; what is collapsed is remembered in this browser.
const T = { data: null, sel: null, collapsed: new Set(), json: "" };
try { T.collapsed = new Set(JSON.parse(localStorage.getItem("notes-collapsed") || "[]")); } catch { /* no storage */ }
const saveCollapsed = () => { try { localStorage.setItem("notes-collapsed", JSON.stringify([...T.collapsed])); } catch { /* no storage */ } };
const escHtml = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function loadTree() {
  try {
    const d = await fetch("/api/notes/tree").then((r) => r.json());
    const json = JSON.stringify(d);
    if (json === T.json) return;
    T.json = json; T.data = d;
    renderTree();
  } catch { /* console restarting: keep what we have */ }
}

function nodeHtml(n, depth) {
  const pad = `style="padding-left:${8 + depth * 14}px"`;
  if (n.type === "file") return `<div class="tn file ${n.path === T.sel ? "on" : ""}" role="treeitem" data-path="${escHtml(n.path)}" ${pad}><span class="tg">·</span>${escHtml(n.name)}</div>`;
  const open = !T.collapsed.has(n.path);
  return `<div class="tn dir ${n.path === T.sel ? "on" : ""}" role="treeitem" aria-expanded="${open}" data-dir="${escHtml(n.path)}" ${pad}><span class="tg">${open ? "▾" : "▸"}</span>${escHtml(n.name)}</div>`
    + (open ? n.children.map((c) => nodeHtml(c, depth + 1)).join("") || `<div class="tn empty" style="padding-left:${8 + (depth + 1) * 14}px">empty</div>` : "");
}

function renderTree() {
  const d = T.data;
  if (!d) return;
  const daily = d.daily.some((x) => x.name === d.today) ? d.daily : [{ name: d.today, path: dailyPath(d.today) }, ...d.daily];
  const roots = [
    { type: "dir", name: "Daily", path: "Daily", children: daily.map((x) => ({ type: "file", name: x.name + (x.name === d.today ? " (today)" : ""), path: x.path })) },
    { type: "dir", name: "Notes", path: "Notes", children: d.notes },
  ];
  $("#note-tree").innerHTML = roots.map((r) => nodeHtml(r, 0)).join("");
}

/** The Notes/ folder a new note or folder would go in: the selected folder, or the selected note's folder. */
function targetDir() {
  const sel = T.sel || "";
  if (!sel.startsWith("Notes")) return "Notes";
  return sel.endsWith(".md") ? sel.slice(0, sel.lastIndexOf("/")) : sel;
}

let creating = null; // "note" | "folder" while the name box is open

function askName(kind) {
  creating = kind;
  const dir = targetDir();
  $("#tree-form-label").textContent = `NEW ${kind.toUpperCase()} IN ${dir}/`;
  $("#tree-form-err").textContent = "";
  $("#tree-form").hidden = false;
  $("#tree-name").value = "";
  $("#tree-name").focus();
}

function closeName() { creating = null; $("#tree-form").hidden = true; }

async function createItem() {
  const name = $("#tree-name").value.trim();
  if (!name) return;
  const dir = targetDir();
  const r = await fetch(creating === "note" ? "/api/notes/new" : "/api/notes/folder", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dir, name }),
  }).then((x) => x.json()).catch(() => ({ error: "console not reachable" }));
  if (r.error) { $("#tree-form-err").textContent = r.error; return; }
  const kind = creating;
  closeName();
  T.collapsed.delete(dir); saveCollapsed(); // make sure the new item is visible
  T.json = "";
  await loadTree();
  if (kind === "note") await openPath(r.path);
  else { T.sel = r.path; renderTree(); }
}

$("#tree-new-note").addEventListener("click", () => askName("note"));
$("#tree-new-folder").addEventListener("click", () => askName("folder"));
$("#tree-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") createItem();
  else if (e.key === "Escape") closeName();
});
$("#note-tree").addEventListener("click", (e) => {
  const row = e.target.closest(".tn");
  if (!row) return;
  if (row.dataset.path) return openPath(row.dataset.path);
  if (row.dataset.dir) {
    const p = row.dataset.dir;
    T.collapsed.has(p) ? T.collapsed.delete(p) : T.collapsed.add(p);
    saveCollapsed();
    T.sel = p;
    renderTree();
  }
});
loadTree();

/* ---------------- Wiring ---------------- */

N.view = new EditorView({ state: makeState(""), parent: $("#note-editor") });
$("#note-prev").addEventListener("click", () => N.date && open(shift(N.date, -1)));
$("#note-next").addEventListener("click", () => N.date && open(shift(N.date, 1)));
$("#note-today").addEventListener("click", () => open(todayStr()));
addEventListener("beforeunload", () => { if (dirty()) save(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
setInterval(poll, POLL_MS);
// Roll over to the new day's note at midnight if today's was open and saved.
setInterval(() => { if (N.date && N.date !== todayStr() && N.date === shift(todayStr(), -1) && !dirty()) open(todayStr()); }, 60000);

// Appends text to today's note (opening it first if another day is showing); autosave takes it from there.
async function insert(text) {
  if (N.date !== todayStr()) await open(todayStr());
  const doc = N.view.state.doc.toString();
  const sep = !doc ? "" : doc.endsWith("\n\n") ? "" : doc.endsWith("\n") ? "\n" : "\n\n";
  const at = doc.length;
  N.view.dispatch({ changes: { from: at, insert: sep + text + "\n" }, selection: { anchor: at + sep.length + text.length + 1 }, scrollIntoView: true });
}

window.notes = {
  open: (date) => (N.date && !date ? N.view.focus() : open(date)),
  save,
  insert,
};
open(todayStr());
