import {
  labels,
  validPath,
  type Node,
  type Edge,
  type Part,
  type Source,
  type GraphIssue,
  type Validation,
} from './graph.ts'
export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function integer(v: unknown, min = 0): v is number {
  return Number.isSafeInteger(v) && Number(v) >= min
}
function coord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1_000_000
}
function str(v: unknown, limit = 200): v is string {
  return typeof v === 'string' && v.length <= limit
}
export function isId(v: unknown): v is string {
  return (
    str(v) &&
    v.trim() === v &&
    !!v &&
    !/[\u0000-\u001f]/.test(v) &&
    !Object.hasOwn(Object.prototype, v) &&
    v !== 'prototype'
  )
}
function hasFiles(v: unknown) {
  if (!Array.isArray(v) || v.length > 100) return false
  return v.every((f) => {
    if (!record(f) || typeof f.path !== 'string' || !str(f.hash, 128) || !f.hash) return false
    try {
      validPath(f.path)
      return true
    } catch {
      return false
    }
  })
}
function isPart(n: unknown): n is Part & Record<string, unknown> {
  return (
    record(n) &&
    isId(n.id) &&
    str(n.kind) &&
    Object.hasOwn(labels, n.kind) &&
    str(n.title, 100) &&
    !!n.title.trim() &&
    !/[\r\n]/.test(n.title) &&
    typeof n.text === 'string' &&
    str(n.summary, 8192) &&
    integer(n.version, 1) &&
    hasFiles(n.files) &&
    (n.abbreviated === undefined || typeof n.abbreviated === 'boolean')
  )
}
function isSource(s: unknown): s is Source {
  return (
    record(s) &&
    isId(s.session) &&
    integer(s.first) &&
    integer(s.last) &&
    s.first <= s.last &&
    integer(s.firstTurn) &&
    integer(s.lastTurn) &&
    s.firstTurn <= s.lastTurn &&
    (s.title === undefined || str(s.title, 256)) &&
    (s.draft === undefined || isId(s.draft)) &&
    (s.parent === undefined || isId(s.parent))
  )
}
function nodeShape(n: unknown): n is Node {
  if (!record(n) || !isPart(n) || !integer(n.created) || !coord(n.x) || !coord(n.y)) return false
  if (n.kind !== 'task' && !n.text.trim()) return false
  if (
    !Array.isArray(n.runs) ||
    n.runs.length > 100 ||
    !n.runs.every((r) => record(r) && isId(r.session) && integer(r.time) && str(r.digest, 64))
  )
    return false
  if (
    n.kind === 'snapshot'
      ? !Array.isArray(n.frozen) || !n.frozen.every((f) => isPart(f) && f.id !== n.id)
      : n.frozen !== undefined || n.previous !== undefined
  )
    return false
  if (
    (n.updated !== undefined && !integer(n.updated)) ||
    (n.description !== undefined && !str(n.description, 8192)) ||
    (n.group !== undefined && !str(n.group, 80)) ||
    (n.tags !== undefined &&
      (!Array.isArray(n.tags) ||
        n.tags.length > 32 ||
        !n.tags.every((t) => str(t, 64) && t.trim())))
  )
    return false
  if (
    n.sources !== undefined &&
    (!Array.isArray(n.sources) || n.sources.length > 100 || !n.sources.every(isSource))
  )
    return false
  if (n.skillHeader !== undefined && (n.kind !== 'skill' || !str(n.skillHeader, 16384)))
    return false
  return true
}
// The returned view is safe to render. A nonempty issue list prevents ordinary writes.
export function validateGraph(input: unknown): Validation {
  const issues: GraphIssue[] = []
  function issue(code: string, message: string, nodeId?: string) {
    issues.push({ code, message, level: 'error', ...(nodeId ? { nodeId } : {}) })
  }
  const obj = record(input) ? input : {}
  const rev = integer(obj.rev) ? obj.rev : 0
  if (rev !== obj.rev) issue('invalid_rev', 'rev 必须是非负整数')
  const nodes: Node[] = [],
    index = new Map<string, Node>()
  if (!Array.isArray(obj.nodes)) issue('invalid_nodes', 'nodes 必须是数组')
  else
    for (const [i, value] of obj.nodes.entries()) {
      const id = record(value) && isId(value.id) ? value.id : undefined
      if (!nodeShape(value)) {
        issue('invalid_node', `第 ${i + 1} 个节点 ${id ?? ''} 字段或快照损坏，已隔离`, id)
        continue
      }
      if (index.has(value.id)) {
        issue('duplicate_id', `ID 重复：${value.id}`, value.id)
        continue
      }
      const n = { ...value, parents: [] as Edge[] }
      if (!Array.isArray(value.parents))
        issue('invalid_parents', `${n.id} 的 parents 不是数组`, n.id)
      else
        for (const e of value.parents) {
          if (
            !record(e) ||
            !isId(e.from) ||
            typeof e.mode !== 'string' ||
            !['full', 'summary', 'off'].includes(e.mode) ||
            n.parents.length >= 64 ||
            n.parents.some((p) => p.from === e.from)
          ) {
            issue('invalid_edge', `${n.id} 的上游重复、格式错误或多于 64 条`, n.id)
            continue
          }
          n.parents.push({ from: e.from, mode: e.mode as Edge['mode'] })
        }
      nodes.push(n)
      index.set(n.id, n)
    }
  const active = new Set<string>(),
    done = new Set<string>()
  function visit(n: Node) {
    if (done.has(n.id)) return
    active.add(n.id)
    n.parents = n.parents.filter((e) => {
      const target = index.get(e.from)
      if (!target) {
        issue('broken_edge', `${n.id} 的上游 ${e.from} 不存在，已隔离连线`, n.id)
        return false
      }
      if (active.has(target.id)) {
        issue('cycle', `循环引用 ${n.id} → ${e.from}，已隔离该边`, n.id)
        return false
      }
      if (e.mode === 'summary' && !target.summary.trim() && !n.frozen) {
        issue('no_summary', `${e.from} 缺少摘要，已暂停引用`, n.id)
        e.mode = 'off'
      }
      visit(target)
      return true
    })
    if (n.previous !== undefined) {
      const prev = index.get(n.previous)
      if (!prev || prev.kind !== 'snapshot' || active.has(prev.id) || prev.version >= n.version) {
        issue('bad_version', `${n.id} 的历史快照引用无效`, n.id)
        delete n.previous
      } else visit(prev)
    }
    active.delete(n.id)
    done.add(n.id)
  }
  for (const n of nodes) visit(n)
  return { graph: { rev, nodes }, issues }
}
