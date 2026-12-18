import { useState, useRef, useLayoutEffect, type PointerEvent as ReactPointerEvent } from 'react'
import {
  BookOpen,
  GitBranch,
  Blocks,
  Camera,
  FileText,
  Expand,
  Plus,
  Minus,
  Search,
  Waypoints,
  LockKeyhole,
  AlertTriangle,
  Layers,
  CornerDownLeft,
} from 'lucide-react'
import {
  displayName,
  getNode,
  labels,
  layout,
  type Graph,
  type Node,
  type Point,
  type State,
} from './graph.ts'
export const icons = {
  note: BookOpen,
  task: GitBranch,
  skill: Blocks,
  snapshot: Camera,
  result: FileText,
}
export function Badge({ node: n }: { node: Node }) {
  const Icon = icons[n.kind]
  return (
    <span className={`gv-badge gv-${n.kind}`}>
      <Icon size={15} />
      {labels[n.kind]}
    </span>
  )
}
const W = 222,
  H = 116
interface Props {
  visible: Graph
  marked: string[]
  folded: string[]
  toggle: (id: string) => void
  reset: () => void
  state: State
  selected?: Node
  onSelect: (id: string) => void
  move: (positions: Record<string, Point>) => void
  add: () => void
  importFile: () => void
  edit: (n: Node) => void
  recenter: number
  active: Set<string>
}
export function Canvas({
  state,
  visible,
  marked,
  folded,
  toggle,
  reset,
  selected,
  onSelect,
  move,
  add,
  importFile,
  edit,
  recenter,
  active,
}: Props) {
  const { changes } = state,
    graph = visible
  const area = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 40, y: 40, k: 1 })
  const [search, setSearch] = useState('')
  const [moving, drag] = useState<{ id: string; point: Point } | null>(null)
  const start = useRef<{ x: number; y: number; origin: Point; id?: string } | null>(null)
  function fit() {
    const el = area.current
    if (!el || !graph.nodes.length) return
    const xs = graph.nodes.map((n) => n.x),
      ys = graph.nodes.map((n) => n.y)
    const left = Math.min(...xs),
      top = Math.min(...ys),
      w = Math.max(...xs) - left + W,
      h = Math.max(...ys) - top + H
    const k = Math.max(0.18, Math.min(1.1, (el.clientWidth - 74) / w, (el.clientHeight - 142) / h))
    setView({
      k,
      x: (el.clientWidth - w * k) / 2 - left * k,
      y: (el.clientHeight - h * k) / 2 - top * k,
    })
  }
  useLayoutEffect(fit, [recenter, graph.nodes.length])
  function zoom(ratio: number, cx?: number, cy?: number) {
    const el = area.current!,
      px = cx ?? el.clientWidth / 2,
      py = cy ?? el.clientHeight / 2
    setView((v) => {
      const k = Math.min(2, Math.max(0.18, v.k * ratio))
      return { x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k, k }
    })
  }
  useLayoutEffect(() => {
    const el = area.current!
    function wheel(e: WheelEvent) {
      if ((e.target as HTMLElement).closest('.gv-finder,.gv-tools')) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      zoom(Math.exp(-0.0014 * e.deltaY), e.clientX - rect.left, e.clientY - rect.top)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  function down(e: ReactPointerEvent, n?: Node) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current = { x: e.clientX, y: e.clientY, origin: n ?? view, id: n?.id }
  }
  function slide(e: ReactPointerEvent) {
    const t = start.current
    if (!t) return
    const dx = e.clientX - t.x,
      dy = e.clientY - t.y
    if (t.id) drag({ id: t.id, point: { x: t.origin.x + dx / view.k, y: t.origin.y + dy / view.k } })
    else setView({ ...view, x: t.origin.x + dx, y: t.origin.y + dy })
  }
  function release(e: ReactPointerEvent) {
    const t = start.current
    start.current = null
    drag(null)
    if (!t?.id) return
    if (moving && Math.abs(e.clientX - t.x) + Math.abs(e.clientY - t.y) > 4)
      move({ [t.id]: moving.point })
    else if (e.ctrlKey || e.metaKey || e.shiftKey) toggle(t.id)
    else onSelect(t.id)
  }
  function pos(n: Node) {
    return moving?.id === n.id ? moving.point : n
  }
  function focus(n: Node) {
    onSelect(n.id)
    setSearch('')
    const el = area.current!
    setView({ x: (el.clientWidth - W) / 2 - n.x, y: (el.clientHeight - H) / 2 - n.y, k: 1 })
  }
  const found = graph.nodes.filter((n) =>
    [n.id, n.title, n.text, n.summary, n.group ?? '', ...(n.tags ?? [])].some((s) =>
      s.toLowerCase().includes(search.toLowerCase()),
    ),
  )
  return (
    <div
      className="gv-canvas"
      ref={area}
      style={{
        backgroundPosition: `${view.x}px ${view.y}px`,
        backgroundSize: `${Math.max(12, 22 * view.k)}px ${Math.max(12, 22 * view.k)}px`,
      }}
      onPointerDown={(e) => down(e)}
      onPointerMove={slide}
      onPointerUp={release}
      onPointerCancel={() => {
        start.current = null
        drag(null)
      }}
    >
      {!graph.nodes.length && state.graph.nodes.length ? (
        <div className="gv-empty">
          <p>没有符合条件的节点</p>
          <button onClick={reset}>重置视图</button>
        </div>
      ) : !graph.nodes.length ? (
        <div className="gv-empty" onPointerDown={(e) => e.stopPropagation()}>
          <div className="gv-emblem">
            <Waypoints size={34} />
          </div>
          <h2>从一份项目知识开始</h2>
          <p>
            记录已确认的事实，或从已有会话中选取回复。
            <br />
            保存快照后，随时分支、对话、汇总。
          </p>
          <div className="gv-row">
            <button className="primary" onClick={add}>
              <Plus />
              创建首个节点
            </button>
            <button onClick={importFile}>
              <Blocks />
              导入 Skill
            </button>
          </div>
        </div>
      ) : (
        <>
          <div
            className="gv-layer"
            style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.k})` }}
          >
            <svg className="gv-wires" width="1" height="1">
              {graph.nodes.flatMap((n) =>
                n.parents.map((p) => {
                  const a = pos(getNode(graph, p.from)),
                    b = pos(n),
                    x = a.x + W / 2,
                    y = a.y + H,
                    end = b.x + W / 2,
                    bend = Math.max(21, Math.abs(b.y - y) * 0.5)
                  return (
                    <path
                      key={p.from + n.id}
                      d={`M ${x} ${y} C ${x} ${y + bend}, ${end} ${b.y - bend}, ${end} ${b.y}`}
                      fill="none"
                      stroke={
                        p.mode === 'off' ? '#bcbcb7' : n.id === selected?.id ? '#38856a' : '#9db8af'
                      }
                      strokeWidth={2}
                      strokeDasharray={
                        p.mode === 'off' ? '2 6' : p.mode === 'summary' ? '7 5' : undefined
                      }
                    />
                  )
                }),
              )}
            </svg>
            {graph.nodes.map((n) => {
              const p = pos(n),
                stale = changes[n.id],
                running = n.runs.some((r) => active.has(r.session))
              return (
                <button
                  key={n.id}
                  className={`gv-card gv-${n.kind}${n.id === selected?.id ? ' selected' : ''}${marked.includes(n.id) ? ' marked' : ''}`}
                  aria-pressed={n.id === selected?.id}
                  style={{ left: p.x, top: p.y, width: W, height: H }}
                  onPointerDown={(e) => down(e, n)}
                  onClick={(e) => {
                    if (e.detail === 0) onSelect(n.id)
                  }}
                  onDoubleClick={() => edit(getNode(state.graph, n.id))}
                  title={displayName(state.graph, n)}
                  data-node={n.title}
                >
                  <span className="gv-between">
                    <Badge node={n} />
                    <small>
                      {n.frozen && <LockKeyhole size={12} />} v{n.version}
                    </small>
                  </span>
                  <strong>
                    {marked.includes(n.id) ? '✓ ' : ''}
                    {n.title}
                  </strong>
                  <span className="gv-cardfoot">
                    {folded.includes(n.id) ? (
                      '已折叠 · 展开子树'
                    ) : displayName(state.graph, n) !== n.title ? (
                      <span title={n.id}>
                        {n.group ?? ''} · {n.id.slice(-10)}
                      </span>
                    ) : stale ? (
                      <span className="gv-alert">
                        <AlertTriangle />
                        需复核 · {stale.length} 个文件
                      </span>
                    ) : running ? (
                      <span className="gv-live">运行中</span>
                    ) : n.runs.length ? (
                      `${n.runs.length} 个会话`
                    ) : (
                      n.summary || n.text || '待开始'
                    )}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="gv-finder" onPointerDown={(e) => e.stopPropagation()}>
            <Search />
            <input
              aria-label="搜索节点"
              value={search}
              placeholder="搜索标题和内容"
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setSearch('')
                if (e.key === 'Enter' && found[0]) focus(found[0])
              }}
            />
            {search && (
              <div className="gv-hits">
                {found.map((n) => (
                  <button key={n.id} onClick={() => focus(n)}>
                    {displayName(state.graph, n)}
                    <CornerDownLeft />
                  </button>
                ))}
                {!found.length && <small>没有匹配节点</small>}
              </div>
            )}
          </div>
          <div className="gv-tools" onPointerDown={(e) => e.stopPropagation()}>
            <button title="缩小" onClick={() => zoom(0.84)}>
              <Minus />
            </button>
            <button title="还原比例" onClick={() => zoom(1 / view.k)}>
              {Math.round(view.k * 100)}%
            </button>
            <button title="放大" onClick={() => zoom(1.2)}>
              <Plus />
            </button>
            <i />
            <button title="适应画布" onClick={fit}>
              <Expand />
            </button>
            <button title="自动排列" onClick={() => move(layout(state.graph))}>
              <Layers />
              排列
            </button>
          </div>
          <span className="gv-counter">
            {graph.nodes.length} 个节点 · {graph.nodes.filter((n) => n.frozen).length} 份快照
          </span>
        </>
      )}
    </div>
  )
}
