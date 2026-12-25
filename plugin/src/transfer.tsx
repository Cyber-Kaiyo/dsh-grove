import { useEffect, useRef, useState } from 'react'
import { useSessions } from './use-sessions.ts'
import type { Bridge, Report } from './bridge.ts'
import type { Workspace, Graph } from './graph.ts'
import type { Range, Selection } from './sessions.ts'
import {
  draftNodes,
  draftPrompt,
  generate,
  instruction,
  sourceText,
  splitHistory,
  type DraftNode,
} from './drafts.ts'
import { Modal } from './editor.tsx'
type Props = {
  api: Bridge
  ws: Workspace
  graph: Graph
  initial?: string
  origin?: string
  close: () => void
  done: (result: Report) => Promise<void>
}
function reason(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
export function Transfer({ api, ws, graph, initial, origin, close, done }: Props) {
  const [document, setDoc] = useState(initial ?? ''),
    [preview, show] = useState<Report>(),
    [mode, method] = useState<'merge' | 'replace'>('merge'),
    [autoLayout, arrange] = useState(false)
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [progress, note] = useState(''),
    [version, base] = useState(graph.rev)
  const [ranges, select] = useState<Range[]>(origin ? [{ session: origin }] : []),
    [tools, toggle] = useState(true),
    [filter, search] = useState(''),
    [selections, read] = useState<Selection[]>(),
    [request, ask] = useState(instruction)
  const [partial, savePartial] = useState<DraftNode[]>([])
  const [response, answer] = useState(''),
    [draftId, identify] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const [fromHistory, setHistory] = useState(initial === undefined)
  const directory = useSessions(api, ws, fromHistory, origin)
  const { title, info } = directory
  async function run(body: () => Promise<void>) {
    fail('')
    wait(true)
    try {
      await body()
    } catch (e) {
      fail(reason(e))
    } finally {
      wait(false)
      note('')
    }
  }
  function updateRanges(next: Range[]) {
    select(next)
    read(undefined)
    fail('')
    savePartial([])
    answer('')
  }
  async function material() {
    const value = await api.sessions(ws.id, ranges, tools)
    read(
      value.sessions.map((s) => ({
        ...s,
        source: { ...s.source, title: title(s.source.session) },
      })),
    )
  }
  async function extract() {
    if (!selections) return
    const control = new AbortController()
    controller.current = control
    const drafts: DraftNode[] = [],
      batches = splitHistory(selections),
      prefix = 'history-' + crypto.randomUUID().slice(0, 12)
    const group = `会话提炼 ${new Date().toLocaleDateString('zh-CN')}`
    for (const [i, batch] of batches.entries()) {
      note(`正在提炼 ${i + 1} / ${batches.length}`)
      const { id, text } = await generate(
        api,
        ws.id,
        draftPrompt(batch, request),
        identify,
        control.signal,
      )
      answer(text)
      drafts.push(...draftNodes(text, batch, id, `${prefix}-${i + 1}`, group))
      savePartial([...drafts])
      answer('')
    }
    if (drafts.length > 1 && !drafts.some((n) => n.parents.length)) {
      const root = prefix + '-overview'
      drafts.forEach((n) => (n.parents = [root]))
      drafts.unshift({
        id: root,
        kind: 'note',
        title: group,
        text: drafts.map((n) => `- ${n.title}`).join('\n'),
        summary: `${drafts.length} 条项目知识`,
        parents: [],
        group,
        sources: selections.map((s) => s.source),
      })
    }
    setDoc(JSON.stringify({ nodes: drafts }, null, 2))
    setHistory(false)
    show(undefined)
  }
  async function check() {
    const next = (await api.revision(ws.id)).rev
    base(next)
    const report = await api.importGraph(ws.id, next, document, true, { mode, autoLayout })
    show(report)
  }
  async function apply() {
    if (!preview?.valid) return
    const result = await api.importGraph(ws.id, version, document, false, { mode, autoLayout })
    if (!result.valid) {
      show(result)
      return
    }
    await done(result)
  }
  const visible = directory.ids.filter((id) =>
    `${title(id)} ${id} ${info.get(id)?.parent ?? ''}`.toLowerCase().includes(filter.toLowerCase()),
  )
  const selectable = visible.filter((id) => !info.get(id)?.unavailable && info.get(id)?.turns !== 0)
  return (
    <Modal
      title={fromHistory ? '批量提炼历史会话' : initial === undefined ? '审核知识草稿' : '导入整图'}
      close={() => {
        if (!busy || progress) close()
      }}
    >
      <div className="gv-scroll gv-transfer">
        {fromHistory ? (
          <>
            <p className="gv-muted">
              勾选会话，可分别限制轮次和消息序号。留空表示全部，包含起止两端。
            </p>
            <div className="gv-row">
              <input
                aria-label="筛选会话"
                placeholder="搜索会话标题或 ID"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              <button
                disabled={busy || directory.loading || !selectable.length}
                onClick={() =>
                  updateRanges(
                    selectable.map(
                      (session) => ranges.find((r) => r.session === session) ?? { session },
                    ),
                  )
                }
              >
                全选匹配
              </button>
              <button disabled={busy} onClick={() => updateRanges([])}>
                清空
              </button>
            </div>
            {directory.loading && <small>正在读取会话与子代理目录…</small>}
            {directory.error && <small>{directory.error}</small>}
            <fieldset disabled={busy} className="gv-sessions">
              {visible.map((id) => {
                const range = ranges.find((r) => r.session === id)
                const item = info.get(id)
                return (
                  <div key={id}>
                    <label className="gv-row">
                      <input
                        type="checkbox"
                        disabled={!range && !selectable.includes(id)}
                        checked={!!range}
                        onChange={(e) =>
                          updateRanges(
                            e.target.checked
                              ? [...ranges, { session: id }]
                              : ranges.filter((r) => r !== range),
                          )
                        }
                      />
                      <span title={id}>
                        {item?.active && '当前 · '}
                        {item?.archived && '已归档 · '}
                        {title(id)}
                      </span>
                      <small>
                        {item && (item.unavailable ? '不可读取 · ' : `${item.turns} 轮 · `)}
                        {item?.lastPromptAt
                          ? `${new Date(item.lastPromptAt).toLocaleDateString('zh-CN')} · `
                          : ''}
                        {id.slice(-8)}
                      </small>
                    </label>
                    {range && (
                      <div className="gv-ranges">
                        {(['firstTurn', 'lastTurn', 'first', 'last'] as const).map((key, i) => (
                          <label key={key}>
                            {['起始轮', '结束轮', '起始序号', '结束序号'][i]}
                            <input
                              type="number"
                              min={0}
                              value={range[key] ?? ''}
                              onChange={(e) =>
                                updateRanges(
                                  ranges.map((r) =>
                                    r === range
                                      ? {
                                          ...range,
                                          [key]:
                                            e.target.value === ''
                                              ? undefined
                                              : Number(e.target.value),
                                        }
                                      : r,
                                  ),
                                )
                              }
                            />
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
              {!visible.length && <small>没有匹配的会话</small>}
            </fieldset>
            <label className="gv-row">
              <input
                type="checkbox"
                disabled={busy}
                checked={tools}
                onChange={(e) => {
                  toggle(e.target.checked)
                  read(undefined)
                }}
              />
              包含工具调用名称和结果摘要
            </label>
            {selections && (
              <>
                <details open>
                  <summary>
                    {selections.length} 个会话 ·{' '}
                    {selections.reduce((sum, s) => sum + s.parts.length, 0)} 条消息 ·{' '}
                    {splitHistory(selections).length} 批
                  </summary>
                  <pre>{sourceText(selections)}</pre>
                </details>
                <label>
                  提炼要求
                  <textarea rows={3} value={request} onChange={(e) => ask(e.target.value)} />
                </label>
                <p className="gv-muted">
                  每批会在新的 DSH 会话中生成可编辑草稿。只会发送所选材料和提炼要求。
                </p>
              </>
            )}
            {draftId && <small>独立草稿会话：{draftId}</small>}
            {error && partial.length > 0 && (
              <button
                onClick={() => {
                  setDoc(JSON.stringify({ nodes: partial }, null, 2))
                  fail('')
                  setHistory(false)
                }}
              >
                审核已完成的 {partial.length} 个草稿节点
              </button>
            )}
            {response && (
              <details>
                <summary>查看未解析的模型回复</summary>
                <pre>{response}</pre>
              </details>
            )}
          </>
        ) : (
          <>
            <div className="gv-row">
              <select
                aria-label="导入方式"
                disabled={busy}
                value={mode}
                onChange={(e) => {
                  method(e.target.value as typeof mode)
                  show(undefined)
                }}
              >
                <option value="merge">按 ID 合并</option>
                <option value="replace">替换整图</option>
              </select>
              <label className="gv-row">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={autoLayout}
                  onChange={(e) => {
                    arrange(e.target.checked)
                    show(undefined)
                  }}
                />
                全部重新排列
              </label>
            </div>
            <p className="gv-muted">
              {mode === 'merge'
                ? '保留未列出的节点。相同 ID 会更新，缺少坐标的节点自动排列。'
                : '未列出的节点将被删除。请检查差异，确认后才会替换。'}
            </p>
            <label>
              待导入文档
              <textarea
                className="gv-json"
                rows={10}
                disabled={busy}
                spellCheck={false}
                value={document}
                onChange={(e) => {
                  setDoc(e.target.value)
                  show(undefined)
                }}
              />
            </label>
            {preview && (
              <>
                <b>
                  版本 {preview.rev} · 新增 {preview.added} · 更新 {preview.replaced} · 删除{' '}
                  {preview.removed} · 未变 {preview.skipped}
                </b>
                {preview.issues.map((i, k) => (
                  <p className="gv-error" key={k}>
                    {i.message}
                  </p>
                ))}
                {preview.valid && <pre>{preview.diff.join('\n') || '没有需要写入的变更'}</pre>}
                {!!preview.warnings.length && (
                  <details>
                    <summary>内容提醒 · {preview.warnings.length}</summary>
                    {preview.warnings.map((w, i) => (
                      <p key={i} className="gv-warning">
                        {w.message}
                      </p>
                    ))}
                  </details>
                )}
                {!!preview.textDiff.length && (
                  <details open>
                    <summary>字段变化 · {preview.textDiff.length + preview.omitted}</summary>
                    {preview.textDiff.map((d, i) => (
                      <div key={i}>
                        <small>
                          {d.id} · {d.field} · 第 {d.line} 行{d.truncated ? ' · 节选' : ''}
                        </small>
                        <pre>{`- ${d.before}\n+ ${d.after}`}</pre>
                      </div>
                    ))}
                    {!!preview.omitted && (
                      <small>另有 {preview.omitted} 处变动，建议分批核对。</small>
                    )}
                  </details>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="gv-error">
            {error}
          </p>
        )}
      </div>
      <footer>
        {busy && <small>{progress || '处理中…'}</small>}
        <button onClick={close} disabled={busy && !progress}>
          {progress ? '停止等待' : '取消'}
        </button>
        {fromHistory ? (
          <>
            <button disabled={!ranges.length || busy} onClick={() => void run(material)}>
              预览材料 ({ranges.length})
            </button>
            <button
              className="primary"
              disabled={!selections || busy || !request.trim()}
              onClick={() => void run(extract)}
            >
              独立会话生成草稿
            </button>
          </>
        ) : (
          <>
            <button disabled={busy} onClick={() => void run(check)}>
              校验并预览
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                !preview?.valid ||
                (!preview.diff.length && graph.nodes.length !== 0 && mode !== 'replace')
              }
              onClick={() => void run(apply)}
            >
              确认导入
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}
