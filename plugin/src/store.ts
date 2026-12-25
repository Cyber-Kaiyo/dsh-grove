import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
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
  validPath,
  descendants,
  type Validation,
  type Workspace,
} from './graph.ts'

import { validateGraph } from './validation.ts'
import { suggestMetadata } from './metadata.ts'
import { queryGraph, type Query } from './query.ts'
import { patchDocument } from './patch.ts'
import { importGraph, exportGraph, checkCapacity, graphDiff, type ImportOptions } from './codec.ts'
const runFile = promisify(execFile)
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
  const head = await runFile('git', ['-C', ws.path, 'rev-parse', '--short', 'HEAD'], {
    timeout: 2500,
  })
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
  if (!Array.isArray(input.paths) || input.paths.length > 100)
    throw Error('每个节点最多跟踪 100 个文件')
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
    group: input.group,
    description: input.description,
    tags: input.tags,
    sources: input.sources,
    title,
    text,
    summary,
    kind,
    files,
    version: (old?.version ?? 0) + 1,
    parents: parents.map(({ from, mode }) => ({ from, mode })),
    created: old?.created ?? Date.now(),
    updated: old ? Date.now() : undefined,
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
const conflict = '画布已被其他窗口修改，请载入最新版本后重试或另存草稿。'
const historySchema = `CREATE TABLE IF NOT EXISTS grove_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL,rev INTEGER NOT NULL, time INTEGER NOT NULL,action TEXT NOT NULL, data TEXT NOT NULL) STRICT;
 CREATE INDEX IF NOT EXISTS grove_history_project ON grove_history(project,id DESC);`
