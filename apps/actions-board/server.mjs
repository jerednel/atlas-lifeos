// Actions board: a small dependency-free server for Actions/actions.json.
//   GET    /api/actions        whole store
//   POST   /api/actions        quick capture { title, notes? } -> Inbox
//   POST   /api/actions/bulk   { ids, gtd } move many at once (inbox tidy)
//   PATCH  /api/actions/:id    board edits (list moves, notes, due, context, waiting_on, suggestion accept/dismiss)
//   GET    /api/events         server-sent events; fires when the file changes (e.g. the job just ran)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { read, update, makeAction, applyUserPatch, storePath } from "./lib/store.mjs";

const PORT = Number(process.env.PORT || 4747);
const PUBLIC = path.join(import.meta.dirname, "public");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };
const clients = new Set();

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

function serveStatic(req, res) {
  const rel = req.url === "/" ? "index.html" : decodeURIComponent(req.url.split("?")[0]).slice(1);
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return send(res, 404, { error: "not found" });
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const [, api, resource, id] = url.pathname.split("/");
  if (api !== "api") return serveStatic(req, res);

  if (resource === "events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write("retry: 3000\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  if (resource !== "actions") return send(res, 404, { error: "not found" });

  if (req.method === "GET") return send(res, 200, read());

  if (req.method === "POST" && id === "bulk") {
    const { ids = [], gtd } = await body(req);
    const moved = update((store) => {
      const set = new Set(ids);
      const hits = store.actions.filter((a) => set.has(a.id));
      hits.forEach((a) => applyUserPatch(a, { gtd }));
      return hits.length;
    });
    return send(res, 200, { moved });
  }

  if (req.method === "POST" && !id) {
    const input = await body(req);
    const action = update((store) => {
      const a = makeAction({ title: input.title, notes: input.notes, mine: true, origin: "captured", gtd: input.gtd });
      a.id = `${a.id}_${Date.now().toString(36)}`; // captures can repeat a title on purpose
      store.actions.push(a);
      return a;
    });
    return send(res, 201, action);
  }

  if (req.method === "PATCH" && id) {
    const patch = await body(req);
    const action = update((store) => {
      const a = store.actions.find((x) => x.id === id);
      return a && applyUserPatch(a, patch);
    });
    return action ? send(res, 200, action) : send(res, 404, { error: `no action ${id}` });
  }

  send(res, 405, { error: "method not allowed" });
}

http
  .createServer((req, res) =>
    handle(req, res).catch((err) => send(res, 400, { error: err.message })),
  )
  .listen(PORT, () => console.log(`actions board on http://localhost:${PORT} (store: ${storePath()})`));

// Polling, not fs.watch: change events don't cross Docker bind mounts reliably on macOS.
fs.watchFile(storePath(), { interval: 1500 }, () => {
  for (const res of clients) res.write(`event: changed\ndata: ${Date.now()}\n\n`);
});
