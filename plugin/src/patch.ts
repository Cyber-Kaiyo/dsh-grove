import { getNode, limitNodes, type Graph } from './graph.ts'
import { isId, record } from './validation.ts'

const setters = {
  setTitle: 'title',
  setSummary: 'summary',
  setDescription: 'description',
  setTags: 'tags',
  setGroup: 'group',
  setParents: 'parents',
} as const
const allowed = new Set(['nodeId', 'appendText', 'replaceText', ...Object.keys(setters)])

// Only produce a sparse merge document. The normal importer still owns snapshot locks,
// version bumps, parent validation, capacity checks, history and the final CAS.
export function patchDocument(graph: Graph, patches: unknown) {
  if (!Array.isArray(patches) || !patches.length || patches.length > limitNodes)
    throw Error('patches 需要 1–500 条修改')
  const changes = new Map<string, Record<string, unknown>>()
  for (const patch of patches) {
    if (!record(patch) || !isId(patch.nodeId)) throw Error('每条修改都需要 nodeId')
    const id = patch.nodeId
    if (
      !Object.keys(patch).some((k) => k !== 'nodeId') ||
      Object.keys(patch).some((k) => !allowed.has(k))
    )
      throw Error(`${id} 修改为空或含有未知操作`)
    const original = getNode(graph, id)
    const row: Record<string, unknown> = changes.get(id) ?? { id }
    for (const [op, field] of Object.entries(setters))
      if (Object.hasOwn(patch, op)) row[field] = patch[op]
    let text = typeof row.text === 'string' ? row.text : original.text
    if (patch.replaceText !== undefined) {
      const edit = patch.replaceText
      if (
        !record(edit) ||
        typeof edit.from !== 'string' ||
        !edit.from ||
        typeof edit.to !== 'string'
      )
        throw Error('replaceText 需要非空 from 和字符串 to')
      const at = text.indexOf(edit.from)
      if (at < 0 || text.indexOf(edit.from, at + 1) >= 0)
        throw Error(`${id} 替换原文需恰好匹配一处，请补充上下文`)
      text = text.slice(0, at) + edit.to + text.slice(at + edit.from.length)
      row.text = text
    }
    if (patch.appendText !== undefined) {
      if (typeof patch.appendText !== 'string') throw Error('appendText 需要字符串')
      row.text = text + patch.appendText
    }
    if (typeof row.text === 'string' && row.text.length > 131072)
      throw Error(`${id} 正文超过 131072 字符`)
    changes.set(id, row)
  }
  return JSON.stringify({ nodes: [...changes.values()] })
}
