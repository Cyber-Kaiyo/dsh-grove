import { useRef, useState, type ReactNode } from 'react'
import { PanelRightClose } from 'lucide-react'

const sizeKey = 'grove.inspectorWidth'
const clamp = (width: number) => Math.round(Math.max(258, Math.min(720, width)))

export function Inspector({ children, collapse }: { children: ReactNode; collapse: () => void }) {
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(sizeKey)) || 328))
  const drag = useRef<{ x: number; width: number; id: number } | null>(null)
  function persist(next: number) {
    setWidth(clamp(next))
    localStorage.setItem(sizeKey, String(clamp(next)))
  }
  return (
    <aside className="gv-inspector" style={{ width }} aria-label="节点详情">
      <div
        className="gv-divider"
        role="separator"
        aria-label="调整详情栏宽度"
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-valuemin={258}
        aria-valuemax={720}
        tabIndex={0}
        onKeyDown={(e) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
          e.preventDefault()
          persist(
            e.key === 'Home'
              ? 258
              : e.key === 'End'
                ? 720
                : width + (e.key === 'ArrowLeft' ? 20 : -20),
          )
        }}
        onDoubleClick={() => persist(328)}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = {
            x: e.clientX,
            width: e.currentTarget.parentElement!.offsetWidth,
            id: e.pointerId,
          }
        }}
        onPointerMove={(e) => {
          const t = drag.current
          if (t?.id === e.pointerId) setWidth(clamp(t.width + t.x - e.clientX))
        }}
        onPointerUp={(e) => {
          const t = drag.current
          if (t?.id !== e.pointerId) return
          drag.current = null
          persist(t.width + t.x - e.clientX)
        }}
        onLostPointerCapture={() => {
          if (drag.current) setWidth(drag.current.width)
          drag.current = null
        }}
      />
      <button className="gv-collapse" onClick={collapse} title="收起详情栏" aria-label="收起详情栏">
        <PanelRightClose />
      </button>
      <div className="gv-info">{children}</div>
    </aside>
  )
}
