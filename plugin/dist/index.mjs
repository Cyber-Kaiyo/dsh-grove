import {createRequire} from 'node:module'; const require = createRequire(import.meta.url);

// src/index.ts
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join as join2 } from "node:path";

// src/store.ts
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

// src/graph.ts
var labels = {
  skill: "Skill",
  note: "\u77E5\u8BC6",
  task: "\u5DE5\u4F5C",
  snapshot: "\u5FEB\u7167",
  result: "\u6210\u679C"
};
var newGraph = () => ({ rev: 0, nodes: [] });
function getNode(graph, id) {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) throw Error("\u8282\u70B9\u4E0D\u5B58\u5728\uFF0C\u8BF7\u5237\u65B0\u753B\u5E03");
  return node;
}
function checkParents(graph, id, parents) {
  const index = new Map(graph.nodes.map((n) => [n.id, n]));
  const seen = /* @__PURE__ */ new Set();
  function visit(from) {
    if (from === id) throw Error("\u8FD9\u6761\u8FDE\u7EBF\u4F1A\u5F62\u6210\u5FAA\u73AF");
    if (seen.has(from)) return;
    const parent = index.get(from);
    if (!parent) throw Error("\u627E\u4E0D\u5230\u4E0A\u6E38\u8282\u70B9");
    seen.add(from);
    parent.parents.forEach((e) => visit(e.from));
  }
  if (!Array.isArray(parents) || parents.length > 64 || new Set(parents.map((e) => e.from)).size !== parents.length)
    throw Error("\u4E0A\u6E38\u91CD\u590D\u6216\u8D85\u8FC7 64 \u4E2A");
  for (const e of parents) {
    if (!["full", "summary", "off"].includes(e.mode)) throw Error("\u65E0\u6548\u7EE7\u627F\u65B9\u5F0F");
    visit(e.from);
  }
}
function partOf(node) {
  const { id, version, kind, title, summary, text, files } = node;
  return { id, version, kind, title, summary, text, files };
}
function collect(graph, id, includeTask = true) {
  const index = new Map(graph.nodes.map((n) => [n.id, n]));
  const parts = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set();
  function add(part, short) {
    const key = part.id + "@" + part.version;
    const before = parts.get(key);
    if (before && (!before.abbreviated || short || part.abbreviated)) return;
    if (short && !part.summary.trim()) throw Error(`\u300C${part.title}\u300D\u7F3A\u5C11\u6458\u8981\uFF0C\u8BF7\u586B\u5199\u6458\u8981\u6216\u4F7F\u7528\u5168\u6587`);
    parts.set(key, short ? { ...part, text: part.summary, abbreviated: true } : part);
  }
  function walk(key, mode) {
    if (mode === "off" || seen.has(key + mode)) return;
    seen.add(key + mode);
    const node = index.get(key);
    if (!node) throw Error("\u4E0A\u6E38\u5DF2\u4E22\u5931");
    if (mode !== "summary") {
      if (node.frozen) for (const p of node.frozen) add(p, false);
      else for (const e of node.parents) walk(e.from, e.mode);
    }
    if (node.kind !== "task" || includeTask && key === id || mode === "summary")
      add(partOf(node), mode === "summary");
    else if (node.files.length) add({ ...partOf(node), text: "", summary: "" }, false);
  }
  walk(id, "full");
  return [...parts.values()];
}
function positionFor(graph, parents) {
  const base = parents.map((p) => getNode(graph, p.from)).sort((a, b) => b.y - a.y)[0];
  let x = base?.x ?? 0;
  const y = base ? base.y + 150 : 0;
  while (graph.nodes.some((n) => Math.abs(n.x - x) < 245 && Math.abs(n.y - y) < 135)) x += 264;
  return { x, y };
}

