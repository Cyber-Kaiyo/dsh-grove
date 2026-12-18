import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Bridge } from './bridge.ts'
import type { SessionCatalog } from './catalog.ts'
import type { Workspace } from './graph.ts'

export function useSessions(api: Bridge, ws: Workspace, enabled: boolean, current?: string) {
  const live = useSyncExternalStore(api.subscribe, api.snapshot).byId
  const [data, set] = useState<SessionCatalog>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    api.catalog(ws.id, current).then(
      (result) => {
        if (!cancelled) set(result)
      },
      () => {
        if (!cancelled) fail('完整目录读取失败，当前仅显示已登记的会话。')
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, ws.id, enabled, current])
  const info = new Map(data?.sessions.map((s) => [s.id, s]))
  const name = (id: string) =>
    live[id]?.displayTitle || live[id]?.title || info.get(id)?.title || id
  const title = (id: string) => {
    const parent = info.get(id)?.parent
    return (parent ? `子代理 · ${name(parent).slice(0, 60)} / ${name(id)}` : name(id)).slice(0, 256)
  }
  return {
    live,
    info,
    title,
    ids: data?.sessionIds ?? ws.sessionIds,
    loading: enabled && !data && !error,
    error,
  }
}
