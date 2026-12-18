import type { Graph, Node } from './graph.ts'

export type Suggestion = { id: string; group?: string; tags?: string[] }
export function selectedNodes(graph: Graph, ids?: string[]) {
  if (ids === undefined) return graph.nodes
  if (!Array.isArray(ids) || !ids.length || ids.length > 500)
    throw Error('nodeIds 需要 1–500 个节点 ID')
  const wanted = new Set(ids)
  const nodes = graph.nodes.filter((n) => wanted.has(n.id))
  if (nodes.length !== wanted.size) throw Error('nodeIds 含有不存在的节点')
  return nodes
}

// A local, deterministic proposal, deliberately independent of the graph's
// storage order. No prompt, run content or generated provenance is needed.
export function suggestMetadata(graph: Graph, ids?: string[]): Suggestion[] {
  const index = new Map(graph.nodes.map((n) => [n.id, n]))
  const parent = (node: Node) => index.get(node.parents[0]?.from)
  const groups = new Map<string, string>()
  function group(n: Node): string {
    const known = groups.get(n.id)
    if (known) return known
    const p = parent(n)
    // A root describes the whole project; its direct children start branches.
    const value = n.group?.trim() || (p && parent(p) ? group(p) : n.title.trim().slice(0, 80))
    groups.set(n.id, value)
    return value
  }
  const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })
  const skip = new Set([
    '项目',
    '模块',
    '工作',
    '记录',
    '关于',
    '分析',
    '以及',
    '进行',
    '我们',
    '当前',
    '使用',
    'the',
    'and',
    'for',
    'with',
    'from',
  ])
  function topics(n: Node) {
    const tags = new Map<string, string>()
    for (const { segment, isWordLike } of words.segment(`${n.title} ${n.summary.slice(0, 256)}`)) {
      const key = segment.toLowerCase()
      if (!isWordLike || key.length < 2 || key.length > 64 || skip.has(key) || /^\d+$/.test(key))
        continue
      if (!tags.has(key)) tags.set(key, segment)
      if (tags.size === 3) break
    }
    return tags.size ? [...tags.values()] : [group(n).slice(0, 64)]
  }
  return selectedNodes(graph, ids).flatMap((n) => {
    const patch: Suggestion = { id: n.id }
    if (!n.group?.trim()) patch.group = group(n)
    if (!n.tags?.length) patch.tags = topics(n)
    return patch.group || patch.tags ? [patch] : []
  })
}
