import { createHash } from 'node:crypto'
import {
  collect,
  labels,
  layout,
  limitNodes,
  limitBytes,
  newGraph,
  type Graph,
  type GraphIssue,
  type Node,
  type Validation,
} from './graph.ts'
import { validateGraph, record, isId } from './validation.ts'
import { isDeepStrictEqual } from 'node:util'
export type ImportOptions = { mode?: 'merge' | 'replace'; autoLayout?: boolean }
export type ImportReport = Validation & {
  added: number
  replaced: number
  removed: number
  skipped: number
  diff: string[]
  valid: boolean
  bytes: number
}
export function exportGraph(graph: Graph, format: 'json' | 'markdown' = 'json') {
  const json = JSON.stringify(graph, null, 2) + '\n'
  if (format === 'json') return json
  if (format !== 'markdown') throw Error('仅支持 json 或 markdown')
  const sections = graph.nodes.map(
    (n) =>
      `## ${n.title} · ${labels[n.kind]}\n\nID: ${n.id} · v${n.version} · 上游：${n.parents.map((p) => p.from).join('、') || '无'}\n\n${n.summary ? n.summary + '\n\n' : ''}${n.text}`,
  )
  return `# Grove 知识树 · ${graph.nodes.length} 个节点\n\n${sections.join('\n\n')}\n\n## 可重新导入的数据\n\n<!-- grove-graph-v1 -->\n\`\`\`json\n${json}\`\`\`\n`
}
export function parseInput(text: string): unknown {
  if (typeof text !== 'string' || !text.trim()) throw Error('请提供图文档')
  const value = text.trim().replace(/\r\n/g, '\n'),
    marker = '\n<!-- grove-graph-v1 -->\n'
  if (value.startsWith('{') || value.startsWith('[')) return JSON.parse(value)
  const block = value
    .slice(value.lastIndexOf(marker) + 1)
    .match(/^```(?:json|grove)[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/im)
  if (block) return JSON.parse(block[1])
  throw Error('导入需要 Grove JSON 或 Markdown 中的 JSON 代码块')
}
export function checkCapacity(graph: Graph, previous?: Graph) {
  const bytes = Buffer.byteLength(JSON.stringify(graph)),
    issues: GraphIssue[] = []
  if (graph.nodes.length > limitNodes && (!previous || graph.nodes.length >= previous.nodes.length))
    issues.push({ level: 'error', code: 'node_limit', message: '每个工作区最多 500 个节点' })
  if (bytes > limitBytes && (!previous || bytes >= Buffer.byteLength(JSON.stringify(previous))))
    issues.push({ level: 'error', code: 'size_limit', message: '画布超过 16 MiB，仅允许继续减小体积' })
  return { bytes, issues }
}
function stableId(item: Record<string, unknown>) {
  return (
    'n_' +
    createHash('sha256')
      .update(JSON.stringify([item.kind, item.title, item.text, item.parents]))
      .digest('hex')
      .slice(0, 20)
  )
}
export function importGraph(
  text: string,
  existing: Graph = newGraph(),
  options: ImportOptions = {},
): ImportReport {
  const issues: GraphIssue[] = [],
    diff: string[] = []
  const error = (code: string, message: string) => issues.push({ level: 'error', code, message })
  let source: unknown
  try {
    source = parseInput(text)
  } catch (e) {
    error('invalid_input', e instanceof Error ? e.message : '文档无效')
  }
  const raw = record(source) ? source : {}
  if (!Array.isArray(raw.nodes)) error('invalid_nodes', '请提供 nodes 数组')
  if (raw.rev !== undefined && (!Number.isSafeInteger(raw.rev) || Number(raw.rev) < 0))
    error('invalid_rev', 'rev 无效')
  if (options.mode !== undefined && !['merge', 'replace'].includes(options.mode))
    error('bad_mode', '无效的导入方式')
  const before = new Map(existing.nodes.map((n) => [n.id, n]))
  const after = new Map<string, unknown>(options.mode === 'replace' ? [] : before)
  const seen = new Set<string>(),
    freeze = new Set<string>(),
    place = new Set<string>()
  const rows = Array.isArray(raw.nodes) ? raw.nodes : []
  if (rows.length > limitNodes) error('node_limit', '一次最多导入 500 个节点')
  for (const [i, n] of rows.slice(0, limitNodes).entries()) {
    if (!record(n)) {
      error('invalid_node', `第 ${i + 1} 个节点必须是对象`)
      continue
    }
    const id = n.id === undefined ? stableId(n) : n.id
    if (!isId(id) || seen.has(id)) {
      error('duplicate_id', `第 ${i + 1} 个节点 ID 无效或重复：${typeof id === 'string' ? id : '?'} `)
      continue
    }
    seen.add(id)
    const old = before.get(id)
    if ((n.x === undefined) !== (n.y === undefined))
      error('invalid_position', `${id} 必须同时提供 x 和 y`)
    const item: Record<string, unknown> = {
      kind: 'note',
      summary: '',
      text: '',
      created: Date.now(),
      runs: [],
      parents: [],
      files: [],
      version: 1,
      x: 0,
      y: 0,
      ...old,
      ...n,
      id,
    }
    if (!old && n.x === undefined && n.y === undefined) place.add(id)
    if (Array.isArray(item.parents))
      item.parents = item.parents.map((p) =>
        typeof p === 'string' ? { from: p, mode: 'full' } : record(p) ? { mode: 'full', ...p } : p,
      )
    if (item.kind === 'snapshot' && item.frozen === undefined) {
      item.frozen = []
      freeze.add(id)
    }
    if (old && old.kind !== item.kind) error('kind_conflict', `${id} 已有其他类型，请换用新 ID`)
    if (typeof item.text === 'string' && item.text.length > 131072 && old?.text !== item.text)
      error('text_limit', `${id} 正文超过 131072 字符`)
    after.set(id, item)
  }
  if (after.size > limitNodes) error('node_limit', '合并后超过 500 个节点')
  const { graph, issues: bad } = validateGraph({
    rev: existing.rev,
    nodes: after.size > limitNodes ? [] : [...after.values()],
  })
  issues.push(...bad)
  let added = 0,
    replaced = 0,
    skipped = 0,
    removed = 0
  if (!issues.length) {
    const order = layout(graph)
    const pinned = graph.nodes.filter((n) => !place.has(n.id))
    for (const n of graph.nodes) {
      if (options.autoLayout || place.has(n.id)) {
        Object.assign(n, order[n.id])
        if (!options.autoLayout) {
          while (pinned.some((m) => Math.abs(m.x - n.x) < 240 && Math.abs(m.y - n.y) < 132)) n.x += 264
          pinned.push(n)
        }
      }
      const old = before.get(n.id)
      if (old && !isDeepStrictEqual(old, n)) {
        const unchanged = isDeepStrictEqual(
          { ...old, x: n.x, y: n.y, runs: n.runs, group: n.group, tags: n.tags, version: n.version },
          { ...n, group: n.group, tags: n.tags },
        )
        if (old.frozen && (!unchanged || n.version !== old.version))
          error('locked_snapshot', `快照 ${n.id} 已锁定，请另存为新 ID`)
        if (!unchanged) n.version = Math.max(old.version + 1, n.version)
        else n.version = old.version
      }
    }
    // Freeze in topological order, including when parents occur later in the document.
    const index = new Map(graph.nodes.map((n) => [n.id, n]))
    const done = new Set<string>()
    let frozenBytes = 0
    function pin(n: Node) {
      if (done.has(n.id)) return
      done.add(n.id)
      for (const e of n.parents) pin(index.get(e.from)!)
      if (freeze.has(n.id)) {
        delete n.frozen
        n.frozen = collect(graph, n.id).filter((p) => p.id !== n.id)
        frozenBytes += Buffer.byteLength(JSON.stringify(n.frozen))
        if (frozenBytes > limitBytes) throw Error('锁定快照后图超过 16 MiB')
      }
    }
    try {
      for (const n of graph.nodes) pin(n)
    } catch (e) {
      error('size_limit', e instanceof Error ? e.message : '快照过大')
    }
    for (const n of graph.nodes) {
      const prev = before.get(n.id)
      if (!prev) {
        added++
        diff.push(`+ ${n.title} [${n.id}]`)
      } else if (!isDeepStrictEqual(n, prev)) {
        replaced++
        diff.push(`~ ${n.title} [${n.id}]`)
      } else if (seen.has(n.id)) skipped++
    }
    for (const [id, n] of before)
      if (!index.has(id)) {
        removed++
        diff.push(`− ${n.title} [${id}]`)
      }
  }
  const cap = checkCapacity({ ...graph, rev: existing.rev + 1 })
  issues.push(...cap.issues)
  return {
    graph,
    issues,
    valid: !issues.length,
    bytes: cap.bytes,
    added,
    replaced,
    removed,
    skipped,
    diff,
  }
}
export function validateSerialized(text: string): Validation {
  const { graph, issues } = importGraph(text)
  if (!issues.length) {
    const raw = parseInput(text)
    if (record(raw) && typeof raw.rev === 'number') graph.rev = raw.rev
  }
  return { graph, issues }
}
