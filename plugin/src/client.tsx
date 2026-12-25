import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowUpRight,
  Blocks,
  Camera,
  ChevronRight,
  Download,
  Folder,
  GitBranch,
  GitFork,
  History,
  Link2,
  MessageSquarePlus,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { bridge, knowledgePrompt, type Bridge, type Client } from './bridge.ts'
import { Inspector } from './inspector.tsx'
import {
  collect,
  displayName,
  descendants,
  inputs,
  knowledge,
  labels,
  newGraph,
  render,
  type Action,
  type Input,
  type Kind,
  type Node,
  type Point,
  type State,
  type Workspace,
} from './graph.ts'
import { exportSkill, importSkill } from './skill.ts'
import { Badge, Canvas } from './canvas.tsx'
import { Editor, Modal, type Draft } from './editor.tsx'
import { Transfer } from './transfer.tsx'
import { Management, visibleGraph, emptyFilters } from './management.tsx'
import type { Suggestion } from './metadata.ts'
import { estimateTokens } from './review.ts'
import css from './style.css'

export const inject = ['slots', 'connection', 'sessions', 'uiWorkspace']
export function apply(ctx: Client) {
  const api = bridge(ctx)
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: 'grove', inject: () => ({}) }, () => (
      <Grove api={api} />
    )),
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
    [panel, show] = useState<
      | 'export'
      | 'compare'
      | 'reuse'
      | 'repair'
      | 'history'
      | 'transfer'
      | 'download'
      | 'remove'
      | 'migrate'
    >(),
    [recenter, fit] = useState(0)
  const [incoming, setIncoming] = useState<string>(),
    [external, alertRev] = useState<number>(),
    [editKey, bump] = useState(0)
  const [filters, filter] = useState(emptyFilters),
    [marked, mark] = useState<string[]>([]),
    [folded, fold] = useState<string[]>([]),
    [cascade, setCascade] = useState(false),
    [restore, setRestore] = useState<number>()
  const [manage, setManage] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('grove.collapsed') === '1')
  function toggleInspector() {
    setCollapsed(!collapsed)
    localStorage.setItem('grove.collapsed', collapsed ? '0' : '1')
  }
  const [budget, setBudget] = useState(() => Number(localStorage.getItem('grove.budget')) || 32768)
  const [suggestions, propose] = useState<Suggestion[]>([])
  const [accepted, accept] = useState<string[]>([])
  const input = useRef<HTMLInputElement>(null),
    graphInput = useRef<HTMLInputElement>(null),
    moves = useRef<Record<string, Point> | null>(null),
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
  const visible = visibleGraph(graph, filters, folded)
  const deleting = cascade ? descendants(graph, marked) : new Set(marked)
  function resetView() {
    mark([])
    fold([])
    filter(emptyFilters())
    fit((i) => i + 1)
  }
  function chooseMultiple(id: string) {
    mark((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))
    setManage(true)
  }
  function toggleTree(id: string) {
    fold((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))
  }
  const skills = graph.nodes.filter((s) => s.kind === 'skill' && s.id !== n?.id)
  const { tokens, versions } = useMemo(() => {
    if (!n) return { tokens: 0, versions: false }
    const context = knowledge(graph, n.id)
    return { tokens: estimateTokens(context.text), versions: context.versions }
  }, [graph, n])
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
      alertRev(undefined)
      resetView()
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
    if (!project) return
    let dead = false,
      checking = false
    async function check() {
      if (checking || lock.current || document.hidden) return
      checking = true
      try {
        const { rev } = await api.revision(project)
        if (!dead && !lock.current) alertRev(rev !== graph.rev ? rev : undefined)
      } catch {
      } finally {
        checking = false
      }
    }
    const timer = setInterval(check, 8000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      dead = true
      clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [project, graph.rev])
  function resolveDraft(form: Input, copy: boolean) {
    void guarded(async () => {
      const latest = await api.read(project),
        id = draft?.node?.id
      const current = latest.graph.nodes.find((n) => n.id === id)
      const keep = form.parents.filter((e) => latest.graph.nodes.some((n) => n.id === e.from))
      const clone = copy || (!!id && !current)
      const next = {
        ...form,
        parents: keep,
        title: clone ? `${form.title} · 副本`.slice(0, 100) : form.title,
      }
      if (!latest.graph.nodes.some((n) => n.id === next.previous)) delete next.previous
      update(latest)
      alertRev(undefined)
      edit({ input: next, node: clone ? undefined : current })
      bump((i) => i + 1)
      message(
        (clone ? '已保留草稿为新节点，确认后另存。' : '已载入最新画布，保存前请比对当前正文。') +
          (keep.length < form.parents.length ? ' 已移除失效引用。' : ''),
      )
    })
  }
  async function change(action: Action) {
    const data = await api.change(project, graph.rev, action)
    update(data)
    alertRev(undefined)
    if (['remove', 'batch', 'undo', 'repair'].includes(action.type)) {
      resetView()
      if (!data.graph.nodes.some((v) => v.id === selected))
        choose(data.graph.nodes.at(-1)?.id ?? '')
    }
    if (action.type === 'create' || action.type === 'delete')
      choose(data.graph.nodes.at(-1)?.id ?? '')
  }
  function move(positions: Record<string, Point>, arrange = false) {
    if (lock.current && !moves.current) return
    const saving = moves.current !== null
    moves.current = { ...moves.current, ...positions }
    update((s) => ({
      ...s,
      graph: {
        ...s.graph,
        nodes: s.graph.nodes.map((v) => (positions[v.id] ? { ...v, ...positions[v.id] } : v)),
      },
    }))
    if (arrange) fit((i) => i + 1)
    if (saving) return
    // Coalesce drops during an RPC. Only publish an acknowledgement after the queue drains.
    void guarded(async () => {
      let saved = state
      try {
        while (moves.current && Object.keys(moves.current).length) {
          const batch = moves.current
          moves.current = {}
          saved = await api.change(project, saved.graph.rev, { type: 'move', positions: batch })
          alertRev(undefined)
        }
      } finally {
        moves.current = null
        update(saved)
      }
    })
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
  function startChat(target: Node) {
    if (lock.current) return
    choose(target.id)
    void guarded(async () => {
      const text = knowledgePrompt(target)
      const latest = await api.read(project)
      if (latest.graph.rev !== graph.rev) throw Error('画布已更改，请先刷新再发起会话')
      if (JSON.stringify(latest.changes[target.id]) !== JSON.stringify(changes[target.id])) {
        update(latest)
        throw Error('文件状态已变化，请检查后再发送')
      }
      const bytes = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
      )
      const digest = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      const session = await api.launch(project, text)
      try {
        await change({ type: 'run', id: target.id, session, digest })
      } catch (e) {
        api.open(session)
        throw Error(
          `任务已在 DSH 发送，请从侧栏查看。保存关联失败，${e instanceof Error ? e.message : ''}`,
        )
      }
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
      show(undefined)
    })
  function transfer(text?: string) {
    setIncoming(text)
    show('transfer')
  }
  function previewMetadata() {
    void guarded(async () => {
      const result = await api.migrate(project, graph.rev, marked.length ? marked : undefined)
      if (!result.suggestions.length) return message('所选范围已有分组和标签，无需补全。')
      propose(result.suggestions)
      accept(result.suggestions.map((s) => s.id))
      show('migrate')
    })
  }
  function applyMetadata() {
    void guarded(async () => {
      const result = await api.migrate(project, graph.rev, accepted, false)
      update(await api.read(project))
      alertRev(undefined)
      resetView()
      show(undefined)
      message(`已补全 ${result.suggestions.length} 个节点 · 备份 #${result.backup}`)
    })
  }
  const importWholeGraph = (file: File) =>
    guarded(async () => {
      if (file.size > 60 * 1024 * 1024) throw Error('文件过大，请使用 CLI')
      transfer(await file.text())
    })
  function oldData(id?: number) {
    void guarded(async () => {
      const data = await api.original(project, id)
      download(`grove-${id ?? 'raw'}.json`, data.document)
    })
  }
  const problems = [...state.issues, ...(state.limits ?? [])]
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
        <button
          disabled={!ws || busy}
          className={manage ? 'gv-on' : ''}
          onClick={() => setManage(!manage)}
        >
          管理{marked.length ? ` · ${marked.length}` : ''}
        </button>
        <button
          disabled={!ws || busy}
          onClick={() => {
            setRestore(undefined)
            show('history')
          }}
        >
          历史与撤销
        </button>
        <button disabled={!ws || busy} onClick={() => transfer()}>
          批量提炼
        </button>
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
        <button disabled={!ws || busy} onClick={() => show('download')}>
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
      {ws && external !== undefined && (
        <div className="gv-status" role="status">
          其他窗口已写入版本 {external}，当前是 {graph.rev}。
          <button disabled={busy || !!draft} onClick={() => void refresh()}>
            载入最新
          </button>
        </div>
      )}
      {ws && !!problems.length && (
        <div className="gv-status">
          <span>
            {problems[0].message} · 共 {problems.length} 项
          </span>
          <button onClick={() => show('repair')}>查看与修复</button>
        </div>
      )}
      {ws && manage && (
        <Management
          graph={graph}
          visible={visible}
          filters={filters}
          filter={filter}
          marked={marked}
          mark={mark}
          reset={resetView}
          busy={busy}
          runAction={runChange}
          migrate={previewMetadata}
          remove={() => {
            setCascade(false)
            show('remove')
          }}
        />
      )}
      {!ws ? (
        <div className="gv-empty">
          <h2>{busy ? '正在读取工作区…' : '请先在 DSH 添加项目'}</h2>
          <p>添加本地文件夹后，点击上方刷新按钮。</p>
        </div>
      ) : (
        <div className="gv-body">
          <Canvas
            key={project}
            state={state}
            visible={visible}
            marked={marked}
            mark={mark}
            toggle={chooseMultiple}
            folded={folded}
            reset={resetView}
            selected={n}
            active={active}
            recenter={recenter}
            onSelect={choose}
            edit={openEdit}
            move={move}
            chat={startChat}
            busy={busy}
            locked={busy && !moves.current}
            add={() => create()}
            importFile={() => input.current?.click()}
          />
          {n && collapsed && (
            <button
              className="gv-reopen"
              title="展开详情栏"
              aria-label="展开详情栏"
              onClick={toggleInspector}
            >
              <PanelRightOpen />
            </button>
          )}
          {n && !collapsed && (
            <Inspector collapse={toggleInspector}>
              <div className="gv-between">
                <Badge node={n} />
                <small>
                  v{n.version} · {date(n.created)}
                </small>
              </div>
              <h2>{displayName(graph, n)}</h2>
              <small className="gv-id" title={n.id}>
                ID · {n.id}
              </small>
              {n.group || n.tags?.length ? (
                <div className="gv-chips">
                  {n.group && <b>{n.group}</b>}
                  {n.tags?.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              ) : null}
              <div className="gv-row">
                <button onClick={() => chooseMultiple(n.id)}>
                  {marked.includes(n.id) ? '取消选择' : '加入多选'}
                </button>
                {graph.nodes.some((m) => m.parents.some((p) => p.from === n.id)) && (
                  <button onClick={() => toggleTree(n.id)}>
                    {folded.includes(n.id) ? '展开子树' : '折叠子树'}
                  </button>
                )}
              </div>
              {!!n.sources?.length && (
                <details>
                  <summary>来源 · {n.sources.length}</summary>
                  {n.sources.map((source, i) => (
                    <div className="gv-source" key={i}>
                      <button
                        className="gv-list"
                        disabled={!ws.sessionIds.includes(source.session)}
                        title={source.session}
                        onClick={() => api.open(source.session)}
                      >
                        <span>
                          {source.title ||
                            catalog.byId[source.session]?.displayTitle ||
                            source.session}
                        </span>
                        <ArrowUpRight />
                      </button>
                      <small>
                        {source.firstTurn ? `轮 ${source.firstTurn}–${source.lastTurn} · ` : ''}序号{' '}
                        {source.first}–{source.last}
                      </small>
                    </div>
                  ))}
                </details>
              )}
              {changes[n.id] && <p className="gv-warning">需复核 · {changes[n.id].join('、')}</p>}
              {n.description && (
                <details>
                  <summary>详细描述</summary>
                  <div className="gv-copy">{n.description}</div>
                </details>
              )}
              <div className="gv-copy">{n.text || '待开始'}</div>
              <div className="gv-row gv-budget">
                <span title="按正文和继承内容粗估，不含系统消息和工具开销">
                  约 {tokens.toLocaleString()} tokens
                </span>
                <label className="gv-row">
                  预算
                  <select
                    value={budget}
                    onChange={(e) => {
                      setBudget(Number(e.target.value))
                      localStorage.setItem('grove.budget', e.target.value)
                    }}
                  >
                    {[2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144].map((size) => (
                      <option key={size} value={size}>
                        {size / 1024}K
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {tokens > budget && (
                <p className="gv-warning">预计超出预算。可改用摘要、暂停引用或拆分长节点。</p>
              )}
              {versions && (
                <p className="gv-warning">上下文包含同一节点的多个版本，请核对是否冲突。</p>
              )}
              <div className="gv-row gv-actions">
                <button onClick={() => openEdit(n)}>
                  <Pencil />
                  {n.frozen ? '另存版本' : '编辑'}
                </button>
                <button title="导出 Skill" onClick={() => show('export')}>
                  <Download />
                  导出
                </button>
                <button
                  title="删除节点"
                  onClick={() => {
                    mark([n.id])
                    setCascade(false)
                    show('remove')
                  }}
                >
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
                      <span>{displayName(graph, parent)}</span>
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
                {n.runs.length === 0 && (
                  <p className="gv-muted">从此节点开始对话后，可随时返回。</p>
                )}
                {n.runs.map((r) => (
                  <div className="gv-row gv-session" key={r.session}>
                    <button
                      className="gv-list"
                      title={r.digest}
                      disabled={!ws.sessionIds.includes(r.session)}
                      onClick={() => api.open(r.session)}
                    >
                      <span>
                        {active.has(r.session) ? '运行中 · ' : ''}
                        {catalog.byId[r.session]?.displayTitle || date(r.time)}
                      </span>
                      <ArrowUpRight />
                    </button>
                    <button
                      title="从回复保存快照"
                      disabled={!ws.sessionIds.includes(r.session)}
                      onClick={() => create('snapshot', n, r.session)}
                    >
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
                <button className="gv-wide primary" disabled={busy} onClick={() => startChat(n)}>
                  <MessageSquarePlus />
                  开启对话
                </button>
              </div>
            </Inspector>
          )}
        </div>
      )}
      {draft && ws && (
        <Editor
          key={editKey}
          external={external !== undefined}
          resolveDraft={resolveDraft}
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
                  <b>{displayName(graph, s)}</b>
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
      {panel === 'transfer' && ws && (
        <Transfer
          api={api}
          graph={graph}
          ws={ws}
          origin={origin && ws.sessionIds.includes(origin) ? origin : undefined}
          initial={incoming}
          close={close}
          done={async (result) => {
            const data = await api.read(project)
            update(data)
            alertRev(undefined)
            show(undefined)
            resetView()
            choose(data.graph.nodes.at(-1)?.id ?? '')
            message(
              `版本 ${result.rev} · 新增 ${result.added} · 更新 ${result.replaced} · 删除 ${result.removed} · 未变 ${result.skipped}${result.backup ? ' · 备份 #' + result.backup : ''}`,
            )
          }}
        />
      )}
      {panel === 'download' && (
        <Modal title="导出整图" close={close}>
          <div className="gv-scroll">
            {graph.nodes.length} 个节点 · 版本 {graph.rev}。Markdown 包含可阅读的树和可重新导入的
            JSON。会话仅保存来源与关联 ID。
          </div>
          <footer>
            <button onClick={() => oldData()}>原始数据</button>
            <button onClick={() => void exportWholeGraph('markdown')}>Markdown</button>
            <button className="primary" onClick={() => void exportWholeGraph('json')}>
              JSON
            </button>
          </footer>
          {notice && <p className="gv-error">{notice}</p>}
        </Modal>
      )}
      {panel === 'migrate' && (
        <Modal title="预览分组和标签" close={close}>
          <div className="gv-scroll">
            <p>
              根据第一条上游分支、标题和摘要生成建议。只补空字段，确认前可取消勾选。写入后可从历史撤销。
            </p>
            <div className="gv-row">
              <button onClick={() => accept(suggestions.map((s) => s.id))}>全选</button>
              <button onClick={() => accept([])}>清空</button>
              <small>
                已选 {accepted.length} / {suggestions.length} · 版本 {graph.rev}
              </small>
            </div>
            {suggestions.map((s) => {
              const node = graph.nodes.find((n) => n.id === s.id)!
              return (
                <label key={s.id} className="gv-row gv-suggestion">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={accepted.includes(s.id)}
                    onChange={(e) =>
                      accept(
                        e.target.checked
                          ? [...accepted, s.id]
                          : accepted.filter((id) => id !== s.id),
                      )
                    }
                  />
                  <span>
                    <strong>{displayName(graph, node)}</strong>
                    <small>
                      {[s.group && `分组：${s.group}`, s.tags && `标签：${s.tags.join('、')}`]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </span>
                </label>
              )
            })}
          </div>
          <footer>
            <button disabled={busy} onClick={close}>
              取消
            </button>
            <button
              className="primary"
              disabled={busy || !accepted.length || external !== undefined}
              onClick={applyMetadata}
            >
              确认补全
            </button>
          </footer>
          {external !== undefined && (
            <p className="gv-error">画布已更新，请关闭后载入最新版本再预览。</p>
          )}
          {notice && (
            <p className="gv-error" role="alert">
              {notice}
            </p>
          )}
        </Modal>
      )}
      {panel === 'remove' && (
        <Modal title="批量删除" close={close}>
          <div className="gv-scroll">
            <label className="gv-row">
              <input
                type="checkbox"
                checked={cascade}
                onChange={(e) => setCascade(e.target.checked)}
              />
              级联删除下游及关联的新版本（包括共享节点）
            </label>
            <p>将删除以下 {deleting.size} 个节点，保留 DSH 会话。可从历史撤销。</p>
            {graph.nodes
              .filter((v) => deleting.has(v.id))
              .map((v) => (
                <div key={v.id}>
                  {displayName(graph, v)} {marked.includes(v.id) ? '' : ' · 下游'}
                </div>
              ))}
          </div>
          <footer>
            <button onClick={close}>取消</button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => void runChange({ type: 'remove', ids: marked, cascade })}
            >
              确认删除
            </button>
          </footer>
          {notice && <p className="gv-error">{notice}</p>}
        </Modal>
      )}
      {panel === 'repair' && (
        <Modal title="检查与修复" close={close}>
          <div className="gv-scroll">
            <p>
              当前预览保留了 {graph.nodes.length}{' '}
              个有效节点。确认修复会保存这份预览，并备份原始数据。超限画布请逐步删除或缩短正文。
            </p>
            {problems.map((i, k) => (
              <p key={k}>{i.message}</p>
            ))}
          </div>
          <footer>
            <button onClick={() => oldData()}>下载原文</button>
            <button
              disabled={busy || !state.issues.length}
              className="primary"
              onClick={() => void runChange({ type: 'repair' })}
            >
              确认修复
            </button>
          </footer>
          {notice && <p className="gv-error">{notice}</p>}
        </Modal>
      )}
      {panel === 'history' && (
        <Modal title="历史与撤销" close={close}>
          <div className="gv-scroll">
            <p>保留最近 30 次写入之前的图。恢复操作会先备份当前图，并生成新版本。</p>
            {!state.history?.length && <small>还没有写入记录</small>}
            {state.history?.map((item, i) => (
              <div key={item.id} className="gv-row gv-record">
                <label className="gv-row">
                  <input
                    type="radio"
                    name="backup"
                    checked={restore === item.id}
                    onChange={() => setRestore(item.id)}
                  />
                  {i === 0 ? '撤销上次操作 · ' : ''}v{item.rev} · {date(item.time)} ·{' '}
                  {(
                    {
                      create: '新建',
                      edit: '编辑',
                      remove: '删除',
                      delete: '删除',
                      batch: '批量修改',
                      migrate: '补全分组和标签',
                      move: '布局',
                      repair: '修复',
                      undo: '恢复',
                      import: '导入',
                      patch: '局部修改',
                      run: '关联会话',
                    } as Record<string, string>
                  )[item.action] ?? item.action}
                </label>
                <button onClick={() => oldData(item.id)}>下载</button>
              </div>
            ))}
          </div>
          <footer>
            <button onClick={close}>取消</button>
            <button
              className="primary"
              disabled={busy || restore === undefined}
              onClick={() => void runChange({ type: 'undo', backup: restore! })}
            >
              恢复所选版本
            </button>
          </footer>
          {notice && <p className="gv-error">{notice}</p>}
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
