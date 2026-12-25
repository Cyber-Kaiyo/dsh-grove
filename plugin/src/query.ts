import { labels, limitNodes, type Graph, type Node } from './graph.ts'
import { selectedNodes } from './metadata.ts'

export type Query = {
  nodeIds?: string[]
  summaryOnly?: boolean
  tag?: string
  group?: string
  kind?: string
  updatedSince?: number
  offset?: number
  limit?: number
  fields?: string[]
  includeText?: boolean
  maxTextChars?: number
  maxSummaryChars?: number
}

const compact = ['id', 'title', 'kind', 'version', 'parents', 'summary', 'group', 'tags', 'updated']
const fields = new Set([
  ...compact,
  'description',
  'created',
  'text',
  'x',
  'y',
  'files',
  'runs',
  'sources',
  'previous',
  'skillHeader',
  'frozen',
])

function bounded(key: string, value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error(`${key} 需要 ${min}–${max} 的整数`)
  return value
}

export function queryGraph(graph: Graph, q: Query) {
  const offset = bounded('offset', q.offset ?? 0, 0, Number.MAX_SAFE_INTEGER)
  const limit = bounded('limit', q.limit ?? limitNodes, 1, limitNodes)
  const since = bounded('updatedSince', q.updatedSince ?? 0, 0, Number.MAX_SAFE_INTEGER)
  const summarySize = bounded(
    'maxSummaryChars',
    q.maxSummaryChars ?? (q.summaryOnly ? 240 : 8192),
    0,
    8192,
  )
  if (q.maxTextChars !== undefined) bounded('maxTextChars', q.maxTextChars, 0, 131072)
  if (q.kind !== undefined && !Object.hasOwn(labels, q.kind)) throw Error('kind 无效')
  if (
    q.fields !== undefined &&
    (!Array.isArray(q.fields) || !q.fields.length || q.fields.some((k) => !fields.has(k)))
  )
    throw Error('fields 含有未知字段或为空')
  const selected = selectedNodes(graph, q.nodeIds).filter(
    (n) =>
      (q.tag === undefined || n.tags?.includes(q.tag)) &&
      (q.group === undefined || (n.group ?? '') === q.group) &&
      (q.kind === undefined || n.kind === q.kind) &&
      (n.updated ?? n.created) >= since,
  )
  const keys = new Set(q.fields ?? (q.summaryOnly ? compact : fields))
  if (q.includeText) keys.add('text')
  if (q.includeText === false) keys.delete('text')
  // A frozen context also contains entire upstream bodies, outside any text budget.
  if (q.includeText === false || q.maxTextChars !== undefined || q.summaryOnly)
    keys.delete('frozen')
  const nodes = selected.slice(offset, offset + limit).map((n) => {
    const out: Record<string, unknown> = {}
    for (const key of keys) {
      const value = key === 'updated' ? (n.updated ?? n.created) : n[key as keyof Node]
      if (value === undefined) continue
      const size = key === 'text' ? q.maxTextChars : key === 'summary' ? summarySize : undefined
      if (size !== undefined && typeof value === 'string' && value.length > size) {
        out[key] = value.slice(0, size).replace(/[\uD800-\uDBFF]$/, '')
        out[key + 'Truncated'] = true
      } else out[key] = value
    }
    return out
  })
  const next = offset + nodes.length
  return {
    graph: { rev: graph.rev, nodes },
    total: graph.nodes.length,
    matched: selected.length,
    offset,
    returned: nodes.length,
    nextOffset: next < selected.length ? next : null,
  }
}
