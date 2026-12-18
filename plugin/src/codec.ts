import { createHash } from 'node:crypto'
import { validateGraph, type Graph, type GraphIssue, type Node, type Validation } from './graph.ts'

export type ImportReport = Validation & {
  added: number
  replaced: number
  skipped: number
  diff: string[]
}
function stableId(value: string): string {
  return 'n_' + createHash('sha256').update(value).digest('hex').slice(0, 20)
}
export function exportGraph(graph: Graph, format: 'json' | 'markdown' = 'json'): string {
  const json = JSON.stringify(graph, null, 2)
  if (format === 'json') return json + '\n'
  return `---\nname: grove-graph\ndescription: Grove knowledge graph export\nformat: grove-graph-v1\n---\n\n# Grove graph export\n\n\n\`\`\`json\n${json}\n\`\`\`\n`
}
function parseInput(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const match = trimmed.match(/```json\s*([\s\S]*?)```/i)
  if (match) return JSON.parse(match[1])
  throw Error('导入文件需要 Grove JSON，或包含 JSON 代码块的 Markdown')
}
function withStableIds(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const graph = value as Record<string, unknown>
  if (!Array.isArray(graph.nodes)) return value
  return {
    ...graph,
    nodes: graph.nodes.map(node => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return node
      const item = node as Record<string, unknown>
      if (typeof item.id === 'string' && item.id) return item
      return { ...item, id: stableId(JSON.stringify([item.kind, item.title, item.text, item.parents])) }
    }),
  }
}
export function importGraph(text: string, existing?: Graph): ImportReport {
  const source = validateGraph(withStableIds(parseInput(text)))
  const base = existing ?? { rev: 0, nodes: [] }
  const byId = new Map(base.nodes.map((node) => [node.id, node]))
  let added = 0,
    replaced = 0,
    skipped = 0
  for (const node of source.graph.nodes) {
    const id = node.id || stableId(JSON.stringify([node.kind, node.title, node.text, node.parents]))
    const value: Node = { ...node, id }
    if (byId.has(id)) {
      byId.set(id, value)
      replaced++
    } else {
      byId.set(id, value)
      added++
    }
  }
  const graph: Graph = { rev: Math.max(base.rev, source.graph.rev), nodes: [...byId.values()] }
  const checked = validateGraph(graph)
  const diff = [
    added ? `新增 ${added} 个节点` : '',
    replaced ? `替换 ${replaced} 个节点` : '',
    skipped ? `跳过 ${skipped} 个节点` : '',
    ...source.issues.map((issue) => issue.message),
  ].filter(Boolean)
  return { ...checked, added, replaced, skipped, diff }
}
export function validateSerialized(text: string): { graph: Graph; issues: GraphIssue[] } {
  try {
    return validateGraph(parseInput(text))
  } catch (error) {
    return {
      graph: { rev: 0, nodes: [] },
      issues: [
        {
          level: 'error',
          code: 'invalid_input',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    }
  }
}
