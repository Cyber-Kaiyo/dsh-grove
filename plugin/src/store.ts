import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  checkParents,
  collect,
  getNode,
  labels,
  newGraph,
  positionFor,
  type Action,
  type Graph,
  type Input,
  type Node,
  type Point,
  type State,
  validateGraph,
  type Workspace,
} from './graph.ts'

const runFile = promisify(execFile)
function validPath(name: string) {
  if (
    typeof name !== 'string' ||
    name.length > 1024 ||
    isAbsolute(name) ||
    name.includes('\0') ||
    name
      .split('/')
      .some((p) => !p || ['.', '..', '.git', '.key', '.env'].includes(p) || p.startsWith('.env.'))
  )
    throw Error('请填写项目内的普通文件相对路径')
}
async function fingerprint(root: string, path: string) {
  validPath(path)
  const file = resolve(root, path)
  try {
    const target = await realpath(file)
    if (target !== file || relative(root, target).startsWith('../')) throw Error('不能跟踪符号链接')
    const st = await lstat(target)
    if (!st.isFile() || st.size > 8 * 1024 * 1024) throw Error('请选择不超过 8 MiB 的普通文件')
    return createHash('sha256')
      .update(await readFile(target))
      .digest('hex')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw err
  }
}
export async function inspectGraph(
  ws: Workspace,
  graph: Graph,
  issues: State['issues'] = [],
): Promise<State> {
  const head = await runFile('git', ['-C', ws.path, 'rev-parse', '--short', 'HEAD'], { timeout: 2500 })
    .then((x) => x.stdout.trim())
    .catch(() => '')
  const changes: Record<string, string[]> = {}
  const root = await realpath(ws.path).catch(() => ws.path)
  const current = new Map<string, string>()
  for (const n of graph.nodes) {
    const stale = new Set<string>()
    for (const p of [n, ...collect(graph, n.id)])
      for (const f of p.files) {
        if (!current.has(f.path))
          current.set(f.path, await fingerprint(root, f.path).catch(() => 'unreadable'))
        if (current.get(f.path) !== f.hash) stale.add(f.path)
      }
    if (stale.size) changes[n.id] = [...stale]
  }
  return { graph, head, changes, issues }
}
function point(p: Point) {
  if (!p || ![p.x, p.y].every((v) => Number.isFinite(v) && Math.abs(v) < 1000000))
    throw Error('节点位置无效')
  return { x: Math.round(p.x), y: Math.round(p.y) }
}
function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit)
    throw Error(`字段格式错误或超过 ${limit} 个字符`)
  return value.trim()
}
async function writeNode(
  ws: Workspace,
  graph: Graph,
  input: Input,
  old?: Node,
  position?: Point,
  recheck = false,
) {
  if (old?.kind === 'snapshot') throw Error('快照已锁定，请另存新版本')
  const { kind, parents } = input
  if (!Object.hasOwn(labels, kind) || (old && old.kind !== kind)) throw Error('节点类型无效')
  const id = old?.id ?? randomUUID()
  checkParents(graph, id, parents)
  const title = field(input.title, 100),
    text = field(input.text, 131072),
    summary = field(input.summary, 8192)
  if (!title || /[\r\n]/.test(title) || (!text && kind !== 'task'))
    throw Error('请填写单行标题和节点内容')
  if (!Array.isArray(input.paths) || input.paths.length > 100) throw Error('每个节点最多跟踪 100 个文件')
  const files = []
  if (input.paths.length) {
    const root = await realpath(ws.path)
    for (const path of new Set(input.paths)) {
      const prior = old?.files.find((f) => f.path === path)
      const hash = prior && !recheck ? prior.hash : await fingerprint(root, path)
      if (hash === 'missing') throw Error(`文件不存在：${path}`)
      files.push({ path, hash })
    }
  }
  const node: Node = {
    id,
    title,
    text,
    summary,
    kind,
    files,
    version: (old?.version ?? 0) + 1,
    parents: parents.map(({ from, mode }) => ({ from, mode })),
    created: old?.created ?? Date.now(),
    runs: old?.runs ?? [],
    ...point(old ?? position ?? positionFor(graph, parents)),
  }
  if (kind === 'skill' && input.skillHeader) node.skillHeader = field(input.skillHeader, 16384)
  if (old) graph.nodes[graph.nodes.indexOf(old)] = node
  else graph.nodes.push(node)
  if (kind === 'snapshot') {
    if (input.previous) {
      const prev = getNode(graph, input.previous)
      if (prev.kind !== 'snapshot' || prev.id === id) throw Error('无效的历史版本')
      node.previous = prev.id
      node.version = prev.version + 1
    }
    node.frozen = collect(graph, id).filter((p) => p.id !== id)
  }
  for (const n of graph.nodes) collect(graph, n.id)
}
export class Store {
  db: DatabaseSync
  readonly path: string
  constructor(path: string) {
    this.path = path
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS grove_v1 (project TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL) STRICT;`)
  }
  read(ws: Workspace): Graph {
    const row = this.db.prepare('SELECT data FROM grove_v1 WHERE project=?').get(ws.path)
    if (!row) return newGraph()
    try {
      return validateGraph(JSON.parse(String(row.data))).graph
    } catch {
      return newGraph()
    }
  }
  readValidated(ws: Workspace): { graph: Graph; issues: ReturnType<typeof validateGraph>['issues'] } {
    const row = this.db.prepare('SELECT data FROM grove_v1 WHERE project=?').get(ws.path)
    if (!row) return { graph: newGraph(), issues: [] }
    try {
      return validateGraph(JSON.parse(String(row.data)))
    } catch (error) {
      return {
        graph: newGraph(),
        issues: [
          {
            level: 'error',
            code: 'invalid_json',
            message: `图数据不是有效 JSON：${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      }
    }
  }
  async backup(ws: Workspace, target: string): Promise<void> {
    const row = this.db.prepare('SELECT data FROM grove_v1 WHERE project=?').get(ws.path)
    if (row) await writeFile(target, String(row.data), { mode: 0o600 })
  }
  async change(ws: Workspace, rev: number, a: Action) {
    const loaded = this.readValidated(ws)
    const graph = loaded.graph
    const conflict = '画布已被其他窗口修改，请刷新后重试'
    if (rev !== graph.rev) throw Error(conflict)
    if (
      Buffer.byteLength(JSON.stringify(graph)) > 16 * 1024 * 1024 &&
      a.type !== 'delete' &&
      a.type !== 'edit'
    ) {
      throw Error('当前画布超过 16 MiB，请先删除或编辑节点瘦身')
    }
    switch (a.type) {
      case 'create':
        if (graph.nodes.length >= 500) throw Error('每个工作区最多 500 个节点')
        await writeNode(ws, graph, a.input, undefined, a.position)
        break
      case 'edit':
        await writeNode(ws, graph, a.input, getNode(graph, a.id), undefined, a.recheck)
        break
      case 'delete': {
        getNode(graph, a.id)
        if (graph.nodes.some((n) => n.previous === a.id || n.parents.some((e) => e.from === a.id)))
          throw Error('这个节点仍被引用，请先移除下游引用')
        graph.nodes = graph.nodes.filter((n) => n.id !== a.id)
        break
      }
      case 'move':
        for (const [id, p] of Object.entries(a.positions)) Object.assign(getNode(graph, id), point(p))
        break
      case 'run': {
        if (!ws.sessionIds.includes(a.session)) throw Error('该会话不属于当前工作区')
        const node = getNode(graph, a.id)
        node.runs = [
          { session: a.session, time: Date.now(), digest: field(a.digest, 64) },
          ...node.runs.filter((r) => r.session !== a.session),
        ].slice(0, 100)
        break
      }
      default:
        throw Error('不支持的操作')
    }
    graph.rev++
    return this.writeGraph(ws, rev, graph)
  }
  writeGraph(ws: Workspace, rev: number, graph: Graph): Graph {
    if (graph.nodes.length > 500) throw Error('每个工作区最多 500 个节点')
    const data = JSON.stringify(graph)
    if (Buffer.byteLength(data) > 16 * 1024 * 1024)
      throw Error('当前画布超过 16 MiB，请精简知识或拆分工作区')
    const updated =
      rev === 0
        ? this.db
            .prepare(
              'INSERT INTO grove_v1 VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET rev=excluded.rev,data=excluded.data WHERE grove_v1.rev=0',
            )
            .run(ws.path, graph.rev, data)
        : this.db
            .prepare('UPDATE grove_v1 SET rev=?,data=? WHERE project=? AND rev=?')
            .run(graph.rev, data, ws.path, rev)
    if (!updated.changes) throw Error('画布已被其他窗口修改，请刷新后重试')
    return graph
  }
  close() {
    this.db.close()
  }
}
