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
  Hand,
  MousePointer2,
  MessageSquarePlus,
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
type View = Point & { k: number }
type Gesture = Point & {
  pointer: number
  view: View
  origins?: Map<string, Point>
  id?: string
  pan: boolean
}
type Box = { left: number; top: number; width: number; height: number }
function box(t: Point, e: ReactPointerEvent, rect: DOMRect): Box {
  return {
    left: Math.min(t.x, e.clientX) - rect.left,
    top: Math.min(t.y, e.clientY) - rect.top,
    width: Math.abs(e.clientX - t.x),
    height: Math.abs(e.clientY - t.y),
  }
}
function positions(t: Gesture, dx: number, dy: number) {
  return Object.fromEntries(
    Array.from(t.origins!, ([id, p]) => [
      id,
      { x: Math.round(p.x + dx / t.view.k), y: Math.round(p.y + dy / t.view.k) },
    ]),
  )
}

// Tile in device pixels: fractional CSS gradient tiles can lose entire rows of dots.
function Grid({ view }: { view: View }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const current = useRef(view)
  const draw = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const el = ref.current!
    const ctx = el.getContext('2d')!
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const tile = document.createElement('canvas')
    let color = ''
    draw.current = () => {
      const { x, y, k } = current.current
      const dpr = window.devicePixelRatio || 1
      const w = Math.round(el.clientWidth * dpr),
        h = Math.round(el.clientHeight * dpr)
      if (!w || !h) return
      if (el.width !== w) el.width = w
      if (el.height !== h) el.height = h
      const step = Math.round(Math.max(12, 22 * k) * dpr)
      const ink = getComputedStyle(el).getPropertyValue('--dot').trim()
      if (tile.width !== step || color !== ink) {
        tile.width = tile.height = step
        const brush = tile.getContext('2d')!
        brush.fillStyle = color = ink
        brush.arc(step / 2, step / 2, 1.1 * dpr, 0, Math.PI * 2)
        brush.fill()
      }
      const dx = Math.round(x * dpr) % step,
        dy = Math.round(y * dpr) % step
      ctx.setTransform(1, 0, 0, 1, dx, dy)
      ctx.clearRect(-dx, -dy, w, h)
      ctx.fillStyle = ctx.createPattern(tile, 'repeat')!
      ctx.fillRect(-dx, -dy, w, h)
    }
    const resize = new ResizeObserver(draw.current)
    resize.observe(el)
    window.addEventListener('resize', draw.current)
    dark.addEventListener('change', draw.current)
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', draw.current)
      dark.removeEventListener('change', draw.current)
    }
  }, [])
  useLayoutEffect(() => {
    current.current = view
    draw.current()
  }, [view])
  return <canvas ref={ref} className="gv-grid" aria-hidden="true" />
}
interface Props {
  visible: Graph
  marked: string[]
  mark: (ids: string[]) => void
  folded: string[]
  toggle: (id: string) => void
  reset: () => void
  state: State
  selected?: Node
  onSelect: (id: string) => void
  move: (positions: Record<string, Point>, arrange?: boolean) => void
  chat: (n: Node) => void
  busy: boolean
  locked: boolean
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
  mark,
  folded,
  toggle,
  reset,
  selected,
  onSelect,
  move,
  chat,
  busy,
  locked,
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
  const [moving, drag] = useState<Record<string, Point> | null>(null)
  const [pan, setPan] = useState(false)
  const [selection, setSelection] = useState<Box>()
  const start = useRef<Gesture | null>(null)
  const index = new Map(graph.nodes.map((n) => [n.id, n]))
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
      if (start.current) return
      const rect = el.getBoundingClientRect()
      zoom(Math.exp(-0.0014 * e.deltaY), e.clientX - rect.left, e.clientY - rect.top)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  function down(e: ReactPointerEvent, n?: Node) {
    if ((e.button !== 0 && e.button !== 1) || start.current) return
    e.stopPropagation()
    const hand = pan || e.button === 1
    if (n && locked && !hand) return
    if (e.button === 1) e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const group =
      n && marked.includes(n.id) ? graph.nodes.filter((m) => marked.includes(m.id)) : n ? [n] : []
    start.current = {
      x: e.clientX,
      y: e.clientY,
      view,
      id: n?.id,
      pan: hand,
      pointer: e.pointerId,
      origins: !hand && n ? new Map(group.map((m) => [m.id, m])) : undefined,
    }
  }
  function slide(e: ReactPointerEvent) {
    const t = start.current
    if (!t || t.pointer !== e.pointerId) return
    const dx = e.clientX - t.x,
      dy = e.clientY - t.y
    if (t.pan) setView({ ...t.view, x: t.view.x + dx, y: t.view.y + dy })
    else if (t.origins) drag(positions(t, dx, dy))
    else setSelection(box(t, e, area.current!.getBoundingClientRect()))
  }
  function cancel(e: ReactPointerEvent) {
    if (start.current?.pointer !== e.pointerId) return
    start.current = null
    drag(null)
    setSelection(undefined)
  }
  function release(e: ReactPointerEvent) {
    const t = start.current
    if (!t || t.pointer !== e.pointerId) return
    cancel(e)
    if (t.pan) return
    const dx = e.clientX - t.x,
      dy = e.clientY - t.y
    const moved = Math.abs(dx) + Math.abs(dy) > 4
    const extend = e.ctrlKey || e.metaKey || e.shiftKey
    if (!t.id) {
      const rect = box(t, e, area.current!.getBoundingClientRect())
      const hits = moved
        ? graph.nodes
            .filter((n) => {
              const x = t.view.x + n.x * t.view.k,
                y = t.view.y + n.y * t.view.k
              return (
                x < rect.left + rect.width &&
                x + W * t.view.k > rect.left &&
                y < rect.top + rect.height &&
                y + H * t.view.k > rect.top
              )
            })
            .map((n) => n.id)
        : []
      mark(extend ? [...new Set([...marked, ...hits])] : hits)
    } else if (moved) move(positions(t, dx, dy))
    else if (extend) toggle(t.id)
    else {
      if (marked.length && !marked.includes(t.id)) mark([])
      onSelect(t.id)
    }
  }
  function pos(n: Node) {
    return moving?.[n.id] ?? n
  }
  function focus(n: Node) {
    onSelect(n.id)
    setSearch('')
    const el = area.current!
    setView({ x: (el.clientWidth - W) / 2 - n.x, y: (el.clientHeight - H) / 2 - n.y, k: 1 })
  }
  const found = graph.nodes.filter((n) =>
    [n.id, n.title, n.text, n.summary, n.description ?? '', n.group ?? '', ...(n.tags ?? [])].some(
      (s) => s.toLowerCase().includes(search.toLowerCase()),
    ),
  )
  return (
    <div
      className={`gv-canvas${pan ? ' gv-pan' : ''}`}
      ref={area}
      onPointerDown={(e) => down(e)}
      onPointerMove={slide}
      onPointerUp={release}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      <Grid view={view} />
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
                  const a = pos(index.get(p.from)!),
                    b = pos(n),
                    x = a.x + W / 2,
                    y = a.y + H,
                    end = b.x + W / 2,
                    bend = Math.max(21, Math.abs(b.y - y) * 0.5)
                  return (
                    <path
                      key={JSON.stringify([p.from, n.id])}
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
                <div
                  key={n.id}
                  className={`gv-node${moving?.[n.id] ? ' moving' : ''}`}
                  style={{ left: p.x, top: p.y, width: W, height: H }}
                >
                  <button
                    className={`gv-card gv-${n.kind}${n.id === selected?.id ? ' selected' : ''}${marked.includes(n.id) ? ' marked' : ''}`}
                    aria-pressed={n.id === selected?.id}
                    onPointerDown={(e) => down(e, n)}
                    onClick={(e) => {
                      if (e.detail === 0) onSelect(n.id)
                    }}
                    onDoubleClick={() => !pan && !busy && edit(getNode(state.graph, n.id))}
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
                  {!pan && (
                    <button
                      className="gv-card-chat"
                      title="开启对话"
                      aria-label={`开启对话：${n.title}`}
                      disabled={busy}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => chat(n)}
                    >
                      <MessageSquarePlus />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          {selection && <div className="gv-marquee" style={selection} />}
          <div
            className="gv-modes"
            role="group"
            aria-label="画布模式"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              title="移动节点 / 框选"
              aria-label="移动节点"
              aria-pressed={!pan}
              onClick={() => setPan(false)}
            >
              <MousePointer2 />
            </button>
            <button
              title="移动画布"
              aria-label="移动画布"
              aria-pressed={pan}
              onClick={() => setPan(true)}
            >
              <Hand />
            </button>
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
            <button
              title="自动排列"
              disabled={locked}
              onClick={() => move(layout(state.graph), true)}
            >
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
