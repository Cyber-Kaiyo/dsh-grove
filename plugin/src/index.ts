import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { Store, inspectGraph } from './store.ts'
import { exportGraph, importGraph, validateSerialized } from './codec.ts'
import { conversationParts, type EventRow } from './sessions.ts'
import type { Action, Workspace } from './graph.ts'

interface Host {
  workspaceRegistry: { list(): Workspace[]; get(id: string): Workspace | undefined }
  sessions: { get(id: string): { readEvents(): Promise<EventRow[]> } | undefined }
  sessionPersistence: {
    open(
      id: string,
      access: 'read',
    ): Promise<{ read(): Promise<{ events: EventRow[] }>; close(): Promise<void> }>
  }
  tools: { register(tool: unknown): (() => void) | void }
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: 'buffered'
        fetch: (req: Request) => Promise<Response>
      }): () => void
    }
  }
  effect(fn: () => () => void, name: string): void
}
export function visibleReplies(events: EventRow[]) {
  return events
    .filter((e) => e.type === 'assistant/message')
    .flatMap((e) => {
      const content = e.data?.message?.content
      const text = Array.isArray(content)
        ? content
            .filter((block) => block?.type === 'text')
            .map((block) => block.text)
            .join('\n')
            .trim()
        : ''
      return text ? [{ seq: e.seq, text }] : []
    })
    .slice(-20)
    .reverse()
}
async function readSession(ctx: Host, id: string): Promise<EventRow[]> {
  const live = ctx.sessions.get(id)
  if (live) return live.readEvents()
  const stored = await ctx.sessionPersistence.open(id, 'read')
  try {
    return (await stored.read()).events
  } finally {
    await stored.close()
  }
}
async function replies(ctx: Host, ws: Workspace, id: string) {
  if (!ws.sessionIds.includes(id)) throw Error('只能引用本工作区中的会话')
  return visibleReplies(await readSession(ctx, id))
}
export const inject = ['connection', 'workspaceRegistry', 'sessions', 'sessionPersistence', 'tools']
export function apply(ctx: Host) {
  const dir = join(
    process.env.DSH_PROFILE_DIR ||
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'web'),
    'grove',
  )
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  ctx.effect(() => {
    const store = new Store(join(dir, 'graph.sqlite'))
    async function dispatch(p: {
      op: string
      workspace: string
      rev: number
      action: Action
      session: string
    }) {
      if (p.op === 'list')
        return ctx.workspaceRegistry
          .list()
          .map(({ id, path, title, sessionIds }) => ({ id, path, title, sessionIds }))
      const ws = ctx.workspaceRegistry.get(p.workspace)
      if (!ws) throw Error('请先在 DSH 侧栏添加工作区，再刷新知识树')
      if (p.op === 'replies') return replies(ctx, ws, p.session)
      if (p.op === 'read') {
        const loaded = store.readValidated(ws)
        return inspectGraph(ws, loaded.graph, loaded.issues)
      }
      if (p.op === 'export') {
        const loaded = store.readValidated(ws)
        return {
          format: (p as any).format ?? 'json',
          document: exportGraph(loaded.graph, (p as any).format ?? 'json'),
        }
      }
      if (p.op === 'validate') return validateSerialized((p as any).document ?? '')
      if (p.op === 'import') {
        const loaded = store.readValidated(ws)
        const report = importGraph((p as any).document ?? '', loaded.graph)
        if ((p as any).dryRun) return { ...report, written: false }
        const backupPath = `${store.path}.before-import-${Date.now()}.bak`
        await store.backup(ws, backupPath)
        const next = { ...report.graph, rev: loaded.graph.rev + 1 }
        const graph = store.writeGraph(ws, loaded.graph.rev, next)
        return { ...report, written: true, backup: backupPath, rev: graph.rev }
      }
      if (p.op === 'change') return inspectGraph(ws, await store.change(ws, p.rev, p.action))
      throw Error('未知操作')
    }
    const dispose = ctx.connection.fetch.register({
      path: '/api/grove/graph',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const raw = await request.text()
        if (raw.length > 512 * 1024) return new Response('Request too large', { status: 413 })
        let msg: any
        try {
          msg = JSON.parse(raw)
        } catch {
          return new Response('Bad JSON', { status: 400 })
        }
        if (
          msg?.type !== 'client-request' ||
          msg.method !== 'grove/graph' ||
          typeof msg.rpcId !== 'string'
        )
          return new Response('Bad request', { status: 400 })
        const reply = (result: unknown) =>
          Response.json({ type: 'server-response', rpcId: msg.rpcId, result })
        try {
          return reply({ ok: true, value: await dispatch(msg.payload) })
        } catch (e) {
          return reply({
            ok: false,
            error: {
              code: 'invalid_args',
              message: e instanceof Error ? e.message : '请求失败',
              details: {},
            },
          })
        }
      },
    })
    const unregister = ctx.tools.register(makeTool(ctx, store))
    return () => {
      void dispose()
      unregister?.()
      store.close()
    }
  }, 'Grove graph store and agent tool')
}
function makeTool(ctx: Host, store: Store) {
  return defineTool({
    name: 'grove',
    description:
      'Batch import, export, validate and inspect a Grove knowledge graph for the current DSH project. Use this instead of creating many nodes through the web UI. The sessions action reads user messages, assistant replies and tool summaries for batch knowledge extraction.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['read', 'validate', 'export', 'import', 'sessions'],
      },
      format: { type: 'string', enum: ['json', 'markdown'] },
      document: { type: 'string' },
      dryRun: { type: 'boolean' },
      sessionIds: { type: 'array', items: { type: 'string' } },
      includeTools: { type: 'boolean' },
      includeReasoning: { type: 'boolean' },
      maxEvents: { type: 'integer' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      if (!exec.agent) throw new ToolContextUnavailableError('grove requires an owning agent session')
      const cwd = exec.agent.session.header.cwd
      const workspace = ctx.workspaceRegistry.list().find((item) => item.path === cwd)
      if (!workspace) throw Error(`当前目录没有对应的 DSH 工作区：${cwd ?? '(unknown)'}`)
      const loaded = store.readValidated(workspace)
      if (args.action === 'read')
        return JSON.stringify(inspectGraph(workspace, loaded.graph, loaded.issues))
      if (args.action === 'validate')
        return JSON.stringify({
          ...validateSerialized(args.document ?? JSON.stringify(loaded.graph)),
          source: args.document ? 'document' : 'stored',
        })
      if (args.action === 'export')
        return JSON.stringify({
          format: args.format ?? 'json',
          document: exportGraph(loaded.graph, args.format ?? 'json'),
          rev: loaded.graph.rev,
        })
      if (args.action === 'import') {
        const report = importGraph(args.document ?? '', loaded.graph)
        if (args.dryRun) return JSON.stringify({ ...report, written: false })
        const backupPath = `${store.path}.before-import-${Date.now()}.bak`
        await store.backup(workspace, backupPath)
        const next = { ...report.graph, rev: loaded.graph.rev + 1 }
        const result = store.writeGraph(workspace, loaded.graph.rev, next)
        return JSON.stringify({ ...report, written: true, backup: backupPath, rev: result.rev })
      }
      const ids =
        Array.isArray(args.sessionIds) && args.sessionIds.length ? args.sessionIds : workspace.sessionIds
      const sessions = []
      for (const id of ids.slice(0, 100)) {
        if (!workspace.sessionIds.includes(id)) continue
        const events = (await readSession(ctx, id)).slice(0, args.maxEvents ?? 5000)
        sessions.push({
          sessionId: id,
          parts: conversationParts(events, {
            includeTools: args.includeTools ?? true,
            includeReasoning: args.includeReasoning ?? true,
          }),
        })
      }
      return JSON.stringify({ sessions, count: sessions.length })
    },
  })
}
