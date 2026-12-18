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
export type State = {
  graph: Graph
  changes: Record<string, string[]>
  head: string
  issues: GraphIssue[]
}
export type GraphIssue = { level: 'error' | 'warning'; code: string; message: string; nodeId?: string }
export type Validation = { graph: Graph; issues: GraphIssue[] }
export const newGraph = (): Graph => ({ rev: 0, nodes: [] })
export function getNode(graph: Graph, id: string) {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) throw Error('节点不存在，请刷新画布')
  return node
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1_000_000
}
function isKind(value: unknown): value is Kind {
  return typeof value === 'string' && Object.hasOwn(labels, value)
}
function isMode(value: unknown): value is Mode {
  return value === 'full' || value === 'summary' || value === 'off'
}
/** Salvage a graph edited outside Grove. Invalid nodes are quarantined; broken edges are paused. */
export function validateGraph(input: unknown): Validation {
  const issues: GraphIssue[] = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      graph: newGraph(),
      issues: [{ level: 'error', code: 'invalid_graph', message: '图数据不是 JSON 对象，已使用空图。' }],
    }
  }
  const raw = input as Record<string, unknown>
  const rev = Number.isSafeInteger(raw.rev) && Number(raw.rev) >= 0 ? Number(raw.rev) : 0
  if (raw.rev !== rev)
    issues.push({ level: 'warning', code: 'invalid_rev', message: '图版本无效，已重置为 0。' })
  const nodes: Node[] = []
  const ids = new Set<string>()
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : []
  if (!Array.isArray(raw.nodes))
    issues.push({ level: 'error', code: 'invalid_nodes', message: 'nodes 不是数组，已使用空节点列表。' })
  for (const candidate of rawNodes) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      issues.push({ level: 'warning', code: 'invalid_node', message: '跳过非对象节点。' })
      continue
    }
    const n = candidate as Record<string, unknown>
    const id = typeof n.id === 'string' && n.id.length > 0 && n.id.length < 200 ? n.id : ''
    if (
      !id ||
      ids.has(id) ||
      !isKind(n.kind) ||
      typeof n.title !== 'string' ||
      !n.title.trim() ||
      typeof n.text !== 'string' ||
      typeof n.summary !== 'string' ||
      !Number.isSafeInteger(n.version) ||
      Number(n.version) < 1 ||
      !finite(n.x) ||
      !finite(n.y)
    ) {
      issues.push({
        level: 'warning',
        code: 'invalid_node',
        message: `跳过损坏节点「${id || 'unknown'}」。`,
        nodeId: id || undefined,
      })
      continue
    }
    ids.add(id)
    const files = Array.isArray(n.files)
      ? n.files.flatMap((file) => {
          if (!file || typeof file !== 'object') return []
          const f = file as Record<string, unknown>
          return typeof f.path === 'string' && typeof f.hash === 'string'
            ? [{ path: f.path, hash: f.hash }]
            : []
        })
      : []
    const parents = Array.isArray(n.parents)
      ? n.parents.flatMap((edge) => {
          if (!edge || typeof edge !== 'object') return []
          const e = edge as Record<string, unknown>
          return typeof e.from === 'string' && isMode(e.mode) ? [{ from: e.from, mode: e.mode }] : []
        })
      : []
    nodes.push({
      id,
      title: n.title.trim(),
      kind: n.kind,
      text: n.text,
      summary: n.summary,
      version: Number(n.version),
      files,
      parents,
      created: typeof n.created === 'number' ? n.created : Date.now(),
      runs: Array.isArray(n.runs)
        ? n.runs.flatMap((run) => {
            if (!run || typeof run !== 'object') return []
            const r = run as Record<string, unknown>
            return typeof r.session === 'string' &&
              typeof r.time === 'number' &&
              typeof r.digest === 'string'
              ? [{ session: r.session, time: r.time, digest: r.digest }]
              : []
          })
        : [],
      x: n.x,
      y: n.y,
      ...(typeof n.skillHeader === 'string' ? { skillHeader: n.skillHeader } : {}),
      ...(typeof n.previous === 'string' ? { previous: n.previous } : {}),
      ...(Array.isArray(n.frozen) ? { frozen: n.frozen as Part[] } : {}),
    })
  }
  const kept = new Set(nodes.map((n) => n.id))
  for (const node of nodes) {
    const before = node.parents.length
    node.parents = node.parents.filter((edge) => kept.has(edge.from) && edge.from !== node.id)
    if (node.parents.length !== before)
      issues.push({
        level: 'warning',
        code: 'broken_edge',
        message: `节点「${node.title}」的坏连线已暂停。`,
        nodeId: node.id,
      })
  }
  const graph = { rev, nodes }
  try {
    for (const node of nodes) checkParents(graph, node.id, node.parents)
  } catch {
    issues.push({
      level: 'error',
      code: 'cycle',
      message: '图中存在循环或无法解析的依赖，相关节点仍保留但需修复。',
    })
    for (const node of nodes) node.parents = []
  }
  return { graph, issues }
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
