// src/index.ts
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join as join2 } from "node:path";
import { defineTool, ToolContextUnavailableError } from "@deepseek-ai/dsh-tools";

// src/store.ts
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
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
function finite(value) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e6;
}
function isKind(value) {
  return typeof value === "string" && Object.hasOwn(labels, value);
}
function isMode(value) {
  return value === "full" || value === "summary" || value === "off";
}
function validateGraph(input) {
  const issues = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      graph: newGraph(),
      issues: [{ level: "error", code: "invalid_graph", message: "\u56FE\u6570\u636E\u4E0D\u662F JSON \u5BF9\u8C61\uFF0C\u5DF2\u4F7F\u7528\u7A7A\u56FE\u3002" }]
    };
  }
  const raw = input;
  const rev = Number.isSafeInteger(raw.rev) && Number(raw.rev) >= 0 ? Number(raw.rev) : 0;
  if (raw.rev !== rev)
    issues.push({ level: "warning", code: "invalid_rev", message: "\u56FE\u7248\u672C\u65E0\u6548\uFF0C\u5DF2\u91CD\u7F6E\u4E3A 0\u3002" });
  const nodes = [];
  const ids = /* @__PURE__ */ new Set();
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  if (!Array.isArray(raw.nodes))
    issues.push({ level: "error", code: "invalid_nodes", message: "nodes \u4E0D\u662F\u6570\u7EC4\uFF0C\u5DF2\u4F7F\u7528\u7A7A\u8282\u70B9\u5217\u8868\u3002" });
  for (const candidate of rawNodes) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      issues.push({ level: "warning", code: "invalid_node", message: "\u8DF3\u8FC7\u975E\u5BF9\u8C61\u8282\u70B9\u3002" });
      continue;
    }
    const n = candidate;
    const id = typeof n.id === "string" && n.id.length > 0 && n.id.length < 200 ? n.id : "";
    if (!id || ids.has(id) || !isKind(n.kind) || typeof n.title !== "string" || !n.title.trim() || typeof n.text !== "string" || typeof n.summary !== "string" || !Number.isSafeInteger(n.version) || Number(n.version) < 1 || !finite(n.x) || !finite(n.y)) {
      issues.push({
        level: "warning",
        code: "invalid_node",
        message: `\u8DF3\u8FC7\u635F\u574F\u8282\u70B9\u300C${id || "unknown"}\u300D\u3002`,
        nodeId: id || void 0
      });
      continue;
    }
    ids.add(id);
    const files = Array.isArray(n.files) ? n.files.flatMap((file) => {
      if (!file || typeof file !== "object") return [];
      const f = file;
      return typeof f.path === "string" && typeof f.hash === "string" ? [{ path: f.path, hash: f.hash }] : [];
    }) : [];
    const parents = Array.isArray(n.parents) ? n.parents.flatMap((edge) => {
      if (!edge || typeof edge !== "object") return [];
      const e = edge;
      return typeof e.from === "string" && isMode(e.mode) ? [{ from: e.from, mode: e.mode }] : [];
    }) : [];
    nodes.push({
      id,
      title: n.title.trim(),
      kind: n.kind,
      text: n.text,
      summary: n.summary,
      version: Number(n.version),
      files,
      parents,
      created: typeof n.created === "number" ? n.created : Date.now(),
      runs: Array.isArray(n.runs) ? n.runs.flatMap((run) => {
        if (!run || typeof run !== "object") return [];
        const r = run;
        return typeof r.session === "string" && typeof r.time === "number" && typeof r.digest === "string" ? [{ session: r.session, time: r.time, digest: r.digest }] : [];
      }) : [],
      x: n.x,
      y: n.y,
      ...typeof n.skillHeader === "string" ? { skillHeader: n.skillHeader } : {},
      ...typeof n.previous === "string" ? { previous: n.previous } : {},
      ...Array.isArray(n.frozen) ? { frozen: n.frozen } : {}
    });
  }
  const kept = new Set(nodes.map((n) => n.id));
  for (const node of nodes) {
    const before = node.parents.length;
    node.parents = node.parents.filter((edge) => kept.has(edge.from) && edge.from !== node.id);
    if (node.parents.length !== before)
      issues.push({
        level: "warning",
        code: "broken_edge",
        message: `\u8282\u70B9\u300C${node.title}\u300D\u7684\u574F\u8FDE\u7EBF\u5DF2\u6682\u505C\u3002`,
        nodeId: node.id
      });
  }
  const graph = { rev, nodes };
  try {
    for (const node of nodes) checkParents(graph, node.id, node.parents);
  } catch {
    issues.push({
      level: "error",
      code: "cycle",
      message: "\u56FE\u4E2D\u5B58\u5728\u5FAA\u73AF\u6216\u65E0\u6CD5\u89E3\u6790\u7684\u4F9D\u8D56\uFF0C\u76F8\u5173\u8282\u70B9\u4ECD\u4FDD\u7559\u4F46\u9700\u4FEE\u590D\u3002"
    });
    for (const node of nodes) node.parents = [];
  }
  return { graph, issues };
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
async function inspectGraph(ws, graph, issues = []) {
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
  return { graph, head, changes, issues };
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
  path;
  constructor(path) {
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS grove_v1 (project TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL) STRICT;`);
  }
  read(ws) {
    const row = this.db.prepare("SELECT data FROM grove_v1 WHERE project=?").get(ws.path);
    if (!row) return newGraph();
    try {
      return validateGraph(JSON.parse(String(row.data))).graph;
    } catch {
      return newGraph();
    }
  }
  readValidated(ws) {
    const row = this.db.prepare("SELECT data FROM grove_v1 WHERE project=?").get(ws.path);
    if (!row) return { graph: newGraph(), issues: [] };
    try {
      return validateGraph(JSON.parse(String(row.data)));
    } catch (error) {
      return {
        graph: newGraph(),
        issues: [
          {
            level: "error",
            code: "invalid_json",
            message: `\u56FE\u6570\u636E\u4E0D\u662F\u6709\u6548 JSON\uFF1A${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
  async backup(ws, target) {
    const row = this.db.prepare("SELECT data FROM grove_v1 WHERE project=?").get(ws.path);
    if (row) await writeFile(target, String(row.data), { mode: 384 });
  }
  async change(ws, rev, a) {
    const loaded = this.readValidated(ws);
    const graph = loaded.graph;
    const conflict = "\u753B\u5E03\u5DF2\u88AB\u5176\u4ED6\u7A97\u53E3\u4FEE\u6539\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5";
    if (rev !== graph.rev) throw Error(conflict);
    if (Buffer.byteLength(JSON.stringify(graph)) > 16 * 1024 * 1024 && a.type !== "delete" && a.type !== "edit") {
      throw Error("\u5F53\u524D\u753B\u5E03\u8D85\u8FC7 16 MiB\uFF0C\u8BF7\u5148\u5220\u9664\u6216\u7F16\u8F91\u8282\u70B9\u7626\u8EAB");
    }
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
    return this.writeGraph(ws, rev, graph);
  }
  writeGraph(ws, rev, graph) {
    if (graph.nodes.length > 500) throw Error("\u6BCF\u4E2A\u5DE5\u4F5C\u533A\u6700\u591A 500 \u4E2A\u8282\u70B9");
    const data = JSON.stringify(graph);
    if (Buffer.byteLength(data) > 16 * 1024 * 1024)
      throw Error("\u5F53\u524D\u753B\u5E03\u8D85\u8FC7 16 MiB\uFF0C\u8BF7\u7CBE\u7B80\u77E5\u8BC6\u6216\u62C6\u5206\u5DE5\u4F5C\u533A");
    const updated = rev === 0 ? this.db.prepare(
      "INSERT INTO grove_v1 VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET rev=excluded.rev,data=excluded.data WHERE grove_v1.rev=0"
    ).run(ws.path, graph.rev, data) : this.db.prepare("UPDATE grove_v1 SET rev=?,data=? WHERE project=? AND rev=?").run(graph.rev, data, ws.path, rev);
    if (!updated.changes) throw Error("\u753B\u5E03\u5DF2\u88AB\u5176\u4ED6\u7A97\u53E3\u4FEE\u6539\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5");
    return graph;
  }
  close() {
    this.db.close();
  }
};

// src/codec.ts
import { createHash as createHash2 } from "node:crypto";
function stableId(value) {
  return "n_" + createHash2("sha256").update(value).digest("hex").slice(0, 20);
}
function exportGraph(graph, format = "json") {
  const json = JSON.stringify(graph, null, 2);
  if (format === "json") return json + "\n";
  return `---
name: grove-graph
description: Grove knowledge graph export
format: grove-graph-v1
---

# Grove graph export


\`\`\`json
${json}
\`\`\`
`;
}
function parseInput(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const match = trimmed.match(/```json\s*([\s\S]*?)```/i);
  if (match) return JSON.parse(match[1]);
  throw Error("\u5BFC\u5165\u6587\u4EF6\u9700\u8981 Grove JSON\uFF0C\u6216\u5305\u542B JSON \u4EE3\u7801\u5757\u7684 Markdown");
}
function withStableIds(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const graph = value;
  if (!Array.isArray(graph.nodes)) return value;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (!node || typeof node !== "object" || Array.isArray(node)) return node;
      const item = node;
      if (typeof item.id === "string" && item.id) return item;
      return { ...item, id: stableId(JSON.stringify([item.kind, item.title, item.text, item.parents])) };
    })
  };
}
function importGraph(text, existing) {
  const source = validateGraph(withStableIds(parseInput(text)));
  const base = existing ?? { rev: 0, nodes: [] };
  const byId = new Map(base.nodes.map((node) => [node.id, node]));
  let added = 0, replaced = 0, skipped = 0;
  for (const node of source.graph.nodes) {
    const id = node.id || stableId(JSON.stringify([node.kind, node.title, node.text, node.parents]));
    const value = { ...node, id };
    if (byId.has(id)) {
      byId.set(id, value);
      replaced++;
    } else {
      byId.set(id, value);
      added++;
    }
  }
  const graph = { rev: Math.max(base.rev, source.graph.rev), nodes: [...byId.values()] };
  const checked = validateGraph(graph);
  const diff = [
    added ? `\u65B0\u589E ${added} \u4E2A\u8282\u70B9` : "",
    replaced ? `\u66FF\u6362 ${replaced} \u4E2A\u8282\u70B9` : "",
    skipped ? `\u8DF3\u8FC7 ${skipped} \u4E2A\u8282\u70B9` : "",
    ...source.issues.map((issue) => issue.message)
  ].filter(Boolean);
  return { ...checked, added, replaced, skipped, diff };
}
function validateSerialized(text) {
  try {
    return validateGraph(parseInput(text));
  } catch (error) {
    return {
      graph: { rev: 0, nodes: [] },
      issues: [
        {
          level: "error",
          code: "invalid_input",
          message: error instanceof Error ? error.message : String(error)
        }
      ]
    };
  }
}

