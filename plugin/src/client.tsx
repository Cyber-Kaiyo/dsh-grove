import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowUpRight,
  Blocks,
  Camera,
  ChevronRight,
  Download,
  FileText,
  Folder,
  GitBranch,
  GitFork,
  History,
  Link2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { bridge, type Bridge, type Client } from './bridge.ts'
import {
  collect,
  inputs,
  labels,
  newGraph,
  render,
  type Action,
  type Input,
  type Kind,
  type Node,
  type State,
  type Workspace,
} from './graph.ts'
import { exportSkill, importSkill } from './skill.ts'
import { Badge, Canvas } from './canvas.tsx'
import { Editor, Modal, type Draft } from './editor.tsx'
import css from './style.css'

export const inject = ['slots', 'connection', 'sessions', 'uiWorkspace']
export function apply(ctx: Client) {
  const api = bridge(ctx)
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: 'grove', inject: () => ({}) }, () => <Grove api={api} />),
  )
  ctx.slots.inject('conversation.view', () =>
    ctx.slots.register<{ origin: string }>(
      {
        name: 'conversation.view',
        id: 'grove',
        order: 19,
        label: () => '知识树',
        inject: (sessionId: string) => ({ origin: sessionId }),
      },
      ({ origin }) => <Grove key={origin} api={api} origin={origin} />,
    ),
  )
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: 'grove', order: 21, label: () => 'Grove · 知识树' },
      () => <GitFork size={18} />,
    ),
  )
}
function date(ts: number) {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
function download(name: string, content: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
const storageKey = 'grove.workspace'
const blank = (): State => ({ graph: newGraph(), head: '', changes: {}, issues: [] })
function Grove({ api, origin }: { api: Bridge; origin?: string }) {
  const [spaces, setSpaces] = useState<Workspace[]>([]),
    [project, setProject] = useState(''),
    [state, update] = useState<State>(blank)
  const [selected, select] = useState(''),
    [busy, wait] = useState(false),
    [notice, message] = useState(''),
    [draft, edit] = useState<Draft>(),
    [request, ask] = useState(''),
    [panel, show] = useState<'run' | 'delete' | 'export' | 'compare' | 'reuse'>(),
    [recenter, fit] = useState(0)
  const input = useRef<HTMLInputElement>(null),
    graphInput = useRef<HTMLInputElement>(null),
    lock = useRef(false)
  const catalog = useSyncExternalStore(api.subscribe, api.snapshot)
  const active = new Set(
    Object.entries(catalog.byId)
      .filter(([, s]) => s.running)
      .map(([id]) => id),
  )
  const ws = spaces.find((w) => w.id === project),
    { graph, changes } = state,
    n = graph.nodes.find((n) => n.id === selected),
    prior = graph.nodes.find((p) => p.id === n?.previous)
  const skills = graph.nodes.filter((s) => s.kind === 'skill' && s.id !== n?.id)
  const parts = n ? collect(graph, n.id).filter((p) => p.text.trim()) : [],
    prompt = render(parts, request)
  async function guarded(fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    wait(true)
    message('')
    try {
      await fn()
    } catch (e) {
      message(e instanceof Error ? e.message : String(e))
    } finally {
      lock.current = false
      wait(false)
    }
  }
  function choose(id: string) {
    select(id)
    if (project) localStorage.setItem('grove.node.' + project, id)
  }
  function refresh(wanted = project) {
    return guarded(async () => {
      const list = await api.list(),
        w =
          (!wanted && origin ? list.find((s) => s.sessionIds.includes(origin)) : undefined) ??
          list.find((s) => s.id === wanted) ??
          list[0]
      const data = w ? await api.read(w.id) : blank()
      setSpaces(list)
      setProject(w?.id ?? '')
      update(data)
      if (!w) return
      localStorage.setItem(storageKey, w.id)
      const last = localStorage.getItem('grove.node.' + w.id)
      select(
        data.graph.nodes.find((m) => m.runs.some((r) => r.session === origin))?.id ??
          data.graph.nodes.find((m) => m.id === last)?.id ??
          data.graph.nodes.at(-1)?.id ??
          '',
      )
      if (project !== w.id) fit((x) => x + 1)
    })
  }
  useEffect(() => {
    void refresh(origin ? '' : (localStorage.getItem(storageKey) ?? ''))
  }, [])
  useEffect(() => {
    if (!project || draft) return
    const timer = setInterval(() => {
      void api
        .read(project)
        .then((latest) => {
          if (latest.graph.rev !== state.graph.rev) {
            update(latest)
            message('检测到其他窗口修改，已载入最新画布。')
          }
        })
        .catch(() => {})
    }, 5000)
    return () => clearInterval(timer)
  }, [project, state.graph.rev, draft])
  async function change(action: Action) {
    const data = await api.change(project, graph.rev, action)
    update(data)
    if (action.type === 'create' || action.type === 'delete') choose(data.graph.nodes.at(-1)?.id ?? '')
    if (action.type === 'move' && Object.keys(action.positions).length > 1) fit((i) => i + 1)
  }
  const runChange = (action: Action) =>
    guarded(async () => {
      await change(action)
      edit(undefined)
      show(undefined)
    })
  const close = () => {
    if (!busy) {
      edit(undefined)
      show(undefined)
      message('')
    }
  }
  function create(kind: Kind = 'note', parent?: Node, session?: string) {
    edit({
      session,
      input: {
        kind,
        title: '',
        text: '',
        summary: '',
        paths: [],
        parents: parent ? [{ from: parent.id, mode: 'full' }] : [],
      },
    })
  }
  function openEdit(node: Node) {
    const input = inputs(node)
    edit(node.frozen ? { input: { ...input, previous: node.id } } : { node, input })
  }
  function openRun() {
    ask('')
    show('run')
  }
  function launch() {
    return guarded(async () => {
      if (!n) return
      const latest = await api.read(project)
      if (latest.graph.rev !== graph.rev) throw Error('画布已更改，请先刷新再发起会话')
      if (JSON.stringify(latest.changes[n.id]) !== JSON.stringify(changes[n.id])) {
        update(latest)
        throw Error('文件状态已变化，请检查后再发送')
      }
      const bytes = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt)),
      )
      const digest = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      const session = await api.launch(project, prompt)
      try {
        await change({ type: 'run', id: n.id, session, digest })
      } catch (e) {
        show(undefined)
        throw Error(
          `任务已在 DSH 发送，请从侧栏查看。保存关联失败，${e instanceof Error ? e.message : ''}`,
        )
      }
      show(undefined)
      api.open(session)
    })
  }
  const save = (form: Input, recheck: boolean) =>
    runChange(
      draft?.node
        ? { type: 'edit', id: draft.node.id, input: form, recheck }
        : { type: 'create', input: form },
    )
  const exportFile = (all: boolean) =>
    guarded(async () => {
      if (n) {
        download('SKILL.md', exportSkill(graph, n, all))
        close()
      }
    })
  const exportWholeGraph = (format: 'json' | 'markdown') =>
    guarded(async () => {
      const result = await api.exportGraph(project, format)
      download(`grove-graph.${format === 'json' ? 'json' : 'md'}`, result.document)
    })
  const importWholeGraph = (file: File) =>
    guarded(async () => {
      const document = await file.text()
      const check = await api.importGraph(project, graph.rev, document, true)
      if (check.diff?.length) message(`导入预览：${check.diff.join('；')}`)
      const result = await api.importGraph(project, graph.rev, document)
      const data = await api.read(project)
      update(data)
      message(`已导入整图，rev ${result.rev ?? data.graph.rev}`)
    })
  return (
    <div className={origin ? 'gv gv-tab' : 'gv'}>
      <style>{css}</style>
      <header className="gv-top">
        <div className="gv-brand">
          <span>
            <GitFork />
          </span>
          Grove
        </div>
        <div className="gv-project">
          <Folder />
          <select
            aria-label="项目"
            title={ws?.path}
            value={project}
            disabled={busy}
            onChange={(e) => void refresh(e.target.value)}
          >
            {!ws && <option>选择工作区</option>}
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title || s.path}
              </option>
            ))}
          </select>
        </div>
        {state.head && <code title="当前 Git 提交">{state.head}</code>}
        <button title="刷新画布与文件状态" onClick={() => void refresh()} disabled={busy}>
          <RefreshCw className={busy ? 'gv-spin' : ''} />
        </button>
        <div className="gv-spacer" />
        {origin && ws?.sessionIds.includes(origin) && (
          <button
            disabled={busy}
            onClick={() =>
              create(
                'snapshot',
                graph.nodes.find((m) => m.runs.some((r) => r.session === origin)),
                origin,
              )
            }
          >
            <Camera />
            保存当前会话知识
          </button>
        )}
        <input
          type="file"
          hidden
          ref={input}
          accept=".md,text/markdown"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file)
              void guarded(async () => {
                if (file.size > 256 * 1024) throw Error('请导入小于 256 KiB 的 SKILL.md')
                edit({ input: importSkill(await file.text()) })
              })
          }}
        />
        <input
          type="file"
          hidden
          ref={graphInput}
          accept=".json,.md,application/json,text/markdown"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void importWholeGraph(file)
          }}
        />
        <button disabled={!ws || busy} onClick={() => void exportWholeGraph('json')}>
          导出整图
        </button>
        <button disabled={!ws || busy} onClick={() => graphInput.current?.click()}>
          导入整图
        </button>
        <button disabled={!ws || busy} onClick={() => input.current?.click()}>
          <Upload />
          导入 Skill
        </button>
        <button className="primary" disabled={!ws || busy} onClick={() => create()}>
          <Plus />
          新建节点
        </button>
      </header>
      {!ws ? (
        <div className="gv-empty">
          <h2>{busy ? '正在读取工作区…' : '请先在 DSH 添加项目'}</h2>
          <p>添加本地文件夹后，点击上方刷新按钮。</p>
        </div>
      ) : (
        <div className="gv-body">
          {state.issues.length > 0 && (
            <div className="gv-issues" role="alert">
              <b>图数据需要修复</b>
              {state.issues.slice(0, 6).map((issue, index) => (
                <span key={`${issue.code}-${index}`}>{issue.message}</span>
              ))}
              <button onClick={() => void refresh()}>重新读取</button>
            </div>
          )}
          <Canvas
            state={state}
            selected={n}
            active={active}
            recenter={recenter}
            onSelect={choose}
            edit={openEdit}
            move={(positions) => void runChange({ type: 'move', positions })}
            add={() => create()}
            importFile={() => input.current?.click()}
          />
          {n && (
            <aside className="gv-info">
              <div className="gv-between">
                <Badge node={n} />
                <small>
                  v{n.version} · {date(n.created)}
                </small>
              </div>
              <h2>{n.title}</h2>
              {changes[n.id] && <p className="gv-warning">需复核 · {changes[n.id].join('、')}</p>}
              <div className="gv-copy">{n.text || '发送时填写本次要求'}</div>
              <div className="gv-row gv-actions">
                <button onClick={() => openEdit(n)}>
                  <Pencil />
                  {n.frozen ? '另存版本' : '编辑'}
                </button>
                <button title="导出 Skill" onClick={() => show('export')}>
                  <Download />
                  导出
                </button>
                <button title="删除节点" onClick={() => show('delete')}>
                  <Trash2 />
                </button>
              </div>
              {n.kind === 'result' && (
                <button onClick={() => download(`${n.title}.md`, n.text + '\n')}>
                  <Download />
                  下载成果 Markdown
                </button>
              )}
              {prior && (
                <button className="gv-wide" onClick={() => show('compare')}>
                  <History />
                  对比上一版本
                </button>
              )}
              <div className="gv-block">
                <div className="gv-between">
                  <b>
                    <Link2 /> {n.frozen ? '锁定的来源' : '上游引用'}
                  </b>
                  <small>{n.parents.length}</small>
                </div>
                {n.parents.map((e) => {
                  const parent = graph.nodes.find((m) => m.id === e.from)!
                  return (
                    <button className="gv-list" key={e.from} onClick={() => choose(e.from)}>
                      <span>{parent.title}</span>
                      <small>{{ full: '全文', summary: '摘要', off: '暂停' }[e.mode]}</small>
                      <ChevronRight />
                    </button>
                  )
                })}
                {!n.parents.length && <p className="gv-muted">独立节点</p>}
                {n.files.map((f) => (
                  <small className="gv-file" key={f.path}>
                    {f.path} · {f.hash.slice(0, 7)}
                  </small>
                ))}
              </div>
              <div className="gv-block">
                <div className="gv-between">
                  <b>
                    <History />
                    关联会话
                  </b>
                  <small>{n.runs.length}</small>
                </div>
                {n.runs.length === 0 && <p className="gv-muted">从此节点开始对话后，可随时返回。</p>}
                {n.runs.map((r) => (
                  <div className="gv-row gv-session" key={r.session}>
                    <button className="gv-list" title={r.digest} onClick={() => api.open(r.session)}>
                      <span>
                        {active.has(r.session) ? '运行中 · ' : ''}
                        {catalog.byId[r.session]?.displayTitle || date(r.time)}
                      </span>
                      <ArrowUpRight />
                    </button>
                    <button title="从回复保存快照" onClick={() => create('snapshot', n, r.session)}>
                      <Camera />
                    </button>
                  </div>
                ))}
              </div>
              <div className="gv-bottom">
                {skills.length > 0 && (
                  <button onClick={() => show('reuse')}>
                    <Blocks />
                    套用已有 Skill
                  </button>
                )}
                <div className="gv-row">
                  <button onClick={() => create('task', n)}>
                    <GitBranch />
                    新分支
                  </button>
                  <button onClick={() => create('snapshot', n, n.runs[0]?.session)}>
                    <Camera />
                    存快照
                  </button>
                </div>
                <button className="gv-wide primary" onClick={openRun}>
                  <Play />
                  预览并开始对话
                </button>
              </div>
            </aside>
          )}
        </div>
      )}
      {draft && ws && (
        <Editor
          api={api}
          workspace={ws}
          graph={graph}
          draft={draft}
          save={save}
          close={close}
          busy={busy}
          notice={notice}
        />
      )}
      {panel === 'run' && n && (
        <Modal title="新建 DSH 会话" close={close}>
          <div className="gv-scroll">
            <label>
              本次要求
              <textarea
                rows={3}
                data-first
                placeholder="继续提问，或直接发送工作节点的任务"
                value={request}
                onChange={(e) => ask(e.target.value)}
              />
            </label>
            {changes[n.id] && (
              <p className="gv-warning">
                以下文件已变化，确认当前知识仍适用再发送。{changes[n.id].join('、')}
              </p>
            )}
            {new Set(parts.map((p) => p.id)).size < parts.length && (
              <p className="gv-warning">不同来源包含同一节点的多个版本，请核对是否有冲突。</p>
            )}
            <div className="gv-between">
              <b>
                <FileText />
                发送内容
              </b>
              <small>
                {parts.length} 个片段 · {prompt.length.toLocaleString()} 字符
              </small>
            </div>
            <pre>{prompt}</pre>
          </div>
          <footer>
            <button onClick={close}>取消</button>
            <button
              className="primary"
              disabled={busy || (!request.trim() && !n.text.trim())}
              onClick={() => void launch()}
            >
              <Send />
              发送并打开
            </button>
          </footer>
          {notice && (
            <div className="gv-error" role="alert">
              {notice}
            </div>
          )}
        </Modal>
      )}
      {panel === 'reuse' && n && (
        <Modal title="套用已有 Skill" close={close}>
          <div className="gv-scroll">
            <p className="gv-muted">
              将「{n.title}」和选中的 Skill 一起传给新分支。可以继续添加其他来源。
            </p>
            {skills.map((s) => (
              <button
                key={s.id}
                className="gv-choose"
                onClick={() => {
                  show(undefined)
                  edit({
                    input: {
                      kind: 'task',
                      title: `${n.title} · ${s.title}`.slice(0, 100),
                      text: `依据「${s.title}」的要求，处理本次提供的上下文。`,
                      summary: '',
                      paths: [],
                      parents: [
                        { from: n.id, mode: 'full' },
                        { from: s.id, mode: 'full' },
                      ],
                    },
                  })
                }}
              >
                <Blocks />
                <span>
                  <b>{s.title}</b>
                  <small>{s.summary || s.text.slice(0, 100)}</small>
                </span>
                <ChevronRight />
              </button>
            ))}
          </div>
          {notice && (
            <div className="gv-error" role="alert">
              {notice}
            </div>
          )}
        </Modal>
      )}
      {panel === 'delete' && n && (
        <Modal title="删除节点" close={close}>
          <div className="gv-scroll">
            将永久移除「{n.title}」及其在画布中的会话关联。原始 DSH 会话仍可从侧栏访问。
          </div>
          <footer>
            <button onClick={close}>取消</button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => void runChange({ type: 'delete', id: n.id })}
            >
              确认删除
            </button>
          </footer>
          {notice && (
            <div className="gv-error" role="alert">
              {notice}
            </div>
          )}
        </Modal>
      )}
      {panel === 'export' && n && (
        <Modal title="导出 SKILL.md" close={close}>
          <div className="gv-scroll">
            可只导出「{n.title}」，也可以将当前继承的内容一起写入文件。跟踪文件、脚本与对话记录不随
            Markdown 导出。
          </div>
          <footer>
            <button onClick={() => void exportFile(false)}>仅此节点</button>
            <button className="primary" onClick={() => void exportFile(true)}>
              包含上游
            </button>
          </footer>
          {notice && (
            <div className="gv-error" role="alert">
              {notice}
            </div>
          )}
        </Modal>
      )}
      {panel === 'compare' && prior && n && (
        <Modal title="快照版本对照" close={close}>
          <div className="gv-scroll">
            {[prior, n].map((v) => (
              <details open key={v.id}>
                <summary>
                  {v.title} · v{v.version} · {date(v.created)}
                </summary>
                <pre>{render(collect(graph, v.id))}</pre>
              </details>
            ))}
          </div>
          {notice && (
            <div className="gv-error" role="alert">
              {notice}
            </div>
          )}
        </Modal>
      )}
      {notice && !panel && !draft && (
        <div className="gv-notice" role="alert">
          {notice}
          <button onClick={() => message('')}>
            <X />
          </button>
        </div>
      )}
    </div>
  )
}