export type BatchOptions = ImportOptions & { rev?: number; dryRun?: boolean }
export class Store {
  db: DatabaseSync
  readonly path: string
  constructor(path: string, readonlyMode = false) {
    this.path = path
    this.db = new DatabaseSync(path, { readOnly: readonlyMode })
    this.db.exec('PRAGMA busy_timeout=3000')
    if (!readonlyMode)
      this.db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS grove_v1 (project TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL) STRICT;${historySchema}`)
  }
  private raw(ws: Workspace) {
    return this.db.prepare('SELECT rev,data FROM grove_v1 WHERE project=?').get(ws.path) as
      { rev: number; data: string } | undefined
  }
  revision(ws: Workspace) {
    return Number(
      this.db.prepare('SELECT rev FROM grove_v1 WHERE project=?').get(ws.path)?.rev ?? 0,
    )
  }
  read(ws: Workspace) {
    return this.readValidated(ws).graph
  }
  readValidated(ws: Workspace): Validation {
    const row = this.raw(ws)
    if (!row) return { graph: newGraph(), issues: [] }
    try {
      const loaded = validateGraph(JSON.parse(row.data))
      if (loaded.graph.rev !== row.rev)
        loaded.issues.push({
          code: 'rev_mismatch',
          level: 'error',
          message: `节点图版本 ${loaded.graph.rev} 与数据库版本 ${row.rev} 不一致，修复将以数据库为准`,
        })
      loaded.graph.rev = row.rev
      return loaded
    } catch {
      return {
        graph: { rev: row.rev, nodes: [] },
        issues: [
          {
            code: 'invalid_json',
            level: 'error',
            message: '原图无法解析。请下载原文或恢复历史备份。',
          },
        ],
      }
    }
  }
  history(ws: Workspace) {
    if (
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='grove_history'")
        .get()
    )
      return []
    return this.db
      .prepare(
        'SELECT id,rev,time,action FROM grove_history WHERE project=? ORDER BY id DESC LIMIT 30',
      )
      .all(ws.path) as NonNullable<State['history']>
  }
  async state(ws: Workspace) {
    const { graph, issues } = this.readValidated(ws)
    const cap = checkCapacity(graph)
    return {
      ...(await inspectGraph(ws, graph, issues)),
      history: this.history(ws),
      limits: cap.issues,
    }
  }
  project(ws: Workspace, query: Query) {
    const { graph, issues } = this.readValidated(ws)
    return { ...queryGraph(graph, query), issues }
  }
  patch(ws: Workspace, patches: unknown, options: Pick<BatchOptions, 'rev' | 'dryRun'>) {
    const base = this.read(ws)
    if (options.rev !== undefined && options.rev !== base.rev) throw Error(conflict)
    const document = patchDocument(base, patches)
    return this.import(
      ws,
      document,
      { rev: options.rev, dryRun: options.dryRun !== false },
      'patch',
    )
  }
  migrate(ws: Workspace, options: BatchOptions & { nodeIds?: string[] }) {
    const { graph, issues } = this.readValidated(ws)
    if (issues.length) throw Error('请先修复原图再补全元数据')
    if (options.rev !== undefined && options.rev !== graph.rev) throw Error(conflict)
    const suggestions = suggestMetadata(graph, options.nodeIds)
    const byId = new Map(suggestions.map((p) => [p.id, p]))
    const next = {
      ...graph,
      nodes: graph.nodes.map((n) =>
        byId.has(n.id) ? { ...n, ...byId.get(n.id), updated: Date.now() } : n,
      ),
    }
    const cap = checkCapacity({ ...next, rev: graph.rev + 1 })
    if (cap.issues.length) throw Error(cap.issues[0].message)
    const result = { rev: graph.rev, written: false, backup: 0, suggestions }
    if (options.dryRun !== false) return result
    if (options.rev === undefined) throw Error('补全元数据需要提供预览时的 rev')
    if (!suggestions.length) return result
    const saved = this.commit(ws, graph.rev, next, 'migrate')
    return { ...result, written: true, rev: saved.graph.rev, backup: saved.backup }
  }
  private backupGraph(ws: Workspace, id?: number) {
    if (!Number.isSafeInteger(id) || !id || id < 1) throw Error('请指定有效的 backup ID')
    const raw = this.original(ws, id)
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      throw Error('此备份不是有效的 JSON，请下载原文后修复')
    }
    const restore = validateGraph(value)
    if (restore.issues.length) throw Error('此备份包含损坏节点，请下载原文后修复')
    return restore.graph
  }
  restore(ws: Workspace, options: BatchOptions & { backup?: number }) {
    const { graph: base, issues } = this.readValidated(ws)
    if (options.rev !== undefined && options.rev !== base.rev) throw Error(conflict)
    const graph = this.backupGraph(ws, options.backup)
    const cap = checkCapacity({ ...graph, rev: base.rev + 1 })
    if (cap.issues.length) throw Error(cap.issues[0].message)
    const result = {
      ...graphDiff(base, graph),
      rev: base.rev,
      nodes: graph.nodes.length,
      sourceBackup: options.backup,
      sourceRev: graph.rev,
      issues,
      written: false,
      backup: 0,
    }
    if (options.dryRun !== false) return result
    if (options.rev === undefined) throw Error('恢复需要提供预览时的 rev')
    if (!result.ids.length && !issues.length) return result
    const saved = this.commit(ws, base.rev, graph, 'undo')
    return { ...result, rev: saved.graph.rev, backup: saved.backup, written: true }
  }
  original(ws: Workspace, backup?: number) {
    const row =
      backup === undefined
        ? this.raw(ws)
        : this.db
            .prepare('SELECT data FROM grove_history WHERE project=? AND id=?')
            .get(ws.path, backup)
    if (!row) throw Error('未找到原图或备份')
    return String(row.data)
  }
  export(ws: Workspace, format: 'json' | 'markdown' = 'json') {
    const { graph, issues } = this.readValidated(ws)
    if (issues.length) throw Error('请先修复图，或选择下载原始数据')
    return { rev: graph.rev, format, document: exportGraph(graph, format) }
  }
  import(
    ws: Workspace,
    document: string,
    options: BatchOptions = {},
    action: 'import' | 'patch' = 'import',
  ) {
    const { graph: base, issues } = this.readValidated(ws)
    if (options.rev !== undefined && options.rev !== base.rev) throw Error(conflict)
    const { graph, ...report } = importGraph(document, base, options)
    if (issues.length && options.mode !== 'replace') {
      report.valid = false
      report.issues.unshift({
        code: 'needs_repair',
        level: 'error',
        message: '原图需要先修复，或用有效备份替换',
      })
    }
    // Importing a document cannot grant access to another workspace's conversations.
    if (ws.id !== 'offline')
      for (const n of graph.nodes) {
        const prev = base.nodes.find((old) => old.id === n.id)
        if (
          n.runs.some(
            (r) =>
              !ws.sessionIds.includes(r.session) &&
              !prev?.runs.some((old) => old.session === r.session),
          )
        ) {
          report.valid = false
          report.issues.push({
            level: 'error',
            code: 'foreign_run',
            nodeId: n.id,
            message: `${n.id} 引用了其他工作区的会话。跨项目导入请清空 runs。`,
          })
        }
      }
    const result = {
      ...report,
      rev: base.rev,
      written: false,
      backup: 0,
    }
    if (!options.dryRun && options.rev === undefined) throw Error('正式导入需要提供预览时的 rev')
    if (!report.valid || options.dryRun || (!report.diff.length && !issues.length)) return result
    const saved = this.commit(ws, base.rev, graph, action)
    return { ...result, written: true, backup: saved.backup, rev: saved.graph.rev }
  }
  async change(ws: Workspace, rev: number, a: Action) {
    const loaded = this.readValidated(ws)
    let graph = loaded.graph
    if (rev !== graph.rev) throw Error(conflict)
    if (loaded.issues.length && a.type !== 'repair' && a.type !== 'undo')
      throw Error('原图需要修复，暂时只读。请先下载原文或确认修复。')
    switch (a.type) {
      case 'repair':
        if (
          !loaded.issues.length ||
          (!graph.nodes.length &&
            loaded.issues.some((i) => i.code !== 'rev_mismatch' && i.code !== 'invalid_rev'))
        )
          throw Error('没有可安全修复的节点，请用备份替换')
        break
      case 'undo': {
        graph = this.backupGraph(ws, a.backup)
        break
      }
      case 'create':
        await writeNode(ws, graph, a.input, undefined, a.position)
        break
      case 'edit':
        await writeNode(ws, graph, a.input, getNode(graph, a.id), undefined, a.recheck)
        break
      case 'batch': {
        if (!Array.isArray(a.ids) || !a.ids.length) throw Error('先选择节点')
        for (const id of a.ids) {
          const n = getNode(graph, id)
          if (a.group !== undefined) n.group = field(a.group, 80)
          if (a.tags !== undefined) n.tags = [...new Set(a.tags.map((t) => field(t, 64)))]
          n.updated = Date.now()
        }
        break
      }
      case 'delete':
      case 'remove': {
        const ids = a.type === 'delete' ? [a.id] : a.ids
        if (!Array.isArray(ids) || !ids.length) throw Error('先选择节点')
        ids.forEach((id) => getNode(graph, id))
        const remove = descendants(graph, ids)
        if (remove.size > new Set(ids).size && (a.type === 'delete' || a.cascade !== true))
          throw Error('仍被引用。请先移除下游引用或勾选级联删除')
        graph.nodes = graph.nodes.filter((n) => !remove.has(n.id))
        break
      }
      case 'move':
        for (const [id, p] of Object.entries(a.positions))
          Object.assign(getNode(graph, id), point(p))
        break
      case 'run': {
        if (!ws.sessionIds.includes(a.session)) throw Error('该会话不属于当前工作区')
        const n = getNode(graph, a.id)
        n.runs = [
          { session: a.session, time: Date.now(), digest: field(a.digest, 64) },
          ...n.runs.filter((r) => r.session !== a.session),
        ].slice(0, 100)
        break
      }
      default:
        throw Error('不支持的操作')
    }
    return this.commit(ws, rev, graph, a.type).graph
  }
  private commit(
    ws: Workspace,
    rev: number,
    input: Graph,
    action: Action['type'] | 'import' | 'migrate' | 'patch',
  ) {
    if (!Number.isSafeInteger(rev) || rev < 0 || rev >= Number.MAX_SAFE_INTEGER)
      throw Error('数据库版本号异常')
    const { graph, issues } = validateGraph({ ...input, rev: rev + 1 })
    if (issues.length) throw Error(issues[0].message)
    const shrinking = ['delete', 'edit', 'remove', 'repair'].includes(action)
    const cap = checkCapacity(graph, shrinking ? this.read(ws) : undefined)
    if (cap.issues.length) throw Error(cap.issues[0].message)
    const data = JSON.stringify(graph)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.raw(ws)
      if ((row?.rev ?? 0) !== rev) throw Error(conflict)
      const backup = Number(
        this.db
          .prepare('INSERT INTO grove_history(project,rev,time,action,data) VALUES(?,?,?,?,?)')
          .run(ws.path, rev, Date.now(), action, row?.data ?? JSON.stringify(newGraph()))
          .lastInsertRowid,
      )
      if (row)
        this.db
          .prepare('UPDATE grove_v1 SET rev=?,data=? WHERE project=? AND rev=?')
          .run(graph.rev, data, ws.path, rev)
      else
        this.db
          .prepare('INSERT INTO grove_v1(project,rev,data) VALUES(?,?,?)')
          .run(ws.path, graph.rev, data)
      this.db
        .prepare(
          'DELETE FROM grove_history WHERE project=? AND id NOT IN (SELECT id FROM grove_history WHERE project=? ORDER BY id DESC LIMIT 30)',
        )
        .run(ws.path, ws.path)
      this.db.exec('COMMIT')
      return { graph, backup }
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  close() {
    this.db.close()
  }
}
