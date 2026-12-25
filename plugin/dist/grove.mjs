#!/usr/bin/env node

// src/cli.ts
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve as resolve2, dirname, join } from "node:path";
import { homedir } from "node:os";
import { parseArgs } from "node:util";

// src/store.ts
import { DatabaseSync } from "node:sqlite";
import { createHash as createHash2, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";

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
    if (short && !part.summary.trim())
      throw Error(`\u300C${part.title}\u300D\u7F3A\u5C11\u6458\u8981\uFF0C\u8BF7\u586B\u5199\u6458\u8981\u6216\u4F7F\u7528\u5168\u6587`);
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
function layout(graph) {
  const columns = /* @__PURE__ */ new Map(), rows = [];
  function depth(n) {
    if (columns.has(n.id)) return columns.get(n.id);
    const d = Math.max(0, ...n.parents.map((p) => 1 + depth(getNode(graph, p.from))));
    columns.set(n.id, d);
    return d;
  }
  graph.nodes.forEach(depth);
  for (const node of graph.nodes.filter((n) => !n.parents.length)) {
    const uses = graph.nodes.filter((n) => n.parents.some((p) => p.from === node.id));
    if (uses.length) columns.set(node.id, Math.min(...uses.map(depth)) - 1);
  }
  const counts = /* @__PURE__ */ new Map();
  for (const d of columns.values()) counts.set(d, (counts.get(d) ?? 0) + 1);
  return Object.fromEntries(
    graph.nodes.map((n) => {
      const d = depth(n), r = rows[d] ?? 0;
      rows[d] = r + 1;
      return [n.id, { x: (r - ((counts.get(d) ?? 1) - 1) / 2) * 264, y: d * 150 }];
    })
  );
}
function positionFor(graph, parents) {
  const base = parents.map((p) => getNode(graph, p.from)).sort((a, b) => b.y - a.y)[0];
  let x = base?.x ?? 0;
  const y = base ? base.y + 150 : 0;
  while (graph.nodes.some((n) => Math.abs(n.x - x) < 245 && Math.abs(n.y - y) < 135)) x += 264;
  return { x, y };
}
function descendants(graph, ids) {
  const marked = new Set(ids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of graph.nodes)
      if (!marked.has(n.id) && (n.parents.some((p) => marked.has(p.from)) || n.previous && marked.has(n.previous))) {
        marked.add(n.id);
        changed = true;
      }
  }
  return marked;
}
var limitBytes = 16 * 1024 * 1024;
var limitNodes = 500;
function validPath(name) {
  if (typeof name !== "string" || name.length > 1024 || name.includes("\0") || name.split("/").some((p) => !p || [".", "..", ".git", ".key", ".env"].includes(p) || p.startsWith(".env.")))
    throw Error("\u8BF7\u586B\u5199\u9879\u76EE\u5185\u7684\u666E\u901A\u6587\u4EF6\u76F8\u5BF9\u8DEF\u5F84");
}

