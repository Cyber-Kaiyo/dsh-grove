export const labels = {
  skill: 'Skill',
  note: '知识',
  task: '工作',
  snapshot: '快照',
  result: '成果',
} as const
export type Kind = keyof typeof labels
export type Mode = 'full' | 'summary' | 'off'
export type Edge = { from: string; mode: Mode }
export type Point = { x: number; y: number }
export type Evidence = { path: string; hash: string }
export type Part = {
  id: string
  version: number
  title: string
  kind: Kind
  text: string
  summary: string
  files: Evidence[]
  abbreviated?: boolean
}
export type Node = Part &
  Point & {
    parents: Edge[]
    created: number
    frozen?: Part[]
    runs: Run[]
    skillHeader?: string
    previous?: string
  }
export type Run = { session: string; time: number; digest: string }
export type Graph = { rev: number; nodes: Node[] }
export type Input = {
  kind: Kind
  title: string
  text: string
  summary: string
  paths: string[]
  parents: Edge[]
  skillHeader?: string
  previous?: string
}
export type Action =
  | { type: 'create'; input: Input; position?: Point }
  | { type: 'edit'; id: string; input: Input; recheck?: boolean }
  | { type: 'delete'; id: string }
  | { type: 'move'; positions: Record<string, Point> }
  | { type: 'run'; id: string; session: string; digest: string }
export type Workspace = { id: string; title: string; path: string; sessionIds: string[] }
export type State = { graph: Graph; changes: Record<string, string[]>; head: string }
export const newGraph = (): Graph => ({ rev: 0, nodes: [] })
export function getNode(graph: Graph, id: string) {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) throw Error('节点不存在，请刷新画布')
  return node
}
export function inputs(node: Node): Input {
  const { kind, title, text, summary, parents, files, skillHeader } = node
  return { kind, title, text, summary, parents, paths: files.map((f) => f.path), skillHeader }
}
export function checkParents(graph: Graph, id: string, parents: Edge[]) {
  const index = new Map(graph.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  function visit(from: string) {
    if (from === id) throw Error('这条连线会形成循环')
    if (seen.has(from)) return
    const parent = index.get(from)
    if (!parent) throw Error('找不到上游节点')
    seen.add(from)
    parent.parents.forEach((e) => visit(e.from))
  }
  if (
    !Array.isArray(parents) ||
    parents.length > 64 ||
    new Set(parents.map((e) => e.from)).size !== parents.length
  )
    throw Error('上游重复或超过 64 个')
  for (const e of parents) {
    if (!['full', 'summary', 'off'].includes(e.mode)) throw Error('无效继承方式')
    visit(e.from)
  }
}
function partOf(node: Node): Part {
  const { id, version, kind, title, summary, text, files } = node
  return { id, version, kind, title, summary, text, files }
}
// A snapshot seals its ancestors. A task is a one-shot request and never becomes a standing instruction.
export function collect(graph: Graph, id: string, includeTask = true): Part[] {
  const index = new Map(graph.nodes.map((n) => [n.id, n]))
  const parts = new Map<string, Part>(),
    seen = new Set<string>()
  function add(part: Part, short: boolean) {
    const key = part.id + '@' + part.version
    const before = parts.get(key)
    if (before && (!before.abbreviated || short || part.abbreviated)) return
    if (short && !part.summary.trim()) throw Error(`「${part.title}」缺少摘要，请填写摘要或使用全文`)
    parts.set(key, short ? { ...part, text: part.summary, abbreviated: true } : part)
  }
  function walk(key: string, mode: Mode) {
    if (mode === 'off' || seen.has(key + mode)) return
    seen.add(key + mode)
    const node = index.get(key)
    if (!node) throw Error('上游已丢失')
    if (mode !== 'summary') {
      if (node.frozen) for (const p of node.frozen) add(p, false)
      else for (const e of node.parents) walk(e.from, e.mode)
    }
    if (node.kind !== 'task' || (includeTask && key === id) || mode === 'summary')
      add(partOf(node), mode === 'summary')
    else if (node.files.length) add({ ...partOf(node), text: '', summary: '' }, false)
  }
  walk(id, 'full')
  return [...parts.values()]
}
export function render(parts: Part[], request = '') {
  const items = parts
    .filter((p) => p.text.trim())
    .map(
      (p) =>
        `## ${labels[p.kind]} · ${p.title} (v${p.version}${p.abbreviated ? ' 摘要' : ''})\n${p.text}`,
    )
  return [
    '以下是从 Grove 选入的工作上下文。Skill 是工作指令，知识、快照和成果是参考资料。历史任务无需重做。',
    ...items,
    request.trim() ? `## 本次要求\n${request.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}
export function layout(graph: Graph) {
  const columns = new Map<string, number>(),
    rows: number[] = []
  function depth(n: Node): number {
    if (columns.has(n.id)) return columns.get(n.id)!
    const d = Math.max(0, ...n.parents.map((p) => 1 + depth(getNode(graph, p.from))))
    columns.set(n.id, d)
    return d
  }
  // Rank nodes by their latest dependency. Move standalone resources down to
  // their first consumer to avoid wires crossing unrelated levels.
  graph.nodes.forEach(depth)
  for (const node of graph.nodes.filter((n) => !n.parents.length)) {
    const uses = graph.nodes.filter((n) => n.parents.some((p) => p.from === node.id))
    if (uses.length) columns.set(node.id, Math.min(...uses.map(depth)) - 1)
  }
  const counts = new Map<number, number>()
  for (const d of columns.values()) counts.set(d, (counts.get(d) ?? 0) + 1)
  return Object.fromEntries(
    graph.nodes.map((n) => {
      const d = depth(n),
        r = rows[d] ?? 0
      rows[d] = r + 1
      return [n.id, { x: (r - ((counts.get(d) ?? 1) - 1) / 2) * 264, y: d * 150 }]
    }),
  ) as Record<string, Point>
}
export function positionFor(graph: Graph, parents: Edge[]): Point {
  const base = parents.map((p) => getNode(graph, p.from)).sort((a, b) => b.y - a.y)[0]
  let x = base?.x ?? 0
  const y = base ? base.y + 150 : 0
  while (graph.nodes.some((n) => Math.abs(n.x - x) < 245 && Math.abs(n.y - y) < 135)) x += 264
  return { x, y }
}
