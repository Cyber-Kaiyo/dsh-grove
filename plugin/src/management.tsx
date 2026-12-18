import { useState } from 'react'
import { labels, type Action, type Graph } from './graph.ts'
export const emptyFilters = () => ({ kind: '', source: '', group: '', tag: '', start: '', end: '' })
type Filters = ReturnType<typeof emptyFilters>
export function visibleGraph(graph: Graph, f: Filters, folded: string[]) {
  const hidden = new Set<string>()
  for (let count = 0; count < graph.nodes.length; count++) {
    const size = hidden.size
    for (const n of graph.nodes)
      if (n.parents.length && n.parents.every((p) => hidden.has(p.from) || folded.includes(p.from)))
        hidden.add(n.id)
    if (hidden.size === size) break
  }
  const nodes = graph.nodes.filter((n) => {
    if (
      hidden.has(n.id) ||
      (f.kind && n.kind !== f.kind) ||
      (f.group && n.group !== f.group) ||
      (f.tag && !n.tags?.includes(f.tag))
    )
      return false
    if (
      (f.start && n.created < new Date(f.start + 'T00:00:00').getTime()) ||
      (f.end && n.created > new Date(f.end + 'T23:59:59.999').getTime())
    )
      return false
    if (f.source === 'manual') return !n.sources?.length && !n.runs.length && !n.skillHeader
    if (f.source === 'skill') return !!n.skillHeader
    if (f.source === 'session') return !!n.sources?.length || !!n.runs.length
    if (f.source)
      return (
        !!n.sources?.some((s) => s.session === f.source) ||
        n.runs.some((r) => r.session === f.source)
      )
    return true
  })
  const ids = new Set(nodes.map((n) => n.id))
  return {
    rev: graph.rev,
    nodes: nodes.map((n) => ({ ...n, parents: n.parents.filter((p) => ids.has(p.from)) })),
  }
}
type Props = {
  graph: Graph
  visible: Graph
  filters: Filters
  filter: (f: Filters) => void
  marked: string[]
  mark: (ids: string[]) => void
  reset: () => void
  busy: boolean
  runAction: (a: Action) => Promise<void>
  remove: () => void
  migrate: () => void
}
export function Management({
  graph,
  visible,
  filters,
  filter,
  marked,
  mark,
  reset,
  busy,
  runAction,
  remove,
  migrate,
}: Props) {
  const [group, setGroup] = useState(''),
    [tags, setTags] = useState('')
  const sources = new Map<string, string>([
    ['manual', '手动创建'],
    ['session', '来自会话'],
    ['skill', '导入 Skill'],
  ])
  for (const n of graph.nodes) {
    for (const s of n.sources ?? [])
      sources.set(s.session, (s.title ?? '会话') + ' · ' + s.session.slice(-8))
    for (const r of n.runs)
      if (!sources.has(r.session)) sources.set(r.session, '会话 · ' + r.session.slice(-8))
  }
  function select(k: keyof Filters, title: string, items: [string, string][]) {
    return (
      <select
        aria-label={title}
        value={filters[k]}
        onChange={(e) => filter({ ...filters, [k]: e.target.value })}
      >
        <option value="">全部{title}</option>
        {items.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    )
  }
  function list(items: string[]): [string, string][] {
    return [...new Set(items.filter(Boolean))].map((t) => [t, t])
  }
  return (
    <div className="gv-management">
      <div className="gv-row">
        {select('kind', '类型', Object.entries(labels))}
        {select('group', '分组', list(graph.nodes.map((n) => n.group ?? '')))}
        {select('tag', '标签', list(graph.nodes.flatMap((n) => n.tags ?? [])))}
        {select('source', '来源', [...sources])}
        <input
          type="date"
          aria-label="起始日期"
          value={filters.start}
          onChange={(e) => filter({ ...filters, start: e.target.value })}
        />
        至
        <input
          type="date"
          aria-label="结束日期"
          value={filters.end}
          onChange={(e) => filter({ ...filters, end: e.target.value })}
        />
        <button onClick={reset}>重置视图</button>
      </div>
      <div className="gv-row">
        <small>
          显示 {visible.nodes.length}/{graph.nodes.length} · 已选 {marked.length}
        </small>
        <button onClick={() => mark(visible.nodes.map((n) => n.id))}>全选可见</button>
        <button disabled={busy || !graph.nodes.length} onClick={migrate}>
          {marked.length ? '补全所选分组和标签' : '补全分组和标签'}
        </button>
        {marked.length ? (
          <>
            <button onClick={() => mark([])}>清空选择</button>
            <input
              aria-label="批量分组"
              placeholder="分组名称"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            />
            <button
              disabled={busy}
              onClick={() => void runAction({ type: 'batch', ids: marked, group })}
            >
              {group ? '设置分组' : '清除分组'}
            </button>
            <input
              aria-label="批量标签"
              placeholder="标签，用逗号分隔"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
            <button
              disabled={busy}
              onClick={() =>
                void runAction({
                  type: 'batch',
                  ids: marked,
                  tags: tags
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            >
              {tags ? '替换标签' : '清除标签'}
            </button>
            <button className="danger" onClick={remove}>
              批量删除
            </button>
          </>
        ) : (
          <small>按住 Ctrl / ⌘ 点击卡片可多选</small>
        )}
      </div>
    </div>
  )
}
