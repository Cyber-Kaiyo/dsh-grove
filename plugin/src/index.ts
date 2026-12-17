import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Store, inspectGraph } from './store.ts'
import type { Action, Workspace } from './graph.ts'

// Narrow ports keep the bundle independent of duplicate copies of the DSH runtime.
interface EventRow {
  type: string
  seq: number
  data: { message?: { content?: { type: string; text?: string }[] } }
}
interface Host {
  workspaceRegistry: { list(): Workspace[]; get(id: string): Workspace | undefined }
  sessions: { get(id: string): { readEvents(): Promise<EventRow[]> } | undefined }
  sessionPersistence: {
    open(
      id: string,
      access: 'read',
    ): Promise<{ read(): Promise<{ events: EventRow[] }>; close(): Promise<void> }>
  }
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
      const content = e.data.message?.content
      if (!Array.isArray(content)) return []
      const text = content
        .filter((p) => p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n')
        .trim()
      return text ? [{ seq: e.seq, text }] : []
    })
    .slice(-20)
    .reverse()
}
async function replies(ctx: Host, ws: Workspace, id: string) {
  if (!ws.sessionIds.includes(id)) throw Error('只能引用本工作区中的会话')
  const live = ctx.sessions.get(id)
  if (live) return visibleReplies(await live.readEvents())
  const stored = await ctx.sessionPersistence.open(id, 'read')
  try {
    return visibleReplies((await stored.read()).events)
  } finally {
    await stored.close()
  }
}
export const inject = ['connection', 'workspaceRegistry', 'sessions', 'sessionPersistence']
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
      if (p.op === 'read') return inspectGraph(ws, store.read(ws))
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
        let msg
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
    return () => {
      void dispose()
      store.close()
    }
  }, 'Grove graph store and web channel')
}