// src/sessions.ts
function textOf(content) {
  if (!Array.isArray(content)) return "";
  return content.flatMap((block) => {
    if (!block || typeof block !== "object") return [];
    const value = block;
    if (typeof value.text === "string") return [value.text];
    if (typeof value.toolName === "string") return [`[tool call: ${value.toolName}]`];
    return [];
  }).join("\n").trim();
}
function conversationParts(events, options = {}) {
  const parts = [];
  for (const event of events) {
    const message = event.data?.message;
    const content = event.type === "user/message" ? event.data?.content ?? message?.content : message?.content;
    if (event.type === "user/message") {
      const text = textOf(content);
      if (text) parts.push({ seq: event.seq, role: "user", text });
    } else if (event.type === "assistant/message") {
      const visible = textOf(Array.isArray(content) ? content.filter((block) => block?.type === "text" || block?.type === "tool-call") : []);
      if (visible) parts.push({ seq: event.seq, role: "assistant", text: visible });
      if (options.includeReasoning) {
        const reasoning = textOf(Array.isArray(content) ? content.filter((block) => block?.type === "reasoning") : []);
        if (reasoning) parts.push({ seq: event.seq, role: "reasoning", text: reasoning });
      }
    } else if (event.type === "tool/result" && options.includeTools) {
      const text = textOf(content);
      if (text) parts.push({ seq: event.seq, role: "tool", text });
    } else if (event.type === "assistant/attempt" && options.includeReasoning) {
      const text = textOf(content);
      if (text) parts.push({ seq: event.seq, role: "reasoning", text });
    }
  }
  return parts;
}

