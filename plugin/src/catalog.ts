import type { Workspace } from './graph.ts'
import { isAbsolute } from 'node:path'
import { sessionFacts, type EventRow } from './sessions.ts'

type Header = {
  id: string
  cwd?: string
  origin?: string
  parentSession?: string
  createdAt?: number
}
type Snapshot = { header: Header; revision?: string }
export type Registered = Workspace & { getSessionHeaders?: () => readonly Header[] }
type WorkspaceEntity = Omit<Registered, 'path'> & { path?: string; defaultEnvironmentId?: string }
export interface SessionHost {
  workspaceRegistry: {
    list(): WorkspaceEntity[]
    get(id: string): WorkspaceEntity | undefined
    environments?: { mainDirectory(id: string): string }
    archivedSessionIds?: readonly string[]
  }
  sessions: { get(id: string): { readEvents(): Promise<EventRow[]> } | undefined }
  sessionPersistence: {
    open(
      id: string,
      access: 'read',
    ): Promise<{ read(): Promise<{ events: EventRow[] }>; close(): Promise<void> }>
    list?(): Promise<readonly Snapshot[]>
  }
}
// DSH 0.4 moved the canonical path to its environment registry. Keep the original
// absolute SQLite key, and bind methods to the host entity rather than a spread copy.
export function workspaceOf(ctx: SessionHost, entity: WorkspaceEntity): Registered {
  const path = entity.defaultEnvironmentId
    ? ctx.workspaceRegistry.environments?.mainDirectory(entity.defaultEnvironmentId)
    : entity.path
  if (!path || !isAbsolute(path)) throw Error(`无法确定工作区「${entity.title}」的主目录`)
  return {
    id: entity.id,
    path,
    title: entity.title,
    sessionIds: [...entity.sessionIds],
    getSessionHeaders: entity.getSessionHeaders?.bind(entity),
  }
}
export type SessionInfo = {
  id: string
  title: string
  lastPromptAt: number | null
  updatedAt: number
  turns: number
  archived: boolean
  active: boolean
  parent?: string
  readOnly?: boolean
  unavailable?: boolean
}
type Entry = Snapshot & { parent?: string }

// Start with registry members only. A matching cwd, a catalog label or a fork
// parent alone is not permission to read a different conversation.
export async function sessionIndex(ctx: SessionHost, ws: Registered) {
  const members = new Map<string, Entry>(ws.sessionIds.map((id) => [id, { header: { id } }]))
  for (const header of ws.getSessionHeaders?.() ?? [])
    if (members.has(header.id)) members.set(header.id, { header })
  const pending = new Map<string, Snapshot[]>()
  for (const snap of (await ctx.sessionPersistence?.list?.()) ?? []) {
    const h = snap.header
    if (members.has(h.id)) members.set(h.id, snap)
    else if (h.origin === 'subagent' && h.parentSession && h.cwd === ws.path) {
      const siblings = pending.get(h.parentSession) ?? []
      siblings.push(snap)
      pending.set(h.parentSession, siblings)
    }
  }
  // Map iteration also visits newly admitted descendants, in parent-first order.
  for (const id of members.keys()) {
    for (const snap of pending.get(id) ?? [])
      if (!members.has(snap.header.id)) members.set(snap.header.id, snap)
  }
  for (const [id, entry] of members) {
    const h = entry.header
    if (h.origin === 'subagent' && h.parentSession && members.has(h.parentSession))
      members.set(id, { ...entry, parent: h.parentSession })
  }
  return members
}
export async function readSession(ctx: SessionHost, members: Map<string, Entry>, id: string) {
  if (!members.has(id)) throw Error('只能引用本工作区中的会话或其子代理')
  const live = ctx.sessions.get(id)
  if (live) return live.readEvents()
  const stored = await ctx.sessionPersistence.open(id, 'read')
  try {
    return (await stored.read()).events
  } finally {
    await stored.close()
  }
}

type Facts = ReturnType<typeof sessionFacts>
// Cache metadata only for cold logs. The persistence token is scoped to one provider.
const caches = new WeakMap<
  SessionHost['sessionPersistence'],
  Map<string, { revision: string; facts: Facts }>
>()
export async function sessionCatalog(
  ctx: SessionHost,
  ws: Registered,
  members: Map<string, Entry>,
  current?: string,
  excludeCurrent = false,
) {
  const archived = new Set(ctx.workspaceRegistry?.archivedSessionIds)
  const cache =
    caches.get(ctx.sessionPersistence) ?? new Map<string, { revision: string; facts: Facts }>()
  if (ctx.sessionPersistence) caches.set(ctx.sessionPersistence, cache)
  const metadata = new Map<string, Facts>()
  for (const [id, { revision }] of members) {
    const hit = cache.get(id)
    const cold = !ctx.sessions.get(id)
    if (cold && revision && hit?.revision === revision) {
      metadata.set(id, hit.facts)
      continue
    }
    try {
      const facts = sessionFacts(await readSession(ctx, members, id))
      metadata.set(id, facts)
      if (cold && revision) {
        if (cache.size >= 1000) cache.delete(cache.keys().next().value!)
        cache.set(id, { revision, facts })
      }
    } catch {
      // One inaccessible log should not hide the rest of the workspace.
    }
  }
  const sessions: SessionInfo[] = []
  for (const [id, { header, parent }] of members) {
    if (excludeCurrent && current === id) continue
    const facts = metadata.get(id)
    const label = parent && metadata.get(parent)?.children.get(id)
    sessions.push({
      id,
      title: facts?.title || label || facts?.fallback || id,
      lastPromptAt: facts?.lastPromptAt ?? null,
      updatedAt: Math.max(header.createdAt ?? 0, facts?.updatedAt ?? 0),
      turns: facts?.turns ?? 0,
      archived: archived.has(id),
      active: id === current,
      ...(parent ? { parent, readOnly: true } : {}),
      ...(!facts ? { unavailable: true } : {}),
    })
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  return {
    workspace: { id: ws.id, title: ws.title },
    sessions,
    sessionIds: sessions.map((s) => s.id),
    children: sessions.flatMap((s) => (s.parent ? [{ id: s.id, parent: s.parent }] : [])),
  }
}
export type SessionCatalog = Awaited<ReturnType<typeof sessionCatalog>>