// src/validation.ts
function record(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function integer(v, min = 0) {
  return Number.isSafeInteger(v) && Number(v) >= min;
}
function coord(v) {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e6;
}
function str(v, limit = 200) {
  return typeof v === "string" && v.length <= limit;
}
function isId(v) {
  return str(v) && v.trim() === v && !!v && !/[\u0000-\u001f]/.test(v) && !Object.hasOwn(Object.prototype, v) && v !== "prototype";
}
function hasFiles(v) {
  if (!Array.isArray(v) || v.length > 100) return false;
  return v.every((f) => {
    if (!record(f) || typeof f.path !== "string" || !str(f.hash, 128) || !f.hash) return false;
    try {
      validPath(f.path);
      return true;
    } catch {
      return false;
    }
  });
}
function isPart(n) {
  return record(n) && isId(n.id) && str(n.kind) && Object.hasOwn(labels, n.kind) && str(n.title, 100) && !!n.title.trim() && !/[\r\n]/.test(n.title) && typeof n.text === "string" && str(n.summary, 8192) && integer(n.version, 1) && hasFiles(n.files) && (n.abbreviated === void 0 || typeof n.abbreviated === "boolean");
}
function isSource(s) {
  return record(s) && isId(s.session) && integer(s.first) && integer(s.last) && s.first <= s.last && integer(s.firstTurn) && integer(s.lastTurn) && s.firstTurn <= s.lastTurn && (s.title === void 0 || str(s.title, 256)) && (s.draft === void 0 || isId(s.draft)) && (s.parent === void 0 || isId(s.parent));
}
function nodeShape(n) {
  if (!record(n) || !isPart(n) || !integer(n.created) || !coord(n.x) || !coord(n.y)) return false;
  if (n.kind !== "task" && !n.text.trim()) return false;
  if (!Array.isArray(n.runs) || n.runs.length > 100 || !n.runs.every((r) => record(r) && isId(r.session) && integer(r.time) && str(r.digest, 64)))
    return false;
  if (n.kind === "snapshot" ? !Array.isArray(n.frozen) || !n.frozen.every((f) => isPart(f) && f.id !== n.id) : n.frozen !== void 0 || n.previous !== void 0)
    return false;
  if (n.updated !== void 0 && !integer(n.updated) || n.description !== void 0 && !str(n.description, 8192) || n.group !== void 0 && !str(n.group, 80) || n.tags !== void 0 && (!Array.isArray(n.tags) || n.tags.length > 32 || !n.tags.every((t) => str(t, 64) && t.trim())))
    return false;
  if (n.sources !== void 0 && (!Array.isArray(n.sources) || n.sources.length > 100 || !n.sources.every(isSource)))
    return false;
  if (n.skillHeader !== void 0 && (n.kind !== "skill" || !str(n.skillHeader, 16384)))
    return false;
  return true;
}
function validateGraph(input) {
  const issues = [];
  function issue(code, message, nodeId) {
    issues.push({ code, message, level: "error", ...nodeId ? { nodeId } : {} });
  }
  const obj = record(input) ? input : {};
  const rev = integer(obj.rev) ? obj.rev : 0;
  if (rev !== obj.rev) issue("invalid_rev", "rev \u5FC5\u987B\u662F\u975E\u8D1F\u6574\u6570");
  const nodes = [], index = /* @__PURE__ */ new Map();
  if (!Array.isArray(obj.nodes)) issue("invalid_nodes", "nodes \u5FC5\u987B\u662F\u6570\u7EC4");
  else
    for (const [i, value] of obj.nodes.entries()) {
      const id = record(value) && isId(value.id) ? value.id : void 0;
      if (!nodeShape(value)) {
        issue("invalid_node", `\u7B2C ${i + 1} \u4E2A\u8282\u70B9 ${id ?? ""} \u5B57\u6BB5\u6216\u5FEB\u7167\u635F\u574F\uFF0C\u5DF2\u9694\u79BB`, id);
        continue;
      }
      if (index.has(value.id)) {
        issue("duplicate_id", `ID \u91CD\u590D\uFF1A${value.id}`, value.id);
        continue;
      }
      const n = { ...value, parents: [] };
      if (!Array.isArray(value.parents))
        issue("invalid_parents", `${n.id} \u7684 parents \u4E0D\u662F\u6570\u7EC4`, n.id);
      else
        for (const e of value.parents) {
          if (!record(e) || !isId(e.from) || typeof e.mode !== "string" || !["full", "summary", "off"].includes(e.mode) || n.parents.length >= 64 || n.parents.some((p) => p.from === e.from)) {
            issue("invalid_edge", `${n.id} \u7684\u4E0A\u6E38\u91CD\u590D\u3001\u683C\u5F0F\u9519\u8BEF\u6216\u591A\u4E8E 64 \u6761`, n.id);
            continue;
          }
          n.parents.push({ from: e.from, mode: e.mode });
        }
      nodes.push(n);
      index.set(n.id, n);
    }
  const active = /* @__PURE__ */ new Set(), done = /* @__PURE__ */ new Set();
  function visit(n) {
    if (done.has(n.id)) return;
    active.add(n.id);
    n.parents = n.parents.filter((e) => {
      const target = index.get(e.from);
      if (!target) {
        issue("broken_edge", `${n.id} \u7684\u4E0A\u6E38 ${e.from} \u4E0D\u5B58\u5728\uFF0C\u5DF2\u9694\u79BB\u8FDE\u7EBF`, n.id);
        return false;
      }
      if (active.has(target.id)) {
        issue("cycle", `\u5FAA\u73AF\u5F15\u7528 ${n.id} \u2192 ${e.from}\uFF0C\u5DF2\u9694\u79BB\u8BE5\u8FB9`, n.id);
        return false;
      }
      if (e.mode === "summary" && !target.summary.trim() && !n.frozen) {
        issue("no_summary", `${e.from} \u7F3A\u5C11\u6458\u8981\uFF0C\u5DF2\u6682\u505C\u5F15\u7528`, n.id);
        e.mode = "off";
      }
      visit(target);
      return true;
    });
    if (n.previous !== void 0) {
      const prev = index.get(n.previous);
      if (!prev || prev.kind !== "snapshot" || active.has(prev.id) || prev.version >= n.version) {
        issue("bad_version", `${n.id} \u7684\u5386\u53F2\u5FEB\u7167\u5F15\u7528\u65E0\u6548`, n.id);
        delete n.previous;
      } else visit(prev);
    }
    active.delete(n.id);
    done.add(n.id);
  }
  for (const n of nodes) visit(n);
  return { graph: { rev, nodes }, issues };
}

// src/metadata.ts
function selectedNodes(graph, ids) {
  if (ids === void 0) return graph.nodes;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500)
    throw Error("nodeIds \u9700\u8981 1\u2013500 \u4E2A\u8282\u70B9 ID");
  const wanted = new Set(ids);
  const nodes = graph.nodes.filter((n) => wanted.has(n.id));
  if (nodes.length !== wanted.size) throw Error("nodeIds \u542B\u6709\u4E0D\u5B58\u5728\u7684\u8282\u70B9");
  return nodes;
}
function suggestMetadata(graph, ids) {
  const index = new Map(graph.nodes.map((n) => [n.id, n]));
  const parent = (node) => index.get(node.parents[0]?.from);
  const groups = /* @__PURE__ */ new Map();
  function group(n) {
    const known = groups.get(n.id);
    if (known) return known;
    const p = parent(n);
    const value = n.group?.trim() || (p && parent(p) ? group(p) : n.title.trim().slice(0, 80));
    groups.set(n.id, value);
    return value;
  }
  const words = new Intl.Segmenter("zh-CN", { granularity: "word" });
  const skip = /* @__PURE__ */ new Set([
    "\u9879\u76EE",
    "\u6A21\u5757",
    "\u5DE5\u4F5C",
    "\u8BB0\u5F55",
    "\u5173\u4E8E",
    "\u5206\u6790",
    "\u4EE5\u53CA",
    "\u8FDB\u884C",
    "\u6211\u4EEC",
    "\u5F53\u524D",
    "\u4F7F\u7528",
    "the",
    "and",
    "for",
    "with",
    "from"
  ]);
  function topics(n) {
    const tags = /* @__PURE__ */ new Map();
    for (const { segment, isWordLike } of words.segment(`${n.title} ${n.summary.slice(0, 256)}`)) {
      const key = segment.toLowerCase();
      if (!isWordLike || key.length < 2 || key.length > 64 || skip.has(key) || /^\d+$/.test(key))
        continue;
      if (!tags.has(key)) tags.set(key, segment);
      if (tags.size === 3) break;
    }
    return tags.size ? [...tags.values()] : [group(n).slice(0, 64)];
  }
  return selectedNodes(graph, ids).flatMap((n) => {
    const patch = { id: n.id };
    if (!n.group?.trim()) patch.group = group(n);
    if (!n.tags?.length) patch.tags = topics(n);
    return patch.group || patch.tags ? [patch] : [];
  });
}