// src/store.ts
var runFile = promisify(execFile);
function validPath(name) {
  if (typeof name !== "string" || name.length > 1024 || isAbsolute(name) || name.includes("\0") || name.split("/").some((p) => !p || [".", "..", ".git", ".key", ".env"].includes(p) || p.startsWith(".env.")))
    throw Error("\u8BF7\u586B\u5199\u9879\u76EE\u5185\u7684\u666E\u901A\u6587\u4EF6\u76F8\u5BF9\u8DEF\u5F84");
}
async function fingerprint(root, path) {
  validPath(path);
  const file = resolve(root, path);
  try {
    const target = await realpath(file);
    if (target !== file || relative(root, target).startsWith("../")) throw Error("\u4E0D\u80FD\u8DDF\u8E2A\u7B26\u53F7\u94FE\u63A5");
    const st = await lstat(target);
    if (!st.isFile() || st.size > 8 * 1024 * 1024) throw Error("\u8BF7\u9009\u62E9\u4E0D\u8D85\u8FC7 8 MiB \u7684\u666E\u901A\u6587\u4EF6");
    return createHash("sha256").update(await readFile(target)).digest("hex");
  } catch (err) {
    if (err.code === "ENOENT") return "missing";
    throw err;
  }
}
async function inspectGraph(ws, graph) {
  const head = await runFile("git", ["-C", ws.path, "rev-parse", "--short", "HEAD"], { timeout: 2500 }).then((x) => x.stdout.trim()).catch(() => "");
  const changes = {};
  const root = await realpath(ws.path).catch(() => ws.path);
  const current = /* @__PURE__ */ new Map();
  for (const n of graph.nodes) {
    const stale = /* @__PURE__ */ new Set();
    for (const p of [n, ...collect(graph, n.id)])
      for (const f of p.files) {
        if (!current.has(f.path))
          current.set(f.path, await fingerprint(root, f.path).catch(() => "unreadable"));
        if (current.get(f.path) !== f.hash) stale.add(f.path);
      }
    if (stale.size) changes[n.id] = [...stale];
  }
  return { graph, head, changes };
}
function point(p) {
  if (!p || ![p.x, p.y].every((v) => Number.isFinite(v) && Math.abs(v) < 1e6))
    throw Error("\u8282\u70B9\u4F4D\u7F6E\u65E0\u6548");
  return { x: Math.round(p.x), y: Math.round(p.y) };
}
function field(value, limit) {
  if (typeof value !== "string" || value.length > limit)
    throw Error(`\u5B57\u6BB5\u683C\u5F0F\u9519\u8BEF\u6216\u8D85\u8FC7 ${limit} \u4E2A\u5B57\u7B26`);
  return value.trim();
}
async function writeNode(ws, graph, input, old, position, recheck = false) {
  if (old?.kind === "snapshot") throw Error("\u5FEB\u7167\u5DF2\u9501\u5B9A\uFF0C\u8BF7\u53E6\u5B58\u65B0\u7248\u672C");
  const { kind, parents } = input;
  if (!Object.hasOwn(labels, kind) || old && old.kind !== kind) throw Error("\u8282\u70B9\u7C7B\u578B\u65E0\u6548");
  const id = old?.id ?? randomUUID();
  checkParents(graph, id, parents);
  const title = field(input.title, 100), text = field(input.text, 131072), summary = field(input.summary, 8192);
  if (!title || /[\r\n]/.test(title) || !text && kind !== "task")
    throw Error("\u8BF7\u586B\u5199\u5355\u884C\u6807\u9898\u548C\u8282\u70B9\u5185\u5BB9");
  if (!Array.isArray(input.paths) || input.paths.length > 100) throw Error("\u6BCF\u4E2A\u8282\u70B9\u6700\u591A\u8DDF\u8E2A 100 \u4E2A\u6587\u4EF6");
  const files = [];
  if (input.paths.length) {
    const root = await realpath(ws.path);
    for (const path of new Set(input.paths)) {
      const prior = old?.files.find((f) => f.path === path);
      const hash = prior && !recheck ? prior.hash : await fingerprint(root, path);
      if (hash === "missing") throw Error(`\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${path}`);
      files.push({ path, hash });
    }
  }
  const node = {
    id,
    title,
    text,
    summary,
    kind,
    files,
    version: (old?.version ?? 0) + 1,
    parents: parents.map(({ from, mode }) => ({ from, mode })),
    created: old?.created ?? Date.now(),
    runs: old?.runs ?? [],
    ...point(old ?? position ?? positionFor(graph, parents))
  };
  if (kind === "skill" && input.skillHeader) node.skillHeader = field(input.skillHeader, 16384);
  if (old) graph.nodes[graph.nodes.indexOf(old)] = node;
  else graph.nodes.push(node);
  if (kind === "snapshot") {
    if (input.previous) {
      const prev = getNode(graph, input.previous);
      if (prev.kind !== "snapshot" || prev.id === id) throw Error("\u65E0\u6548\u7684\u5386\u53F2\u7248\u672C");
      node.previous = prev.id;
      node.version = prev.version + 1;
    }
    node.frozen = collect(graph, id).filter((p) => p.id !== id);
  }
  for (const n of graph.nodes) collect(graph, n.id);
}
var Store = class {
  db;
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS grove_v1 (project TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL) STRICT;`);
  }
  read(ws) {
    const row = this.db.prepare("SELECT data FROM grove_v1 WHERE project=?").get(ws.path);
    return row ? JSON.parse(String(row.data)) : newGraph();
  }
  async change(ws, rev, a) {
    const graph = this.read(ws);
    const conflict = "\u753B\u5E03\u5DF2\u88AB\u5176\u4ED6\u7A97\u53E3\u4FEE\u6539\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5";
    if (rev !== graph.rev) throw Error(conflict);
    switch (a.type) {
      case "create":
        if (graph.nodes.length >= 500) throw Error("\u6BCF\u4E2A\u5DE5\u4F5C\u533A\u6700\u591A 500 \u4E2A\u8282\u70B9");
        await writeNode(ws, graph, a.input, void 0, a.position);
        break;
      case "edit":
        await writeNode(ws, graph, a.input, getNode(graph, a.id), void 0, a.recheck);
        break;
      case "delete": {
        getNode(graph, a.id);
        if (graph.nodes.some((n) => n.previous === a.id || n.parents.some((e) => e.from === a.id)))
          throw Error("\u8FD9\u4E2A\u8282\u70B9\u4ECD\u88AB\u5F15\u7528\uFF0C\u8BF7\u5148\u79FB\u9664\u4E0B\u6E38\u5F15\u7528");
        graph.nodes = graph.nodes.filter((n) => n.id !== a.id);
        break;
      }
      case "move":
        for (const [id, p] of Object.entries(a.positions)) Object.assign(getNode(graph, id), point(p));
        break;
      case "run": {
        if (!ws.sessionIds.includes(a.session)) throw Error("\u8BE5\u4F1A\u8BDD\u4E0D\u5C5E\u4E8E\u5F53\u524D\u5DE5\u4F5C\u533A");
        const node = getNode(graph, a.id);
        node.runs = [
          { session: a.session, time: Date.now(), digest: field(a.digest, 64) },
          ...node.runs.filter((r) => r.session !== a.session)
        ].slice(0, 100);
        break;
      }
      default:
        throw Error("\u4E0D\u652F\u6301\u7684\u64CD\u4F5C");
    }
    graph.rev++;
    const data = JSON.stringify(graph);
    if (Buffer.byteLength(data) > 16 * 1024 * 1024)
      throw Error("\u5F53\u524D\u753B\u5E03\u8D85\u8FC7 16 MiB\uFF0C\u8BF7\u7CBE\u7B80\u77E5\u8BC6\u6216\u62C6\u5206\u5DE5\u4F5C\u533A");
    const updated = rev === 0 ? this.db.prepare("INSERT OR IGNORE INTO grove_v1 VALUES(?,?,?)").run(ws.path, graph.rev, data) : this.db.prepare("UPDATE grove_v1 SET rev=?,data=? WHERE project=? AND rev=?").run(graph.rev, data, ws.path, rev);
    if (!updated.changes) throw Error(conflict);
    return graph;
  }
  close() {
    this.db.close();
  }
};

// src/index.ts
function visibleReplies(events) {
  return events.filter((e) => e.type === "assistant/message").flatMap((e) => {
    const content = e.data.message?.content;
    if (!Array.isArray(content)) return [];
    const text = content.filter((p) => p.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n").trim();
    return text ? [{ seq: e.seq, text }] : [];
  }).slice(-20).reverse();
}
async function replies(ctx, ws, id) {
  if (!ws.sessionIds.includes(id)) throw Error("\u53EA\u80FD\u5F15\u7528\u672C\u5DE5\u4F5C\u533A\u4E2D\u7684\u4F1A\u8BDD");
  const live = ctx.sessions.get(id);
  if (live) return visibleReplies(await live.readEvents());
  const stored = await ctx.sessionPersistence.open(id, "read");
  try {
    return visibleReplies((await stored.read()).events);
  } finally {
    await stored.close();
  }
}
var inject = ["connection", "workspaceRegistry", "sessions", "sessionPersistence"];
function apply(ctx) {
  const dir = join2(
    process.env.DSH_PROFILE_DIR || join2(process.env.DSH_HOME || join2(homedir(), ".dsh"), "profiles", "web"),
    "grove"
  );
  mkdirSync(dir, { recursive: true, mode: 448 });
  ctx.effect(() => {
    const store = new Store(join2(dir, "graph.sqlite"));
    async function dispatch(p) {
      if (p.op === "list")
        return ctx.workspaceRegistry.list().map(({ id, path, title, sessionIds }) => ({ id, path, title, sessionIds }));
      const ws = ctx.workspaceRegistry.get(p.workspace);
      if (!ws) throw Error("\u8BF7\u5148\u5728 DSH \u4FA7\u680F\u6DFB\u52A0\u5DE5\u4F5C\u533A\uFF0C\u518D\u5237\u65B0\u77E5\u8BC6\u6811");
      if (p.op === "replies") return replies(ctx, ws, p.session);
      if (p.op === "read") return inspectGraph(ws, store.read(ws));
      if (p.op === "change") return inspectGraph(ws, await store.change(ws, p.rev, p.action));
      throw Error("\u672A\u77E5\u64CD\u4F5C");
    }
    const dispose = ctx.connection.fetch.register({
      path: "/api/grove/graph",
      methods: ["POST"],
      requestBody: "buffered",
      async fetch(request) {
        const raw = await request.text();
        if (raw.length > 512 * 1024) return new Response("Request too large", { status: 413 });
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return new Response("Bad JSON", { status: 400 });
        }
        if (msg?.type !== "client-request" || msg.method !== "grove/graph" || typeof msg.rpcId !== "string")
          return new Response("Bad request", { status: 400 });
        const reply = (result) => Response.json({ type: "server-response", rpcId: msg.rpcId, result });
        try {
          return reply({ ok: true, value: await dispatch(msg.payload) });
        } catch (e) {
          return reply({
            ok: false,
            error: {
              code: "invalid_args",
              message: e instanceof Error ? e.message : "\u8BF7\u6C42\u5931\u8D25",
              details: {}
            }
          });
        }
      }
    });
    return () => {
      void dispose();
      store.close();
    };
  }, "Grove graph store and web channel");
}
export {
  apply,
  inject,
  visibleReplies
};
