import type { Graph, GraphIssue, Input, Node } from './graph.ts'

type Content = Pick<Input, 'title' | 'summary' | 'text' | 'tags'>
const normalized = (s: string) => s.trim().normalize('NFKC').toLowerCase()

export function reviewContent(n: Content) {
  const warnings: { code: string; message: string }[] = []
  const warn = (code: string, message: string) => warnings.push({ code, message })
  const h1 = n.text
    .trimStart()
    .match(/^#[ \t]+([^\r\n]+)/)?.[1]
    .replace(/\s+#+\s*$/, '')
  if (h1 && normalized(h1) !== normalized(n.title))
    warn('title_h1', `标题与正文首行 H1「${h1.slice(0, 100)}」不一致`)
  if (n.summary.length > 240) warn('long_summary', '摘要超过 240 字符，长说明可放入详细描述')
  if (n.text.length > 8192) warn('long_text', '正文超过 8192 字符，建议拆分或按摘要引用')
  const tags = n.tags?.map(normalized).filter(Boolean) ?? []
  if (new Set(tags).size < tags.length) warn('duplicate_tags', '标签重复（忽略大小写和首尾空格）')
  if (n.summary.trim().length >= 16 && n.text.trim().length >= 32) {
    const words = normalized(n.summary).match(/[\p{Script=Han}]{2}|[a-z0-9_-]{4,}/gu) ?? []
    const body = normalized(n.text)
    if (words.length >= 3 && !words.some((w) => body.includes(w)))
      warn('summary_overlap', '摘要与正文未找到共同关键词，请核对是否仍适用')
  }
  return warnings
}

export function lintGraph(graph: Graph) {
  const warnings: GraphIssue[] = []
  const titles = new Set<string>()
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  for (const n of graph.nodes) {
    const items = reviewContent(n)
    const title = normalized(n.title)
    if (titles.has(title))
      items.push({ code: 'duplicate_title', message: '存在同名节点，请核对分组或 ID' })
    titles.add(title)
    if (!n.frozen && n.parents.some((p) => p.mode === 'full' && nodes.get(p.from)?.kind === 'task'))
      items.push({
        code: 'task_parent',
        message: '上游任务的指令不会随全文继承，如需引用请保存成果或使用摘要',
      })
    for (const item of items)
      warnings.push({
        ...item,
        level: 'warning',
        nodeId: n.id,
        message: `${n.id}：${item.message}`,
      })
  }
  return warnings
}

// Count the assembled prompt, not the sum of branches (shared ancestors occur once).
export function estimateTokens(text: string) {
  let units = 0
  for (const char of text) units += char.charCodeAt(0) < 128 ? 1 : 4
  return Math.ceil(units / 4)
}

export function changedFields(before: Node, after: Node) {
  const changes = []
  for (const field of [
    'title',
    'text',
    'summary',
    'description',
    'group',
    'tags',
    'parents',
  ] as const) {
    const format = (value: unknown) =>
      typeof value === 'string' ? value : JSON.stringify(value ?? null)
    const a = format(before[field]),
      b = format(after[field])
    if (a === b) continue
    let start = 0,
      end = 0
    const max = Math.min(a.length, b.length)
    while (start < max && a[start] === b[start]) start++
    while (end < max - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
    const excerpt = (s: string) => s.slice(start, Math.min(start + 320, s.length - end))
    changes.push({
      id: after.id,
      field,
      offset: start,
      line: a.slice(0, start).split('\n').length,
      before: excerpt(a),
      after: excerpt(b),
      truncated: Math.max(a.length, b.length) - start - end > 320,
    })
  }
  return changes
}
