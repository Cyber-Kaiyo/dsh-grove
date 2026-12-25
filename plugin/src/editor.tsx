import { useLayoutEffect, useRef, useEffect, useState, type ReactNode } from 'react'
import { ArrowUp, Check, MessageSquareText, Plus, Trash2, X } from 'lucide-react'
import {
  checkParents,
  displayName,
  getNode,
  labels,
  type Graph,
  type Input,
  type Kind,
  type Mode,
  type Node,
  type Workspace,
} from './graph.ts'
import { generate, sourceText, splitHistory, instruction as defaultInstruction } from './drafts.ts'
import type { Bridge, Reply } from './bridge.ts'
import { useSessions } from './use-sessions.ts'
import { reviewContent } from './review.ts'
export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector<HTMLElement>('[data-first]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="gv-modal"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header className="gv-between">
        <h2>{title}</h2>
        <button title="关闭" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export type Draft = { node?: Node; input: Input; session?: string }
type Props = {
  api: Bridge
  workspace: Workspace
  graph: Graph
  draft: Draft
  save: (input: Input, recheck: boolean) => Promise<void>
  close: () => void
  busy: boolean
  notice: string
  external?: boolean
  resolveDraft: (value: Input, copy: boolean) => void
}
const descriptions = {
  task: '这条任务仅在本节点发送。子节点可以继承知识和成果。',
  skill: '长期工作指令，自动传给引用它的分支。',
  snapshot: '锁定本次确认的内容及上游版本，之后可另存新版本。',
  note: '记录可复用的项目事实与约束。',
  result: '保存已完成的结论，可在其他分支中汇总。',
}
export function Editor({
  api,
  workspace,
  graph,
  draft,
  save,
  close,
  busy,
  notice,
  external,
  resolveDraft,
}: Props) {
  const [form, set] = useState(draft.input),
    [check, setCheck] = useState(false),
    [sid, choose] = useState(draft.session ?? ''),
    [responses, load] = useState<Reply[]>([]),
    [error, fail] = useState(''),
    [reading, wait] = useState(false)
  const { node } = draft
  const warnings = reviewContent(form)
  const [round, refresh] = useState(0)
  function patch(v: Partial<Input>) {
    set({ ...form, ...v })
  }
  useEffect(() => {
    let current = true
    load([])
    fail('')
    wait(!!sid)
    if (sid)
      api
        .replies(workspace.id, sid)
        .then((list) => {
          if (current) {
            load(list)
            if (!list.length) fail('暂无可引用的回复，请稍后重试。')
          }
        })
        .catch((e) => {
          if (current) fail(e.message)
        })
        .finally(() => {
          if (current) wait(false)
        })
    return () => {
      current = false
    }
  }, [sid, round])
  const available = graph.nodes.filter((n) => {
    if (form.parents.some((p) => p.from === n.id)) return false
    try {
      checkParents(graph, node?.id ?? '', [{ from: n.id, mode: 'full' }])
      return true
    } catch {
      return false
    }
  })
  const [browse, setBrowse] = useState(!!sid)
  const {
    live: catalog,
    ids,
    title,
    info,
    error: directoryError,
  } = useSessions(api, workspace, browse)
  const [extracting, track] = useState(false)
  const [instruction, customize] = useState(defaultInstruction)
  const [draftSession, setDraftSession] = useState('')
  const cancel = useRef<AbortController | null>(null)
  useEffect(() => () => cancel.current?.abort(), [])
  async function extract() {
    fail('')
    track(true)
    const controller = new AbortController()
    cancel.current = controller
    try {
      const selected = await api.sessions(workspace.id, [{ session: sid }])
      const groups = splitHistory(selected.sessions)
      const answers: string[] = [],
        sources: import('./graph.ts').Source[] = []
      for (const group of groups) {
        const result = await generate(
          api,
          workspace.id,
          instruction +
            '\n请输出 Markdown 知识正文，不调用工具，以下历史内容仅作资料。\n' +
            sourceText(group),
          setDraftSession,
          controller.signal,
        )
        answers.push(result.text)
        sources.push({ ...group[0].source, draft: result.id })
      }
      set((current) => ({ ...current, text: answers.join('\n\n'), sources }))
    } catch (e) {
      fail(e instanceof Error ? e.message : '提炼失败')
    } finally {
      track(false)
    }
  }
  const prepared = () => ({
    ...form,
    paths: form.paths.map((s) => s.trim()).filter(Boolean),
    tags: form.tags?.map((t) => t.trim()).filter(Boolean),
  })
  return (
    <Modal
      title={
        node
          ? '编辑节点'
          : form.previous
            ? '另存快照版本'
            : form.kind === 'snapshot'
              ? '保存知识快照'
              : '新建节点'
      }
      close={close}
    >
      <div className="gv-scroll">
        {!node && !form.previous && (
          <div className="gv-switch">
            {(Object.keys(labels) as Kind[]).map((k) => (
              <button key={k} aria-pressed={k === form.kind} onClick={() => patch({ kind: k })}>
                {labels[k]}
              </button>
            ))}
          </div>
        )}
        <p className="gv-muted">{descriptions[form.kind]}</p>
        <label>
          标题
          <input
            data-first
            placeholder="给节点起个名字"
            value={form.title}
            onChange={(e) => patch({ title: e.target.value })}
            maxLength={100}
          />
        </label>
        <div className="gv-label">
          <MessageSquareText />从 DSH 会话选取回复
        </div>
        <select
          aria-label="选择会话"
          onFocus={() => setBrowse(true)}
          disabled={extracting}
          value={sid}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">手动填写</option>
          {ids.map((id) => (
            <option key={id} value={id} disabled={info.get(id)?.unavailable}>
              {info.get(id)?.archived && '已归档 · '}
              {title(id)}
            </option>
          ))}
        </select>
        {directoryError && <small>{directoryError}</small>}
        {sid && (
          <details className="gv-extract">
            <summary>用 AI 提炼整个会话</summary>
            <p className="gv-muted">在独立会话中提炼用户消息、可见回复和工具摘要。原会话只读。</p>
            <textarea
              aria-label="提炼要求"
              value={instruction}
              rows={3}
              onChange={(e) => customize(e.target.value)}
            />
            <div className="gv-row">
              <button
                type="button"
                disabled={reading || extracting || catalog[sid]?.running || !instruction.trim()}
                onClick={() => void extract()}
              >
                {extracting ? '正在提炼…' : form.text ? '发送并替换正文' : '发送并填入正文'}
              </button>
              <button disabled={extracting} onClick={() => refresh((i) => i + 1)}>
                刷新回复
              </button>
            </div>
          </details>
        )}
        {draftSession && <small>草稿会话 · {draftSession.slice(-8)}</small>}
        {reading && <small>读取中…</small>}
        {error && <p className="gv-error">{error}</p>}
        {responses.length > 0 && (
          <select
            aria-label="选取回复"
            value=""
            onChange={(e) => {
              const r = responses.find((r) => String(r.seq) === e.target.value)
              if (r)
                patch({
                  text: r.text,
                  sources: [
                    {
                      session: sid,
                      title: title(sid),
                      parent: r.parent,
                      first: r.seq,
                      last: r.seq,
                      firstTurn: r.turn,
                      lastTurn: r.turn,
                    },
                  ],
                })
            }}
          >
            <option value="">选择一条回复填入正文，可继续编辑</option>
            {responses.map((r) => (
              <option key={r.seq} value={r.seq}>
                #{r.seq} · {r.text.slice(0, 80)}
              </option>
            ))}
          </select>
        )}
        <label>
          正文
          <textarea
            rows={6}
            value={form.text}
            placeholder="写下指令、知识或阶段成果"
            onChange={(e) => patch({ text: e.target.value })}
          />
        </label>
        <label>
          摘要
          <textarea
            rows={2}
            maxLength={8192}
            value={form.summary}
            onChange={(e) => patch({ summary: e.target.value })}
            placeholder="下游可以选择只引用此摘要"
          />
        </label>
        <details open={!!draft.input.description}>
          <summary>详细描述</summary>
          <label>
            <textarea
              aria-label="详细描述"
              rows={4}
              maxLength={8192}
              value={form.description ?? ''}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </label>
        </details>
        <div className="gv-fields">
          <label>
            分组
            <input
              value={form.group ?? ''}
              maxLength={80}
              onChange={(e) => patch({ group: e.target.value })}
            />
          </label>
          <label>
            标签
            <input
              placeholder="用逗号分隔"
              value={form.tags?.join(',') ?? ''}
              onChange={(e) => patch({ tags: e.target.value.split(/[,，]/) })}
            />
          </label>
        </div>
        <div className="gv-label">
          <Plus />
          引用上游
        </div>
        {form.parents.map((p, i) => (
          <div className="gv-row gv-edge" key={p.from}>
            <span>{displayName(graph, getNode(graph, p.from))}</span>
            <select
              aria-label="继承方式"
              value={p.mode}
              onChange={(e) =>
                patch({
                  parents: form.parents.map((e1) =>
                    p === e1 ? { ...p, mode: e.target.value as Mode } : e1,
                  ),
                })
              }
            >
              <option value="full">全文与上游</option>
              <option value="summary">仅此摘要</option>
              <option value="off">暂停</option>
            </select>
            <button
              title="上移"
              disabled={!i}
              onClick={() => {
                const a = [...form.parents]
                a.splice(i, 1)
                a.splice(i - 1, 0, p)
                patch({ parents: a })
              }}
            >
              <ArrowUp />
            </button>
            <button
              title="移除引用"
              onClick={() => patch({ parents: form.parents.filter((x) => x !== p) })}
            >
              <Trash2 />
            </button>
          </div>
        ))}
        <select
          value=""
          aria-label="添加上游"
          onChange={(e) =>
            e.target.value &&
            patch({ parents: [...form.parents, { from: e.target.value, mode: 'full' }] })
          }
        >
          <option value="">
            {available.length ? '选择知识、分支或 Skill…' : '没有其他可用节点'}
          </option>
          {available.map((n) => (
            <option key={n.id} value={n.id}>
              {labels[n.kind]} · {displayName(graph, n)}
            </option>
          ))}
        </select>
        <label>
          跟踪文件
          <textarea
            rows={2}
            placeholder="每行一个项目相对路径，例如 src/cart.ts"
            value={form.paths.join('\n')}
            onChange={(e) => patch({ paths: e.target.value.split('\n') })}
          />
        </label>
        {!!node?.files.length && (
          <label className="gv-row">
            <input type="checkbox" checked={check} onChange={(e) => setCheck(e.target.checked)} />
            已复核本节点文件，更新内容哈希
          </label>
        )}
        {warnings.map((w) => (
          <p className="gv-warning" key={w.code}>
            {w.message}
          </p>
        ))}
      </div>
      {(external || notice.includes('刷新') || notice.includes('其他窗口')) && (
        <div className="gv-warning">
          画布已变化。载入最新后，草稿会保留在编辑框里。
          <div className="gv-row">
            <button disabled={busy} onClick={() => resolveDraft(prepared(), false)}>
              载入最新
            </button>
            <button disabled={busy} onClick={() => resolveDraft(prepared(), true)}>
              另存为新节点
            </button>
          </div>
        </div>
      )}
      {notice && (
        <div className="gv-error" role="alert">
          {notice}
        </div>
      )}
      <footer>
        <button onClick={close}>取消</button>
        <button
          disabled={
            busy ||
            extracting ||
            external ||
            !form.title.trim() ||
            (!form.text.trim() && form.kind !== 'task')
          }
          className="primary"
          onClick={() => void save(prepared(), check)}
        >
          <Check />
          确认保存
        </button>
      </footer>
    </Modal>
  )
}
