// JXA bridge to the Reminders app. Reads a JSON request from argv[0] and prints a JSON result.
//   { op: "read" }                      -> [{ id, list, name, body, completed, due }]  (due is "YYYY-MM-DD" or null)
//   { op: "apply", ops: [ ... ] }       -> one result per op, in order, each { ok, ... } or { ok: false, error }
// Ops: create { key, list, name, body, due } | update { id, list, name?, body?, due?, completed? }
//      move { id, list, to } | delete { id, list }
// One osascript run handles a whole batch, because each launch costs a few hundred ms.

function ymd(d) {
  if (!d) return null;
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseDay(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Reads one list's reminders. Each property is a separate request, so if the list changes in between (a
// reminder added, moved or deleted, for example by another sync) the arrays would line up with the wrong
// reminders. The ids are read before and after, and the read is repeated until they match.
function readList(l) {
  const rs = l.reminders;
  for (let attempt = 0; ; attempt++) {
    const ids = rs.id(), names = rs.name(), bodies = rs.body(), done = rs.completed(), due = rs.alldayDueDate();
    const again = rs.id();
    const stable = ids.length === again.length && ids.every((x, i) => x === again[i]);
    if (stable || attempt >= 4) {
      const list = l.name();
      return ids.map((id, i) => ({ id, list, name: names[i], body: bodies[i] || "", completed: done[i], due: ymd(due[i]) }));
    }
  }
}

function readAll(app) {
  return app.lists().flatMap(readList);
}

// The named list, created if it doesn't exist yet (the GTD lists may not).
function listNamed(app, name) {
  const found = app.lists.whose({ name })();
  if (found.length) return app.lists.byName(name);
  app.lists.push(app.List({ name }));
  return app.lists.byName(name);
}

function find(app, listName, id) {
  return app.lists.byName(listName).reminders.whose({ id })[0];
}

function applyOp(app, op) {
  if (op.op === "create") {
    const r = app.Reminder({ name: op.name, body: op.body || "" });
    listNamed(app, op.list).reminders.push(r);
    if (op.due) r.alldayDueDate = parseDay(op.due);
    return { ok: true, key: op.key, id: r.id() };
  }
  const r = find(app, op.list, op.id);
  if (op.op === "delete") { app.delete(r); return { ok: true }; }
  if (op.op === "move") { app.move(r, { to: listNamed(app, op.to) }); return { ok: true }; }
  if (op.op === "update") {
    if ("name" in op) r.name = op.name;
    if ("body" in op) r.body = op.body;
    if ("due" in op && !op.due && r.alldayDueDate()) {
      // Reminders won't let a script clear a date, so recreate it without one, keeping its name, notes and
      // done state. It gets a new id; the [atlas:...] marker in the notes re-links it on the next pass.
      const name = "name" in op ? op.name : r.name();
      const body = "body" in op ? op.body : r.body();
      const done = "completed" in op ? op.completed : r.completed();
      app.delete(r);
      const n = app.Reminder({ name, body: body || "" });
      listNamed(app, op.list).reminders.push(n);
      if (done) n.completed = true;
      return { ok: true, id: n.id() };
    }
    if ("due" in op) r.alldayDueDate = parseDay(op.due);
    if ("completed" in op) r.completed = op.completed;
    return { ok: true };
  }
  return { ok: false, error: `unknown op ${op.op}` };
}

function run(argv) {
  const req = JSON.parse(argv[0]);
  const app = Application("Reminders");
  if (req.op === "read") return JSON.stringify(readAll(app));
  return JSON.stringify(req.ops.map((op) => {
    try { return applyOp(app, op); } catch (e) { return { ok: false, error: String(e) }; }
  }));
}