// src/query.ts
var compact = ["id", "title", "kind", "version", "parents", "summary", "group", "tags", "updated"];
var fields = /* @__PURE__ */ new Set([
  ...compact,
  "description",
  "created",
  "text",
  "x",
  "y",
  "files",
  "runs",
  "sources",
  "previous",
  "skillHeader",
  "frozen"
]);
function bounded(key, value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error(`${key} \u9700\u8981 ${min}\u2013${max} \u7684\u6574\u6570`);
  return value;
}
function queryGraph(graph, q) {
  const offset = bounded("offset", q.offset ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = bounded("limit", q.limit ?? limitNodes, 1, limitNodes);
  const since = bounded("updatedSince", q.updatedSince ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const summarySize = bounded(
    "maxSummaryChars",
    q.maxSummaryChars ?? (q.summaryOnly ? 240 : 8192),
    0,
    8192
  );
  if (q.maxTextChars !== void 0) bounded("maxTextChars", q.maxTextChars, 0, 131072);
  if (q.kind !== void 0 && !Object.hasOwn(labels, q.kind)) throw Error("kind \u65E0\u6548");
  if (q.fields !== void 0 && (!Array.isArray(q.fields) || !q.fields.length || q.fields.some((k) => !fields.has(k))))
    throw Error("fields \u542B\u6709\u672A\u77E5\u5B57\u6BB5\u6216\u4E3A\u7A7A");
  const selected = selectedNodes(graph, q.nodeIds).filter(
    (n) => (q.tag === void 0 || n.tags?.includes(q.tag)) && (q.group === void 0 || (n.group ?? "") === q.group) && (q.kind === void 0 || n.kind === q.kind) && (n.updated ?? n.created) >= since
  );
  const keys = new Set(q.fields ?? (q.summaryOnly ? compact : fields));
  if (q.includeText) keys.add("text");
  if (q.includeText === false) keys.delete("text");
  if (q.includeText === false || q.maxTextChars !== void 0 || q.summaryOnly)
    keys.delete("frozen");
  const nodes = selected.slice(offset, offset + limit).map((n) => {
    const out = {};
    for (const key of keys) {
      const value = key === "updated" ? n.updated ?? n.created : n[key];
      if (value === void 0) continue;
      const size = key === "text" ? q.maxTextChars : key === "summary" ? summarySize : void 0;
      if (size !== void 0 && typeof value === "string" && value.length > size) {
        out[key] = value.slice(0, size).replace(/[\uD800-\uDBFF]$/, "");
        out[key + "Truncated"] = true;
      } else out[key] = value;
    }
    return out;
  });
  const next = offset + nodes.length;
  return {
    graph: { rev: graph.rev, nodes },
    total: graph.nodes.length,
    matched: selected.length,
    offset,
    returned: nodes.length,
    nextOffset: next < selected.length ? next : null
  };
}

// src/patch.ts
var setters = {
  setTitle: "title",
  setSummary: "summary",
  setDescription: "description",
  setTags: "tags",
  setGroup: "group",
  setParents: "parents"
};
var allowed = /* @__PURE__ */ new Set(["nodeId", "appendText", "replaceText", ...Object.keys(setters)]);
function patchDocument(graph, patches) {
  if (!Array.isArray(patches) || !patches.length || patches.length > limitNodes)
    throw Error("patches \u9700\u8981 1\u2013500 \u6761\u4FEE\u6539");
  const changes = /* @__PURE__ */ new Map();
  for (const patch of patches) {
    if (!record(patch) || !isId(patch.nodeId)) throw Error("\u6BCF\u6761\u4FEE\u6539\u90FD\u9700\u8981 nodeId");
    const id = patch.nodeId;
    if (!Object.keys(patch).some((k) => k !== "nodeId") || Object.keys(patch).some((k) => !allowed.has(k)))
      throw Error(`${id} \u4FEE\u6539\u4E3A\u7A7A\u6216\u542B\u6709\u672A\u77E5\u64CD\u4F5C`);
    const original = getNode(graph, id);
    const row = changes.get(id) ?? { id };
    for (const [op, field2] of Object.entries(setters))
      if (Object.hasOwn(patch, op)) row[field2] = patch[op];
    let text = typeof row.text === "string" ? row.text : original.text;
    if (patch.replaceText !== void 0) {
      const edit = patch.replaceText;
      if (!record(edit) || typeof edit.from !== "string" || !edit.from || typeof edit.to !== "string")
        throw Error("replaceText \u9700\u8981\u975E\u7A7A from \u548C\u5B57\u7B26\u4E32 to");
      const at = text.indexOf(edit.from);
      if (at < 0 || text.indexOf(edit.from, at + 1) >= 0)
        throw Error(`${id} \u66FF\u6362\u539F\u6587\u9700\u6070\u597D\u5339\u914D\u4E00\u5904\uFF0C\u8BF7\u8865\u5145\u4E0A\u4E0B\u6587`);
      text = text.slice(0, at) + edit.to + text.slice(at + edit.from.length);
      row.text = text;
    }
    if (patch.appendText !== void 0) {
      if (typeof patch.appendText !== "string") throw Error("appendText \u9700\u8981\u5B57\u7B26\u4E32");
      row.text = text + patch.appendText;
    }
    if (typeof row.text === "string" && row.text.length > 131072)
      throw Error(`${id} \u6B63\u6587\u8D85\u8FC7 131072 \u5B57\u7B26`);
    changes.set(id, row);
  }
  return JSON.stringify({ nodes: [...changes.values()] });
}

// src/codec.ts
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

// src/review.ts
var normalized = (s) => s.trim().normalize("NFKC").toLowerCase();
function reviewContent(n) {
  const warnings = [];
  const warn = (code, message) => warnings.push({ code, message });
  const h1 = n.text.trimStart().match(/^#[ \t]+([^\r\n]+)/)?.[1].replace(/\s+#+\s*$/, "");
  if (h1 && normalized(h1) !== normalized(n.title))
    warn("title_h1", `\u6807\u9898\u4E0E\u6B63\u6587\u9996\u884C H1\u300C${h1.slice(0, 100)}\u300D\u4E0D\u4E00\u81F4`);
  if (n.summary.length > 240) warn("long_summary", "\u6458\u8981\u8D85\u8FC7 240 \u5B57\u7B26\uFF0C\u957F\u8BF4\u660E\u53EF\u653E\u5165\u8BE6\u7EC6\u63CF\u8FF0");
  if (n.text.length > 8192) warn("long_text", "\u6B63\u6587\u8D85\u8FC7 8192 \u5B57\u7B26\uFF0C\u5EFA\u8BAE\u62C6\u5206\u6216\u6309\u6458\u8981\u5F15\u7528");
  const tags = n.tags?.map(normalized).filter(Boolean) ?? [];
  if (new Set(tags).size < tags.length) warn("duplicate_tags", "\u6807\u7B7E\u91CD\u590D\uFF08\u5FFD\u7565\u5927\u5C0F\u5199\u548C\u9996\u5C3E\u7A7A\u683C\uFF09");
  if (n.summary.trim().length >= 16 && n.text.trim().length >= 32) {
    const words = normalized(n.summary).match(/[\p{Script=Han}]{2}|[a-z0-9_-]{4,}/gu) ?? [];
    const body = normalized(n.text);
    if (words.length >= 3 && !words.some((w) => body.includes(w)))
      warn("summary_overlap", "\u6458\u8981\u4E0E\u6B63\u6587\u672A\u627E\u5230\u5171\u540C\u5173\u952E\u8BCD\uFF0C\u8BF7\u6838\u5BF9\u662F\u5426\u4ECD\u9002\u7528");
  }
  return warnings;
}
function lintGraph(graph) {
  const warnings = [];
  const titles = /* @__PURE__ */ new Set();
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const n of graph.nodes) {
    const items = reviewContent(n);
    const title = normalized(n.title);
    if (titles.has(title))
      items.push({ code: "duplicate_title", message: "\u5B58\u5728\u540C\u540D\u8282\u70B9\uFF0C\u8BF7\u6838\u5BF9\u5206\u7EC4\u6216 ID" });
    titles.add(title);
    if (!n.frozen && n.parents.some((p) => p.mode === "full" && nodes.get(p.from)?.kind === "task"))
      items.push({
        code: "task_parent",
        message: "\u4E0A\u6E38\u4EFB\u52A1\u7684\u6307\u4EE4\u4E0D\u4F1A\u968F\u5168\u6587\u7EE7\u627F\uFF0C\u5982\u9700\u5F15\u7528\u8BF7\u4FDD\u5B58\u6210\u679C\u6216\u4F7F\u7528\u6458\u8981"
      });
    for (const item of items)
      warnings.push({
        ...item,
        level: "warning",
        nodeId: n.id,
        message: `${n.id}\uFF1A${item.message}`
      });
  }
  return warnings;
}
function changedFields(before, after) {
  const changes = [];
  for (const field2 of [
    "title",
    "text",
    "summary",
    "description",
    "group",
    "tags",
    "parents"
  ]) {
    const format = (value) => typeof value === "string" ? value : JSON.stringify(value ?? null);
    const a = format(before[field2]), b = format(after[field2]);
    if (a === b) continue;
    let start = 0, end = 0;
    const max = Math.min(a.length, b.length);
    while (start < max && a[start] === b[start]) start++;
    while (end < max - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
    const excerpt = (s) => s.slice(start, Math.min(start + 320, s.length - end));
    changes.push({
      id: after.id,
      field: field2,
      offset: start,
      line: a.slice(0, start).split("\n").length,
      before: excerpt(a),
      after: excerpt(b),
      truncated: Math.max(a.length, b.length) - start - end > 320
    });
  }
  return changes;
}

// src/codec.ts
function graphDiff(before, after, touched) {
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const ids = [], diff = [];
  const textDiff = [];
  let omitted = 0;
  let added = 0, replaced = 0, skipped = 0;
  for (const n of after.nodes) {
    const prev = old.get(n.id);
    old.delete(n.id);
    if (prev && isDeepStrictEqual(prev, n)) {
      if (!touched || touched.has(n.id)) skipped++;
      continue;
    }
    if (prev) {
      replaced++;
      for (const entry of changedFields(prev, n)) {
        if (textDiff.length < 40) textDiff.push(entry);
        else omitted++;
      }
    } else added++;
    ids.push(n.id);
    diff.push(`${prev ? "~" : "+"} ${n.title} [${n.id}]`);
  }
  for (const [id, n] of old) {
    ids.push(id);
    diff.push(`\u2212 ${n.title} [${id}]`);
  }
  return { added, replaced, skipped, removed: old.size, ids, diff, textDiff, omitted };
}
function exportGraph(graph, format = "json") {
  const json = JSON.stringify(graph, null, 2) + "\n";
  if (format === "json") return json;
  if (format !== "markdown") throw Error("\u4EC5\u652F\u6301 json \u6216 markdown");
  const children = /* @__PURE__ */ new Map();
  const remaining = new Map(graph.nodes.map((n) => [n.id, n.parents.length]));
  for (const node of graph.nodes)
    for (const { from } of node.parents) {
      const list = children.get(from) ?? [];
      list.push(node);
      children.set(from, list);
    }
  const sections = [], toc = [];
  const links = /* @__PURE__ */ new Map();
  const plain = (text) => text.replace(/[\\`*_[\]<>#~|]/g, "\\$&");
  function visit(n, depth) {
    const anchor = `grove-${toc.length + 1}`;
    const link = `[${plain(n.title)}](#${anchor})`;
    links.set(n.id, link);
    toc.push(`${"  ".repeat(depth)}- ${link} \xB7 ${labels[n.kind]}`);
    const parents = n.parents.map(
      (p) => `${links.get(p.from)}\uFF08${{ full: "\u5168\u6587", summary: "\u6458\u8981", off: "\u6682\u505C" }[p.mode]}\uFF09`
    );
    const meta = [
      `ID: ${plain(n.id)}`,
      `v${n.version}`,
      n.group && `\u5206\u7EC4\uFF1A${plain(n.group)}`,
      n.tags?.length && `\u6807\u7B7E\uFF1A${n.tags.map(plain).join("\u3001")}`
    ];
    sections.push(
      [
        `<a id="${anchor}"></a>`,
        `${"#".repeat(Math.min(6, depth + 2))} ${plain(n.title)} \xB7 ${labels[n.kind]}`,
        meta.filter(Boolean).join(" \xB7 "),
        parents.length && `\u4E0A\u6E38\uFF1A${parents.join("\u3001")}`,
        n.summary && n.summary !== n.text && `> ${n.summary.replace(/\n/g, "\n> ")}`,
        n.description && `\u8BE6\u7EC6\u63CF\u8FF0\uFF1A${n.description}`,
        n.text
      ].filter(Boolean).join("\n\n")
    );
    for (const child of children.get(n.id) ?? []) {
      const count = remaining.get(child.id) - 1;
      remaining.set(child.id, count);
      if (!count) visit(child, depth + 1);
    }
  }
  for (const root of graph.nodes) if (!root.parents.length) visit(root, 0);
  return `# Grove \u77E5\u8BC6\u6811 \xB7 ${graph.nodes.length} \u4E2A\u8282\u70B9

## \u76EE\u5F55

${toc.join("\n") || "\u6682\u65E0\u8282\u70B9"}

${sections.join("\n\n")}

## \u9644\u5F55

<details>
<summary>\u5C55\u5F00\u53EF\u91CD\u65B0\u5BFC\u5165\u7684\u5B8C\u6574 JSON</summary>

<!-- grove-graph-v1 -->

\`\`\`json
${json}\`\`\`

</details>
`;
}
function parseInput(text) {
  if (typeof text !== "string" || !text.trim()) throw Error("\u8BF7\u63D0\u4F9B\u56FE\u6587\u6863");
  const value = text.trim().replace(/\r\n/g, "\n"), marker = "\n<!-- grove-graph-v1 -->\n";
  if (value.startsWith("{") || value.startsWith("[")) return JSON.parse(value);
  const block = value.slice(value.lastIndexOf(marker) + 1).match(/^```(?:json|grove)[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/im);
  if (block) return JSON.parse(block[1]);
  throw Error("\u5BFC\u5165\u9700\u8981 Grove JSON \u6216 Markdown \u4E2D\u7684 JSON \u4EE3\u7801\u5757");
}
function checkCapacity(graph, previous) {
  const bytes = Buffer.byteLength(JSON.stringify(graph)), issues = [];
  if (graph.nodes.length > limitNodes && (!previous || graph.nodes.length >= previous.nodes.length))
    issues.push({ level: "error", code: "node_limit", message: "\u6BCF\u4E2A\u5DE5\u4F5C\u533A\u6700\u591A 500 \u4E2A\u8282\u70B9" });
  if (bytes > limitBytes && (!previous || bytes >= Buffer.byteLength(JSON.stringify(previous))))
    issues.push({
      level: "error",
      code: "size_limit",
      message: "\u753B\u5E03\u8D85\u8FC7 16 MiB\uFF0C\u4EC5\u5141\u8BB8\u7EE7\u7EED\u51CF\u5C0F\u4F53\u79EF"
    });
  return { bytes, issues };
}
function stableId(item) {
  return "n_" + createHash("sha256").update(JSON.stringify([item.kind, item.title, item.text, item.parents])).digest("hex").slice(0, 20);
}
function importGraph(text, existing = newGraph(), options = {}) {
  const issues = [];
  const error = (code, message) => issues.push({ level: "error", code, message });
  let source;
  try {
    source = parseInput(text);
  } catch (e) {
    error("invalid_input", e instanceof Error ? e.message : "\u6587\u6863\u65E0\u6548");
  }
  const raw = record(source) ? source : {};
  if (!Array.isArray(raw.nodes)) error("invalid_nodes", "\u8BF7\u63D0\u4F9B nodes \u6570\u7EC4");
  if (raw.rev !== void 0 && (!Number.isSafeInteger(raw.rev) || Number(raw.rev) < 0))
    error("invalid_rev", "rev \u65E0\u6548");
  if (options.mode !== void 0 && !["merge", "replace"].includes(options.mode))
    error("bad_mode", "\u65E0\u6548\u7684\u5BFC\u5165\u65B9\u5F0F");
  const before = new Map(existing.nodes.map((n) => [n.id, n]));
  const after = new Map(options.mode === "replace" ? [] : before);
  const seen = /* @__PURE__ */ new Set(), freeze = /* @__PURE__ */ new Set(), place = /* @__PURE__ */ new Set();
  const rows = Array.isArray(raw.nodes) ? raw.nodes : [];
  if (rows.length > limitNodes) error("node_limit", "\u4E00\u6B21\u6700\u591A\u5BFC\u5165 500 \u4E2A\u8282\u70B9");
  for (const [i, n] of rows.slice(0, limitNodes).entries()) {
    if (!record(n)) {
      error("invalid_node", `\u7B2C ${i + 1} \u4E2A\u8282\u70B9\u5FC5\u987B\u662F\u5BF9\u8C61`);
      continue;
    }
    const id = n.id === void 0 ? stableId(n) : n.id;
    if (!isId(id) || seen.has(id)) {
      error(
        "duplicate_id",
        `\u7B2C ${i + 1} \u4E2A\u8282\u70B9 ID \u65E0\u6548\u6216\u91CD\u590D\uFF1A${typeof id === "string" ? id : "?"} `
      );
      continue;
    }
    seen.add(id);
    const old = before.get(id);
    if (n.x === void 0 !== (n.y === void 0))
      error("invalid_position", `${id} \u5FC5\u987B\u540C\u65F6\u63D0\u4F9B x \u548C y`);
    const item = {
      kind: "note",
      summary: "",
      text: "",
      created: Date.now(),
      runs: [],
      parents: [],
      files: [],
      version: 1,
      x: 0,
      y: 0,
      ...old,
      ...n,
      id
    };
    if (old) {
      if (old.updated === void 0) delete item.updated;
      else item.updated = old.updated;
    }
    if (!old && n.x === void 0 && n.y === void 0) place.add(id);
    if (Array.isArray(item.parents))
      item.parents = item.parents.map(
        (p) => typeof p === "string" ? { from: p, mode: "full" } : record(p) ? { mode: "full", ...p } : p
      );
    if (item.kind === "snapshot" && item.frozen === void 0) {
      item.frozen = [];
      freeze.add(id);
    }
    if (old && old.kind !== item.kind) error("kind_conflict", `${id} \u5DF2\u6709\u5176\u4ED6\u7C7B\u578B\uFF0C\u8BF7\u6362\u7528\u65B0 ID`);
    if (typeof item.text === "string" && item.text.length > 131072 && old?.text !== item.text)
      error("text_limit", `${id} \u6B63\u6587\u8D85\u8FC7 131072 \u5B57\u7B26`);
    after.set(id, item);
  }
  if (after.size > limitNodes) error("node_limit", "\u5408\u5E76\u540E\u8D85\u8FC7 500 \u4E2A\u8282\u70B9");
  const { graph, issues: bad } = validateGraph({
    rev: existing.rev,
    nodes: after.size > limitNodes ? [] : [...after.values()]
  });
  issues.push(...bad);
  if (!issues.length) {
    let pin2 = function(n) {
      if (done.has(n.id)) return;
      done.add(n.id);
      for (const e of n.parents) pin2(index.get(e.from));
      if (freeze.has(n.id)) {
        delete n.frozen;
        n.frozen = collect(graph, n.id).filter((p) => p.id !== n.id);
        frozenBytes += Buffer.byteLength(JSON.stringify(n.frozen));
        if (frozenBytes > limitBytes) throw Error("\u9501\u5B9A\u5FEB\u7167\u540E\u56FE\u8D85\u8FC7 16 MiB");
      }
    };
    var pin = pin2;
    const order = layout(graph);
    const pinned = graph.nodes.filter((n) => !place.has(n.id));
    for (const n of graph.nodes) {
      if (options.autoLayout || place.has(n.id)) {
        Object.assign(n, order[n.id]);
        if (!options.autoLayout) {
          while (pinned.some((m) => Math.abs(m.x - n.x) < 240 && Math.abs(m.y - n.y) < 132))
            n.x += 264;
          pinned.push(n);
        }
      }
      const old = before.get(n.id);
      if (old && !isDeepStrictEqual(old, n)) {
        const unchanged = isDeepStrictEqual(
          {
            ...old,
            x: n.x,
            y: n.y,
            runs: n.runs,
            group: n.group,
            tags: n.tags,
            version: n.version
          },
          { ...n, group: n.group, tags: n.tags }
        );
        if (old.frozen && (!unchanged || n.version !== old.version))
          error("locked_snapshot", `\u5FEB\u7167 ${n.id} \u5DF2\u9501\u5B9A\uFF0C\u8BF7\u53E6\u5B58\u4E3A\u65B0 ID`);
        if (!unchanged) n.version = Math.max(old.version + 1, n.version);
        else n.version = old.version;
        if (!unchanged || n.group !== old.group || !isDeepStrictEqual(n.tags, old.tags))
          n.updated = Date.now();
      }
    }
    const index = new Map(graph.nodes.map((n) => [n.id, n]));
    const done = /* @__PURE__ */ new Set();
    let frozenBytes = 0;
    try {
      for (const n of graph.nodes) pin2(n);
    } catch (e) {
      error("size_limit", e instanceof Error ? e.message : "\u5FEB\u7167\u8FC7\u5927");
    }
  }
  const cap = checkCapacity({ ...graph, rev: existing.rev + 1 });
  issues.push(...cap.issues);
  return {
    graph,
    issues,
    valid: !issues.length,
    warnings: issues.length ? [] : lintGraph(graph).filter((w) => seen.has(w.nodeId)),
    bytes: cap.bytes,
    ...graphDiff(existing, issues.length ? existing : graph, seen)
  };
}

// src/store.ts
var runFile = promisify(execFile);
async function fingerprint(root, path) {
  validPath(path);
  const file = resolve(root, path);
  try {
    const target = await realpath(file);
    if (target !== file || relative(root, target).startsWith("../")) throw Error("\u4E0D\u80FD\u8DDF\u8E2A\u7B26\u53F7\u94FE\u63A5");
    const st = await lstat(target);
    if (!st.isFile() || st.size > 8 * 1024 * 1024) throw Error("\u8BF7\u9009\u62E9\u4E0D\u8D85\u8FC7 8 MiB \u7684\u666E\u901A\u6587\u4EF6");
    return createHash2("sha256").update(await readFile(target)).digest("hex");
  } catch (err) {
    if (err.code === "ENOENT") return "missing";
    throw err;
  }
}
async function inspectGraph(ws, graph, issues = []) {
  const head = await runFile("git", ["-C", ws.path, "rev-parse", "--short", "HEAD"], {
    timeout: 2500
  }).then((x) => x.stdout.trim()).catch(() => "");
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
  if (!Array.isArray(input.paths) || input.paths.length > 100)
    throw Error("\u6BCF\u4E2A\u8282\u70B9\u6700\u591A\u8DDF\u8E2A 100 \u4E2A\u6587\u4EF6");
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
    group: input.group,
    description: input.description,
    tags: input.tags,
    sources: input.sources,
    title,
    text,
    summary,
    kind,
    files,
    version: (old?.version ?? 0) + 1,
    parents: parents.map(({ from, mode }) => ({ from, mode })),
    created: old?.created ?? Date.now(),
    updated: old ? Date.now() : void 0,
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
var conflict = "\u753B\u5E03\u5DF2\u88AB\u5176\u4ED6\u7A97\u53E3\u4FEE\u6539\uFF0C\u8BF7\u8F7D\u5165\u6700\u65B0\u7248\u672C\u540E\u91CD\u8BD5\u6216\u53E6\u5B58\u8349\u7A3F\u3002";
var historySchema = `CREATE TABLE IF NOT EXISTS grove_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL,rev INTEGER NOT NULL, time INTEGER NOT NULL,action TEXT NOT NULL, data TEXT NOT NULL) STRICT;
 CREATE INDEX IF NOT EXISTS grove_history_project ON grove_history(project,id DESC);`;
var Store = class {
  db;
  path;
  constructor(path, readonlyMode = false) {
    this.path = path;
    this.db = new DatabaseSync(path, { readOnly: readonlyMode });
    this.db.exec("PRAGMA busy_timeout=3000");
    if (!readonlyMode)
      this.db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS grove_v1 (project TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL) STRICT;${historySchema}`);
  }
  raw(ws) {
    return this.db.prepare("SELECT rev,data FROM grove_v1 WHERE project=?").get(ws.path);
  }
  revision(ws) {
    return Number(
      this.db.prepare("SELECT rev FROM grove_v1 WHERE project=?").get(ws.path)?.rev ?? 0
    );
  }
  read(ws) {
    return this.readValidated(ws).graph;
  }
  readValidated(ws) {
    const row = this.raw(ws);
    if (!row) return { graph: newGraph(), issues: [] };
    try {
      const loaded = validateGraph(JSON.parse(row.data));
      if (loaded.graph.rev !== row.rev)
        loaded.issues.push({
          code: "rev_mismatch",
          level: "error",
          message: `\u8282\u70B9\u56FE\u7248\u672C ${loaded.graph.rev} \u4E0E\u6570\u636E\u5E93\u7248\u672C ${row.rev} \u4E0D\u4E00\u81F4\uFF0C\u4FEE\u590D\u5C06\u4EE5\u6570\u636E\u5E93\u4E3A\u51C6`
        });
      loaded.graph.rev = row.rev;
      return loaded;
    } catch {
      return {
        graph: { rev: row.rev, nodes: [] },
        issues: [
          {
            code: "invalid_json",
            level: "error",
            message: "\u539F\u56FE\u65E0\u6CD5\u89E3\u6790\u3002\u8BF7\u4E0B\u8F7D\u539F\u6587\u6216\u6062\u590D\u5386\u53F2\u5907\u4EFD\u3002"
          }
        ]
      };
    }
  }
  history(ws) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='grove_history'").get())
      return [];
    return this.db.prepare(
      "SELECT id,rev,time,action FROM grove_history WHERE project=? ORDER BY id DESC LIMIT 30"
    ).all(ws.path);
  }
  async state(ws) {
    const { graph, issues } = this.readValidated(ws);
    const cap = checkCapacity(graph);
    return {
      ...await inspectGraph(ws, graph, issues),
      history: this.history(ws),
      limits: cap.issues
    };
  }
  project(ws, query) {
    const { graph, issues } = this.readValidated(ws);
    return { ...queryGraph(graph, query), issues };
  }
  patch(ws, patches, options) {
    const base = this.read(ws);
    if (options.rev !== void 0 && options.rev !== base.rev) throw Error(conflict);
    const document = patchDocument(base, patches);
    return this.import(
      ws,
      document,
      { rev: options.rev, dryRun: options.dryRun !== false },
      "patch"
    );
  }
  migrate(ws, options) {
    const { graph, issues } = this.readValidated(ws);
    if (issues.length) throw Error("\u8BF7\u5148\u4FEE\u590D\u539F\u56FE\u518D\u8865\u5168\u5143\u6570\u636E");
    if (options.rev !== void 0 && options.rev !== graph.rev) throw Error(conflict);
    const suggestions = suggestMetadata(graph, options.nodeIds);
    const byId = new Map(suggestions.map((p) => [p.id, p]));
    const next = {
      ...graph,
      nodes: graph.nodes.map(
        (n) => byId.has(n.id) ? { ...n, ...byId.get(n.id), updated: Date.now() } : n
      )
    };
    const cap = checkCapacity({ ...next, rev: graph.rev + 1 });
    if (cap.issues.length) throw Error(cap.issues[0].message);
    const result = { rev: graph.rev, written: false, backup: 0, suggestions };
    if (options.dryRun !== false) return result;
    if (options.rev === void 0) throw Error("\u8865\u5168\u5143\u6570\u636E\u9700\u8981\u63D0\u4F9B\u9884\u89C8\u65F6\u7684 rev");
    if (!suggestions.length) return result;
    const saved = this.commit(ws, graph.rev, next, "migrate");
    return { ...result, written: true, rev: saved.graph.rev, backup: saved.backup };
  }
  backupGraph(ws, id) {
    if (!Number.isSafeInteger(id) || !id || id < 1) throw Error("\u8BF7\u6307\u5B9A\u6709\u6548\u7684 backup ID");
    const raw = this.original(ws, id);
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      throw Error("\u6B64\u5907\u4EFD\u4E0D\u662F\u6709\u6548\u7684 JSON\uFF0C\u8BF7\u4E0B\u8F7D\u539F\u6587\u540E\u4FEE\u590D");
    }
    const restore = validateGraph(value);
    if (restore.issues.length) throw Error("\u6B64\u5907\u4EFD\u5305\u542B\u635F\u574F\u8282\u70B9\uFF0C\u8BF7\u4E0B\u8F7D\u539F\u6587\u540E\u4FEE\u590D");
    return restore.graph;
  }
  restore(ws, options) {
    const { graph: base, issues } = this.readValidated(ws);
    if (options.rev !== void 0 && options.rev !== base.rev) throw Error(conflict);
    const graph = this.backupGraph(ws, options.backup);
    const cap = checkCapacity({ ...graph, rev: base.rev + 1 });
    if (cap.issues.length) throw Error(cap.issues[0].message);
    const result = {
      ...graphDiff(base, graph),
      rev: base.rev,
      nodes: graph.nodes.length,
      sourceBackup: options.backup,
      sourceRev: graph.rev,
      issues,
      written: false,
      backup: 0
    };
    if (options.dryRun !== false) return result;
    if (options.rev === void 0) throw Error("\u6062\u590D\u9700\u8981\u63D0\u4F9B\u9884\u89C8\u65F6\u7684 rev");
    if (!result.ids.length && !issues.length) return result;
    const saved = this.commit(ws, base.rev, graph, "undo");
    return { ...result, rev: saved.graph.rev, backup: saved.backup, written: true };
  }
  original(ws, backup) {
    const row = backup === void 0 ? this.raw(ws) : this.db.prepare("SELECT data FROM grove_history WHERE project=? AND id=?").get(ws.path, backup);
    if (!row) throw Error("\u672A\u627E\u5230\u539F\u56FE\u6216\u5907\u4EFD");
    return String(row.data);
  }
  export(ws, format = "json") {
    const { graph, issues } = this.readValidated(ws);
    if (issues.length) throw Error("\u8BF7\u5148\u4FEE\u590D\u56FE\uFF0C\u6216\u9009\u62E9\u4E0B\u8F7D\u539F\u59CB\u6570\u636E");
    return { rev: graph.rev, format, document: exportGraph(graph, format) };
  }
  import(ws, document, options = {}, action = "import") {
    const { graph: base, issues } = this.readValidated(ws);
    if (options.rev !== void 0 && options.rev !== base.rev) throw Error(conflict);
    const { graph, ...report } = importGraph(document, base, options);
    if (issues.length && options.mode !== "replace") {
      report.valid = false;
      report.issues.unshift({
        code: "needs_repair",
        level: "error",
        message: "\u539F\u56FE\u9700\u8981\u5148\u4FEE\u590D\uFF0C\u6216\u7528\u6709\u6548\u5907\u4EFD\u66FF\u6362"
      });
    }
    if (ws.id !== "offline")
      for (const n of graph.nodes) {
        const prev = base.nodes.find((old) => old.id === n.id);
        if (n.runs.some(
          (r) => !ws.sessionIds.includes(r.session) && !prev?.runs.some((old) => old.session === r.session)
        )) {
          report.valid = false;
          report.issues.push({
            level: "error",
            code: "foreign_run",
            nodeId: n.id,
            message: `${n.id} \u5F15\u7528\u4E86\u5176\u4ED6\u5DE5\u4F5C\u533A\u7684\u4F1A\u8BDD\u3002\u8DE8\u9879\u76EE\u5BFC\u5165\u8BF7\u6E05\u7A7A runs\u3002`
          });
        }
      }
    const result = {
      ...report,
      rev: base.rev,
      written: false,
      backup: 0
    };
    if (!options.dryRun && options.rev === void 0) throw Error("\u6B63\u5F0F\u5BFC\u5165\u9700\u8981\u63D0\u4F9B\u9884\u89C8\u65F6\u7684 rev");
    if (!report.valid || options.dryRun || !report.diff.length && !issues.length) return result;
    const saved = this.commit(ws, base.rev, graph, action);
    return { ...result, written: true, backup: saved.backup, rev: saved.graph.rev };
  }
  async change(ws, rev, a) {
    const loaded = this.readValidated(ws);
    let graph = loaded.graph;
    if (rev !== graph.rev) throw Error(conflict);
    if (loaded.issues.length && a.type !== "repair" && a.type !== "undo")
      throw Error("\u539F\u56FE\u9700\u8981\u4FEE\u590D\uFF0C\u6682\u65F6\u53EA\u8BFB\u3002\u8BF7\u5148\u4E0B\u8F7D\u539F\u6587\u6216\u786E\u8BA4\u4FEE\u590D\u3002");
    switch (a.type) {
      case "repair":
        if (!loaded.issues.length || !graph.nodes.length && loaded.issues.some((i) => i.code !== "rev_mismatch" && i.code !== "invalid_rev"))
          throw Error("\u6CA1\u6709\u53EF\u5B89\u5168\u4FEE\u590D\u7684\u8282\u70B9\uFF0C\u8BF7\u7528\u5907\u4EFD\u66FF\u6362");
        break;
      case "undo": {
        graph = this.backupGraph(ws, a.backup);
        break;
      }
      case "create":
        await writeNode(ws, graph, a.input, void 0, a.position);
        break;
      case "edit":
        await writeNode(ws, graph, a.input, getNode(graph, a.id), void 0, a.recheck);
        break;
      case "batch": {
        if (!Array.isArray(a.ids) || !a.ids.length) throw Error("\u5148\u9009\u62E9\u8282\u70B9");
        for (const id of a.ids) {
          const n = getNode(graph, id);
          if (a.group !== void 0) n.group = field(a.group, 80);
          if (a.tags !== void 0) n.tags = [...new Set(a.tags.map((t) => field(t, 64)))];
          n.updated = Date.now();
        }
        break;
      }
      case "delete":
      case "remove": {
        const ids = a.type === "delete" ? [a.id] : a.ids;
        if (!Array.isArray(ids) || !ids.length) throw Error("\u5148\u9009\u62E9\u8282\u70B9");
        ids.forEach((id) => getNode(graph, id));
        const remove = descendants(graph, ids);
        if (remove.size > new Set(ids).size && (a.type === "delete" || a.cascade !== true))
          throw Error("\u4ECD\u88AB\u5F15\u7528\u3002\u8BF7\u5148\u79FB\u9664\u4E0B\u6E38\u5F15\u7528\u6216\u52FE\u9009\u7EA7\u8054\u5220\u9664");
        graph.nodes = graph.nodes.filter((n) => !remove.has(n.id));
        break;
      }
      case "move":
        for (const [id, p] of Object.entries(a.positions))
          Object.assign(getNode(graph, id), point(p));
        break;
      case "run": {
        if (!ws.sessionIds.includes(a.session)) throw Error("\u8BE5\u4F1A\u8BDD\u4E0D\u5C5E\u4E8E\u5F53\u524D\u5DE5\u4F5C\u533A");
        const n = getNode(graph, a.id);
        n.runs = [
          { session: a.session, time: Date.now(), digest: field(a.digest, 64) },
          ...n.runs.filter((r) => r.session !== a.session)
        ].slice(0, 100);
        break;
      }
      default:
        throw Error("\u4E0D\u652F\u6301\u7684\u64CD\u4F5C");
    }
    return this.commit(ws, rev, graph, a.type).graph;
  }
  commit(ws, rev, input, action) {
    if (!Number.isSafeInteger(rev) || rev < 0 || rev >= Number.MAX_SAFE_INTEGER)
      throw Error("\u6570\u636E\u5E93\u7248\u672C\u53F7\u5F02\u5E38");
    const { graph, issues } = validateGraph({ ...input, rev: rev + 1 });
    if (issues.length) throw Error(issues[0].message);
    const shrinking = ["delete", "edit", "remove", "repair"].includes(action);
    const cap = checkCapacity(graph, shrinking ? this.read(ws) : void 0);
    if (cap.issues.length) throw Error(cap.issues[0].message);
    const data = JSON.stringify(graph);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.raw(ws);
      if ((row?.rev ?? 0) !== rev) throw Error(conflict);
      const backup = Number(
        this.db.prepare("INSERT INTO grove_history(project,rev,time,action,data) VALUES(?,?,?,?,?)").run(ws.path, rev, Date.now(), action, row?.data ?? JSON.stringify(newGraph())).lastInsertRowid
      );
      if (row)
        this.db.prepare("UPDATE grove_v1 SET rev=?,data=? WHERE project=? AND rev=?").run(graph.rev, data, ws.path, rev);
      else
        this.db.prepare("INSERT INTO grove_v1(project,rev,data) VALUES(?,?,?)").run(ws.path, graph.rev, data);
      this.db.prepare(
        "DELETE FROM grove_history WHERE project=? AND id NOT IN (SELECT id FROM grove_history WHERE project=? ORDER BY id DESC LIMIT 30)"
      ).run(ws.path, ws.path);
      this.db.exec("COMMIT");
      return { graph, backup };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  close() {
    this.db.close();
  }
};

// src/cli.ts
var help = `grove validate|export|import|patch|read|history|restore|migrate [--project PATH] [--db FILE]
  validate [--input FILE|-]   Check a document or the stored graph
  read [--input FILE|-]       Query with a JSON object (filters, fields, offset, limit)
  export [--format json|markdown] [--output FILE] [--raw] [--backup ID]
  import --input FILE|- [--dry-run] [--rev N] [--layout] [--replace]
  patch --input FILE|- [--dry-run | --rev N]  Preview a patch object or array; --rev commits
  history                     List the last 30 pre-write backups
  restore --backup ID [--dry-run | --rev N]  Preview or restore a backup
  migrate [--dry-run | --rev N]  Suggest or fill missing groups and tags
  Default project: current directory. Default profile: DSH_PROFILE_DIR or DSH_HOME/profiles/web.`;
function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: "string" },
      project: { type: "string" },
      format: { type: "string" },
      input: { type: "string" },
      output: { type: "string" },
      rev: { type: "string" },
      backup: { type: "string" },
      raw: { type: "boolean" },
      layout: { type: "boolean" },
      replace: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean" }
    }
  });
  const [cmd] = positionals;
  if (v.help || !cmd || cmd === "help") {
    console.log(help);
    return;
  }
  if (positionals.length !== 1 || !["import", "export", "validate", "history", "restore", "migrate", "patch", "read"].includes(
    cmd
  ))
    throw Error(help);
  if (v.format && !["json", "markdown", "md"].includes(v.format))
    throw Error("format: json / markdown");
  const db = resolve2(
    v.db ?? join(
      process.env.DSH_PROFILE_DIR || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "profiles", "web"),
      "grove",
      "graph.sqlite"
    )
  );
  const ws = { id: "offline", title: "", path: resolve2(v.project ?? process.cwd()), sessionIds: [] };
  const input = v.input ? readFileSync(v.input === "-" ? 0 : resolve2(v.input), "utf8") : void 0;
  const rev = v.rev !== void 0 ? Number(v.rev) : void 0;
  const backup = v.backup === void 0 ? void 0 : Number(v.backup);
  for (const num of [rev, backup])
    if (num !== void 0 && (!Number.isSafeInteger(num) || num < 0))
      throw Error("rev \u4E0E backup \u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  if (cmd === "validate" && input !== void 0 && !v.db && !v.project) {
    const { graph, ...report } = importGraph(input);
    print({ ...report, nodes: graph.nodes.length });
    if (!report.valid) process.exitCode = 1;
    return;
  }
  const dry = !!v["dry-run"] || cmd === "validate" || cmd === "patch" && rev === void 0;
  if (["import", "patch"].includes(cmd) && input === void 0)
    throw Error("\u8BF7\u7528 --input \u63D0\u4F9B\u8F93\u5165\u6587\u6863");
  if (v["dry-run"] && !["import", "patch", "validate", "restore", "migrate"].includes(cmd))
    throw Error("\u5F53\u524D\u64CD\u4F5C\u4E0D\u652F\u6301 --dry-run");
  const empty = !existsSync(db);
  if (empty && cmd !== "import" && !(cmd === "validate" && input !== void 0))
    throw Error("\u6CA1\u6709\u627E\u5230\u56FE\u6570\u636E\u5E93\uFF0C\u8BF7\u68C0\u67E5 --db");
  const writable = ["restore", "import", "patch", "migrate"].includes(cmd) && !dry;
  if (empty && writable) {
    const preview = importGraph(input, newGraph());
    if (!preview.valid) {
      const { graph, ...report } = preview;
      print(report);
      process.exitCode = 1;
      return;
    }
    mkdirSync(dirname(db), { recursive: true, mode: 448 });
  }
  const store = new Store(empty && !writable ? ":memory:" : db, !empty && !writable);
  return (async () => {
    try {
      if (cmd === "read") {
        const query = JSON.parse(input ?? "{}");
        if (!query || Array.isArray(query) || typeof query !== "object")
          throw Error("\u67E5\u8BE2\u9700\u8981 JSON \u5BF9\u8C61");
        print(store.project(ws, query));
        return;
      }
      if (cmd === "patch") {
        const patch = JSON.parse(input);
        const result2 = store.patch(ws, Array.isArray(patch) ? patch : patch?.patches ?? [patch], {
          rev,
          dryRun: dry
        });
        print(result2);
        if (!result2.valid) process.exitCode = 1;
        return;
      }
      const base = store.readValidated(ws);
      if (cmd === "history") {
        print({ rev: base.graph.rev, history: store.history(ws) });
        return;
      }
      if (cmd === "restore" || cmd === "migrate") {
        if (!dry && rev === void 0) throw Error(`${cmd} \u9700\u8981 --dry-run \u9884\u89C8\u6216\u63D0\u4F9B --rev`);
        print(
          cmd === "restore" ? store.restore(ws, { rev, backup, dryRun: dry }) : store.migrate(ws, { rev, dryRun: dry })
        );
        return;
      }
      if (cmd === "export") {
        const document = v.raw || backup !== void 0 ? store.original(ws, backup) : store.export(ws, v.format === "md" || v.format === "markdown" ? "markdown" : "json").document;
        if (v.output && v.output !== "-")
          writeFileSync(v.output, document, { mode: 384, flag: "wx" });
        else process.stdout.write(document);
        return;
      }
      if (input === void 0) {
        const issues = [...base.issues, ...checkCapacity(base.graph).issues];
        print({
          valid: !issues.length,
          rev: base.graph.rev,
          nodes: base.graph.nodes.length,
          warnings: lintGraph(base.graph),
          issues
        });
        if (issues.length) process.exitCode = 1;
        return;
      }
      if ((v.replace || base.graph.rev > 0) && !dry && rev === void 0)
        throw Error("\u66F4\u65B0\u5DF2\u6709\u56FE\u6216\u66FF\u6362\u6574\u56FE\u8BF7\u63D0\u4F9B --rev \u9884\u89C8\u7248\u672C\u53F7");
      const result = store.import(ws, input, {
        dryRun: dry,
        rev: rev ?? base.graph.rev,
        mode: v.replace ? "replace" : "merge",
        autoLayout: v.layout
      });
      print(result);
      if (!result.valid) process.exitCode = 1;
    } finally {
      store.close();
    }
  })();
}
try {
  await main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