// src/index.ts
function visibleReplies(events) {
  return events.filter((e) => e.type === "assistant/message").flatMap((e) => {
    const content = e.data?.message?.content;
    const text = Array.isArray(content) ? content.filter((block) => block?.type === "text").map((block) => block.text).join("\n").trim() : "";
    return text ? [{ seq: e.seq, text }] : [];
  }).slice(-20).reverse();
}
async function readSession(ctx, id) {
  const live = ctx.sessions.get(id);
  if (live) return live.readEvents();
  const stored = await ctx.sessionPersistence.open(id, "read");
  try {
    return (await stored.read()).events;
  } finally {
    await stored.close();
  }
}
async function replies(ctx, ws, id) {
  if (!ws.sessionIds.includes(id)) throw Error("\u53EA\u80FD\u5F15\u7528\u672C\u5DE5\u4F5C\u533A\u4E2D\u7684\u4F1A\u8BDD");
  return visibleReplies(await readSession(ctx, id));
}
var inject = ["connection", "workspaceRegistry", "sessions", "sessionPersistence", "tools"];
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
      if (p.op === "read") {
        const loaded = store.readValidated(ws);
        return inspectGraph(ws, loaded.graph, loaded.issues);
      }
      if (p.op === "export") {
        const loaded = store.readValidated(ws);
        return {
          format: p.format ?? "json",
          document: exportGraph(loaded.graph, p.format ?? "json")
        };
      }
      if (p.op === "validate") return validateSerialized(p.document ?? "");
      if (p.op === "import") {
        const loaded = store.readValidated(ws);
        const report = importGraph(p.document ?? "", loaded.graph);
        if (p.dryRun) return { ...report, written: false };
        const backupPath = `${store.path}.before-import-${Date.now()}.bak`;
        await store.backup(ws, backupPath);
        const next = { ...report.graph, rev: loaded.graph.rev + 1 };
        const graph = store.writeGraph(ws, loaded.graph.rev, next);
        return { ...report, written: true, backup: backupPath, rev: graph.rev };
      }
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
    const unregister = ctx.tools.register(makeTool(ctx, store));
    return () => {
      void dispose();
      unregister?.();
      store.close();
    };
  }, "Grove graph store and agent tool");
}
function makeTool(ctx, store) {
  return defineTool({
    name: "grove",
    description: "Batch import, export, validate and inspect a Grove knowledge graph for the current DSH project. Use this instead of creating many nodes through the web UI. The sessions action reads user messages, assistant replies and tool summaries for batch knowledge extraction.",
    parameters: {
      action: {
        type: "string",
        required: true,
        enum: ["read", "validate", "export", "import", "sessions"]
      },
      format: { type: "string", enum: ["json", "markdown"] },
      document: { type: "string" },
      dryRun: { type: "boolean" },
      sessionIds: { type: "array", items: { type: "string" } },
      includeTools: { type: "boolean" },
      includeReasoning: { type: "boolean" },
      maxEvents: { type: "integer" }
    },
    output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
    async execute(args, exec) {
      if (!exec.agent) throw new ToolContextUnavailableError("grove requires an owning agent session");
      const cwd = exec.agent.session.header.cwd;
      const workspace = ctx.workspaceRegistry.list().find((item) => item.path === cwd);
      if (!workspace) throw Error(`\u5F53\u524D\u76EE\u5F55\u6CA1\u6709\u5BF9\u5E94\u7684 DSH \u5DE5\u4F5C\u533A\uFF1A${cwd ?? "(unknown)"}`);
      const loaded = store.readValidated(workspace);
      if (args.action === "read")
        return JSON.stringify(inspectGraph(workspace, loaded.graph, loaded.issues));
      if (args.action === "validate")
        return JSON.stringify({
          ...validateSerialized(args.document ?? JSON.stringify(loaded.graph)),
          source: args.document ? "document" : "stored"
        });
      if (args.action === "export")
        return JSON.stringify({
          format: args.format ?? "json",
          document: exportGraph(loaded.graph, args.format ?? "json"),
          rev: loaded.graph.rev
        });
      if (args.action === "import") {
        const report = importGraph(args.document ?? "", loaded.graph);
        if (args.dryRun) return JSON.stringify({ ...report, written: false });
        const backupPath = `${store.path}.before-import-${Date.now()}.bak`;
        await store.backup(workspace, backupPath);
        const next = { ...report.graph, rev: loaded.graph.rev + 1 };
        const result = store.writeGraph(workspace, loaded.graph.rev, next);
        return JSON.stringify({ ...report, written: true, backup: backupPath, rev: result.rev });
      }
      const ids = Array.isArray(args.sessionIds) && args.sessionIds.length ? args.sessionIds : workspace.sessionIds;
      const sessions = [];
      for (const id of ids.slice(0, 100)) {
        if (!workspace.sessionIds.includes(id)) continue;
        const events = (await readSession(ctx, id)).slice(0, args.maxEvents ?? 5e3);
        sessions.push({
          sessionId: id,
          parts: conversationParts(events, {
            includeTools: args.includeTools ?? true,
            includeReasoning: args.includeReasoning ?? true
          })
        });
      }
      return JSON.stringify({ sessions, count: sessions.length });
    }
  });
}
export {
  apply,
  inject,
  visibleReplies
};
