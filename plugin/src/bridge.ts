import type { ComponentType } from 'react'
import type { Action, Workspace, State } from './graph.ts'
type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
type Catalog = { byId: Record<string, { displayTitle?: string; title?: string; running?: boolean }> }
interface SessionBinding {
  session: { prompt(parts: { type: 'text'; text: string }[], mode: 'queue'): Promise<Result<unknown>> }
}
export interface Client {
  connection: {
    rpc: { call(channel: string, method: string, payload: unknown): Promise<Result<unknown>> }
  }
  sessions: {
    list: { getSnapshot(): Catalog; subscribe(handler: () => void): () => void }
    create(options: { workspaceId: string }): Promise<string>
    using<T>(
      id: string,
      source: { source: string },
      run: (ref: { ready: Promise<SessionBinding> }) => Promise<T>,
    ): Promise<T>
  }
  uiWorkspace: { openSession(id: string): void }
  slots: {
    inject(slot: string, register: () => () => void): void
    register<T = object>(config: Record<string, unknown>, view: ComponentType<T>): () => void
  }
}
export type Reply = { seq: number; text: string }
export function bridge(ctx: Client) {
  async function call<T>(op: string, workspace?: string, args?: object): Promise<T> {
    const r = await ctx.connection.rpc.call('/api', 'grove/graph', { op, workspace, ...args })
    if (!r.ok) throw Error(r.error.message)
    return r.value as T
  }
  async function send(id: string, text: string) {
    await ctx.sessions.using(id, { source: 'grove' }, async (ref) => {
      const { session } = await ref.ready
      const result = await session.prompt([{ type: 'text', text }], 'queue')
      if (!result.ok) throw Error(result.error.message)
    })
  }
  return {
    send,
    list: () => call<Workspace[]>('list'),
    read: (w: string) => call<State>('read', w),
    change: (w: string, rev: number, action: Action) => call<State>('change', w, { rev, action }),
    exportGraph: (w: string, format: 'json' | 'markdown') =>
      call<{ format: string; document: string }>('export', w, { format }),
    importGraph: (w: string, rev: number, document: string, dryRun = false) =>
      call<{ written: boolean; document?: string; rev?: number; diff: string[] }>('import', w, {
        rev,
        document,
        dryRun,
      }),
    validateGraph: (w: string, document: string) =>
      call<{ issues: unknown[] }>('validate', w, { document }),
    replies: (w: string, session: string) => call<Reply[]>('replies', w, { session }),
    subscribe: (handler: () => void) => ctx.sessions.list.subscribe(handler),
    snapshot: () => ctx.sessions.list.getSnapshot(),
    open: (id: string) => ctx.uiWorkspace.openSession(id),
    async launch(workspaceId: string, text: string) {
      const id = await ctx.sessions.create({ workspaceId })
      await send(id, text)
      return id
    },
  }
}
export type Bridge = ReturnType<typeof bridge>
