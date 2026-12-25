import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { Store, inspectGraph } from '../src/store.ts'
import { collect, layout, type Graph } from '../src/graph.ts'
import { importGraph, exportGraph, validateSerialized } from '../src/codec.ts'
import { conversationParts, selectParts, visibleReplies, type EventRow } from '../src/sessions.ts'
import { draftNodes, sourceText, splitHistory } from '../src/drafts.ts'
import { makeTool, handle, type Host } from '../src/index.ts'
const ws = { id: 'example', path: '/tmp/p', sessionIds: ['a', 'b'], title: 'Demo' }
const doc = (nodes: unknown[]) => JSON.stringify({ nodes })
const row = (id: string, parents: string[] = []) => ({ id, title: '重复标题', text: id, parents })
const batch = doc(
  Array.from({ length: 28 }, (_, i) =>
    row(`item-${i}`, i ? [`item-${Math.floor((i - 1) / 2)}`] : []),
  ),
)
function setup(t: { after: (fn: () => void) => void }) {
  const folder = mkdtempSync(join(tmpdir(), 'grove-batch-')),
    path = join(folder, 'graph.sqlite'),
    store = new Store(path)
  t.after(() => {
    store.close()
    rmSync(folder, { recursive: true, force: true })
  })
  return { store, path, folder }
}
test('28 nodes: reusable IDs, layout, no-op imports, freeze, fenced Markdown and compare-and-swap', async (t) => {
  const { store } = setup(t)
  const check = store.import(ws, batch, { dryRun: true, autoLayout: true })
  assert.equal(check.added, 28)
  assert.equal(store.revision(ws), 0)
  assert.equal(store.history(ws).length, 0)
  const result = store.import(ws, batch, { rev: 0, autoLayout: true })
  assert.equal(result.rev, 1)
  assert.ok(result.backup)
  const graph = store.read(ws)
  assert.equal(new Set(graph.nodes.map((n) => [n.x, n.y].join())).size, 28)
  const same = store.import(ws, batch, { rev: 1 })
  assert.equal(same.written, false)
  assert.equal(same.skipped, 28)
  const text = '代码\n```json\n{"key":42}\n```\n\n内容'
  const extra = doc([
    { title: 'derived', text, parents: ['item-0'] },
    { id: 'snap', kind: 'snapshot', title: 'snapshot', text: 'sealed', parents: ['item-1'] },
  ])
  const preview = store.import(ws, extra, { dryRun: true })
  const written = store.import(ws, extra, { rev: preview.rev })
  assert.deepEqual(written.ids, preview.ids)
  assert.equal(store.import(ws, extra, { rev: 2 }).written, false)
  assert.ok(collect(store.read(ws), 'snap').some((p) => p.id === 'item-0'))
  const imported = importGraph(store.export(ws, 'markdown').document)
  assert.ok(imported.valid)
  assert.equal(imported.graph.nodes.at(-2)?.text, text)
  assert.throws(() => store.import(ws, batch, { rev: 1 }), /其他窗口/)
  assert.equal(store.import(ws, doc([{ id: 'snap', text: 'changed' }]), { rev: 2 }).valid, false)
  assert.equal(store.revision(ws), 2)
})
test('reject duplicate IDs, malformed frozen parts, dangling and cyclic edges, missing summaries and >500 merged nodes atomically', (t) => {
  const { store } = setup(t)
  store.import(ws, batch, { rev: 0 })
  const raw = store.original(ws)
  for (const bad of [
    doc([row('a'), row('a')]),
    doc([{ ...row('a'), kind: 'snapshot', frozen: [null] }]),
    doc([row('a', ['b'])]),
    doc([row('a', ['b']), row('b', ['a'])]),
    doc([{ ...row('a'), parents: [{ from: 'item-0', mode: 'summary' }] }]),
    doc(Array.from({ length: 473 }, (_, i) => row(`${i}`))),
    doc([{ ...row('x'), files: [{ path: '../secret', hash: 'abc' }] }]),
    'bad',
  ]) {
    assert.equal(store.import(ws, bad, { rev: 1 }).valid, false)
    assert.equal(store.original(ws), raw)
    assert.equal(store.history(ws).length, 1)
  }
})
test('repair isolates only broken edges; row revision wins and raw before-image survives corrupted JSON', async (t) => {
  const { store } = setup(t)
  const graph = importGraph(doc([row('a'), row('b', ['a']), row('c', ['b']), row('d')])).graph
  graph.nodes[0].parents = [{ from: 'b', mode: 'full' }]
  graph.nodes[3].parents = [{ from: 'missing', mode: 'full' }]
  const raw = JSON.stringify(graph)
  store.db.prepare('INSERT INTO grove_v1 VALUES(?,?,?)').run(ws.path, 7, raw)
  const state = await store.state(ws)
  assert.equal(state.graph.rev, 7)
  assert.equal(state.graph.nodes[2].parents[0].from, 'b')
  assert.doesNotThrow(() => layout(state.graph))
  assert.ok(state.issues.length >= 3)
  await assert.rejects(store.change(ws, 7, { type: 'delete', id: 'd' }), /只读/)
  await store.change(ws, 7, { type: 'repair' })
  assert.equal(store.original(ws, store.history(ws)[0].id), raw)
  assert.equal(store.revision(ws), 8)
  store.db.prepare('UPDATE grove_v1 SET data=? WHERE project=?').run('{broken', ws.path)
  assert.equal((await store.state(ws)).issues[0].code, 'invalid_json')
  assert.equal(store.import(ws, batch, { rev: 8 }).valid, false)
  const recovery = store.import(ws, batch, { rev: 8, mode: 'replace' })
  assert.equal(recovery.rev, 9)
  assert.equal(store.original(ws, recovery.backup), '{broken')
})
test('multiple edits can reduce oversized rows before they cross the limit; no growth is permitted', async (t) => {
  const { store } = setup(t)
  const graph = importGraph(doc([row('a'), row('b'), row('c')])).graph
  for (const n of graph.nodes) n.text = 'a'.repeat(9 * 1024 * 1024)
  store.db.prepare('INSERT INTO grove_v1 VALUES(?,?,?)').run(ws.path, 0, JSON.stringify(graph))
  await assert.rejects(
    store.change(ws, 0, { type: 'move', positions: { a: { x: 9999, y: 9999 } } }),
    /16 MiB/,
  )
  await store.change(ws, 0, { type: 'delete', id: 'a' })
  assert.ok(store.original(ws).length > 16 * 1024 * 1024)
  await store.change(ws, 1, { type: 'delete', id: 'b' })
  assert.equal(store.read(ws).nodes.length, 1)
})
test('multi-select, cascade across shared children, undo and backup boundaries', async (t) => {
  const { store } = setup(t)
  store.import(ws, doc([row('a'), row('b'), row('shared', ['a', 'b']), row('leaf', ['shared'])]), {
    rev: 0,
  })
  await store.change(ws, 1, { type: 'batch', ids: ['a', 'b'], group: '协议', tags: ['stream'] })
  await assert.rejects(store.change(ws, 2, { type: 'remove', ids: ['a'], cascade: false }), /引用/)
  const original = store.read(ws)
  await store.change(ws, 2, { type: 'remove', ids: ['a'], cascade: true })
  assert.deepEqual(
    store.read(ws).nodes.map((n) => n.id),
    ['b'],
  )
  const backup = store.history(ws)[0].id
  assert.throws(() => store.original({ ...ws, path: '/elsewhere' }, backup))
  await store.change(ws, 3, { type: 'undo', backup })
  assert.deepEqual(store.read(ws), { ...original, rev: 4 })
})
test('CLI uses WAL state and the same validation/diff; dry-run does not initialize an absent database', (t) => {
  const { store, path, folder } = setup(t)
  const f = join(folder, 'input.json')
  writeFileSync(f, batch)
  function cli(args: string[], db = path) {
    const r = spawnSync(
      process.execPath,
      ['dist/grove.mjs', ...args, '--project', ws.path, '--db', db],
      { encoding: 'utf8' },
    )
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const absent = join(folder, 'new.sqlite')
  cli(['import', '--input', f, '--dry-run'], absent)
  assert.ok(!existsSync(absent))
  store.import(ws, doc([row('keep')]), { rev: 0 })
  const dry = JSON.parse(cli(['import', '--input', f, '--dry-run']))
  assert.equal(dry.added, 28)
  assert.equal(store.revision(ws), 1)
  const result = JSON.parse(cli(['import', '--input', f, '--rev', '1']))
  assert.deepEqual(result.diff, dry.diff)
  assert.equal(JSON.parse(store.original(ws, result.backup)).nodes[0].id, 'keep')
  assert.equal(importGraph(cli(['export', '--format', 'markdown'])).graph.nodes.length, 29)
  const suggestions = JSON.parse(cli(['migrate', '--dry-run']))
  assert.equal(suggestions.suggestions.length, 29)
  const migrated = JSON.parse(cli(['migrate', '--rev', String(suggestions.rev)]))
  const backup = String(migrated.backup)
  assert.equal(JSON.parse(cli(['restore', '--backup', backup, '--dry-run'])).replaced, 29)
  assert.equal(store.revision(ws), migrated.rev)
  cli(['restore', '--backup', backup, '--rev', String(migrated.rev)])
  assert.equal(store.read(ws).nodes[0].group, undefined)
})
test('36 turns with sparse replies: ranges, summaries, chunking and draft lineage preserve user messages only where selected', () => {
  const events: EventRow[] = []
  for (let i = 1; i <= 36; i++) {
    events.push(
      { seq: i * 10, type: 'turn/start', data: { turn: i } },
      {
        seq: i * 10 + 1,
        type: 'user/message',
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: `question_${i}` }] },
      },
    )
    if (i % 3 === 0)
      events.push({
        seq: i * 10 + 2,
        type: 'assistant/message',
        data: {
          message: {
            content: [
              { type: 'reasoning', text: 'hidden' },
              { type: 'text', text: `answer_${i}` },
            ],
          },
        },
      })
    events.push({
      seq: i * 10 + 3,
      type: 'tool/result',
      data: { message: { content: [{ type: 'text', text: 'x'.repeat(600) }] } },
    })
  }
  const input = selectParts(events, {
    session: 'a',
    firstTurn: 3,
    lastTurn: 17,
    first: 31,
    last: 173,
  })
  assert.equal(input.parts.filter((p) => p.role === 'user').length, 15)
  assert.ok(input.parts.every((p) => p.text.length < 310))
  assert.doesNotMatch(JSON.stringify(input), /hidden/)
  assert.equal(visibleReplies([...events, ...events]).length, 24)
  const chunks = splitHistory([input], 1200)
  assert.ok(chunks.length > 1)
  assert.equal(chunks.flat(1).flatMap((s) => s.parts).length, input.parts.length)
  const nodes = draftNodes(
    doc([
      { ...row('a'), refs: [1] },
      { ...row('b', ['a']), refs: [1] },
    ]),
    [input],
    'new-draft',
    'prefix',
    'demo',
  )
  assert.equal(nodes[1].parents[0], nodes[0].id)
  assert.equal(nodes[1].sources[0].firstTurn, 3)
  assert.equal(nodes[1].sources[0].draft, 'new-draft')
})
test('DSH tool awaits read, validates before commit, and closes a history reader on error', async (t) => {
  const { store } = setup(t)
  let closed = false
  const host = {
    workspaceRegistry: { list: () => [ws] },
    sessions: { get: () => undefined },
    sessionPersistence: {
      open: async () => ({
        read: async () => {
          throw Error('reader failed')
        },
        close: async () => {
          closed = true
        },
      }),
    },
  } as unknown as Host
  const tool = makeTool(host, store)
  const run = async (args: object) =>
    JSON.parse(
      String(
        await tool.execute(args, {
          agent: { session: { header: { cwd: ws.path } } },
          signal: new AbortController().signal,
        } as never),
      ),
    )
  const preview = await run({ action: 'import', document: batch })
  assert.equal(preview.written, false)
  assert.equal(preview.added, 28)
  const apply = await run({ action: 'import', document: batch, rev: preview.rev, dryRun: false })
  assert.ok(apply.written)
  assert.equal((await run({ action: 'read' })).graph.nodes.length, 28)
  await assert.rejects(run({ action: 'sessions', sessionIds: ['other'] }), /工作区/)
  await assert.rejects(run({ action: 'sessions', sessionIds: ['a'] }), /reader failed/)
  assert.equal(closed, true)
})

test('only registered parent-child pairs are labelled and emitted as draft sources', async (t) => {
  const { store } = setup(t)
  const project = {
    ...ws,
    getSessionHeaders: () => [
      { id: 'b', origin: 'subagent', parentSession: 'a' },
      { id: 'elsewhere', origin: 'subagent', parentSession: 'a' },
    ],
  }
  const host = {
    sessions: {
      get: () => ({
        readEvents: async () => [user(1, 'user', 'WP1')],
      }),
    },
  } as unknown as Host
  const catalog = await handle(host, store, project, 'sessions', {})
  assert.ok('children' in catalog)
  assert.deepEqual(catalog.children, [{ id: 'b', parent: 'a' }])
  const response = await handle(host, store, project, 'sessions', { ranges: [{ session: 'b' }] })
  assert.ok('sessions' in response && response.sessions)
  assert.ok('source' in response.sessions[0])
  assert.equal(response.sessions[0].source.parent, 'a')
  await assert.rejects(
    handle(host, store, project, 'sessions', { ranges: [{ session: 'elsewhere' }] }),
    /工作区/,
  )
})

const user = (seq: number, kind: string | undefined, text: string): EventRow => ({
  seq,
  time: seq * 100,
  type: 'user/message',
  data: { source: kind ? { kind } : undefined, content: [{ type: 'text', text }] },
})
const injected = [
  user(8, 'user', '项目约定'),
  user(9, 'runtime-context', '<system-reminder>'),
  user(10, 'skill-catalog', '目录'.repeat(25000)),
  user(11, 'time-context', 'timestamp'),
  user(59, 'user-approval', 'policy'),
  user(60, undefined, 'unknown'),
  user(61, 'future-kind', 'future'),
]
test('injections never become user text or spend fallback turns, page slots or draft budget', () => {
  const rows = [...injected, user(752, 'user', '下一轮')]
  const first = selectParts(rows, { session: 's', firstTurn: 1, lastTurn: 1 }, false)
  assert.deepEqual(
    first.parts.map((p) => p.seq),
    [8],
  )
  assert.deepEqual(
    conversationParts(rows).map((p) => p.turn),
    [1, 2],
  )
  assert.equal(splitHistory([selectParts(rows, { session: 's' })]).length, 1)
  assert.throws(() => selectParts(injected.slice(1), { session: 's' }), /没有可提炼/)
})

const reply = (seq: number, text: string, name?: string): EventRow => ({
  type: 'assistant/message',
  seq,
  time: seq * 100,
  data: {
    message: {
      content: [
        { type: 'text', text },
        { type: 'reasoning', text: 'hidden' },
        ...(name
          ? [{ type: 'tool-call', id: 'tool1', toolName: name, args: { secret: 'omit' } }]
          : []),
      ],
    },
  },
})
function agentCall(host: Host, store: Store, id = 'a') {
  const tool = makeTool(host, store)
  return async (args: object) =>
    JSON.parse(
      String(
        await tool.execute(args, {
          agent: { session: { header: { cwd: ws.path, id } } },
          signal: new AbortController().signal,
        } as never),
      ),
    )
}
test('Agent returns exact visible page bounds, continuation and tool metadata, UI keeps complete history', async (t) => {
  const { store } = setup(t)
  const rows = [
    { type: 'turn/start', seq: 7, data: { turn: 1 } },
    ...injected,
    reply(62, '结果', 'bash'),
    reply(63, '', 'read'),
    {
      seq: 64,
      type: 'tool/result',
      data: { message: { source: { callId: 'tool1' }, content: [{ type: 'text', text: 'done' }] } },
    },
    reply(65, '继续'),
    reply(70, '检查'),
    reply(83, '完成'),
    reply(752, '最后一段'),
    { type: 'turn/start', seq: 753, data: { turn: 2 } },
    ...Array.from({ length: 26 }, (_, i) => reply(754 + i, `more ${i}`)),
  ]
  const host = {
    workspaceRegistry: { list: () => [ws] },
    sessions: { get: () => ({ readEvents: async () => rows }) },
  } as unknown as Host
  const run = agentCall(host, store)
  const args = { action: 'sessions', sessionIds: ['a'], includeTools: false }
  const page = (await run({ ...args, firstTurn: 1, lastTurn: 1, maxEvents: 5 })).sessions[0]
  assert.deepEqual(
    page.parts.map((p: EventRow) => p.seq),
    [8, 62, 65, 70, 83],
  )
  assert.deepEqual(page.source, { session: 'a', first: 8, last: 83, firstTurn: 1, lastTurn: 1 })
  assert.deepEqual([page.total, page.returned, page.truncated, page.nextSeq], [6, 5, true, 752])
  const rest = (await run({ ...args, first: page.nextSeq, lastTurn: 1 })).sessions[0]
  assert.deepEqual([rest.source.first, rest.source.last, rest.truncated], [752, 752, false])
  assert.equal((await run(args)).sessions[0].returned, 20)
  const crossing = (await run({ ...args, maxEvents: 6 })).sessions[0]
  assert.deepEqual(
    [crossing.source.lastTurn, crossing.source.last, crossing.nextSeq],
    [1, 752, 754],
  )
  await assert.rejects(run({ ...args, maxEvents: 0 }), /maxEvents/)
  const selected = selectParts(rows, { session: 'a' })
  assert.ok(selected.returned > 20)
  assert.equal(selected.parts[1].text, '结果')
  assert.deepEqual(selected.parts[1].tools, ['bash'])
  assert.equal(selected.parts[2].text, '')
  assert.match(selected.parts[3].text, /read · 完成/)
  const chunks = splitHistory([selected], 1200)
  const text = chunks.map(sourceText).join('\n')
  assert.match(text, /#63 tools\] read/)
  assert.doesNotMatch(text, /policy|目录|hidden|omit|timestamp|system-reminder/)
  assert.equal(chunks[0][0].source.lastTurn, chunks[0][0].parts.at(-1)?.turn)
  assert.equal(draftNodes(doc([row('x')]), [page], 'draft', 'p', 'g')[0].sources[0].last, 83)
})
test('cold child and grandchild are selectable only through matching workspace lineage; catalog is sorted, cached and scoped', async (t) => {
  const { store } = setup(t)
  const opened: string[] = [],
    closed: string[] = []
  const child = (id: string, parentSession: string, cwd = ws.path, origin = 'subagent') => ({
    header: { id, parentSession, cwd, origin },
    revision: '1',
  })
  const records = [
    child('grand', 'wp1'),
    child('wp1', 'a'),
    child('elsewhere', 'a', '/other'),
    child('fork', 'a', ws.path, 'side'),
    child('no-owner', 'stranger'),
    child('cycle', 'cycle'),
    child('bad', 'a'),
    { header: { id: 'ordinary', cwd: ws.path }, revision: '1' },
  ]
  const host = {
    workspaceRegistry: { list: () => [ws], archivedSessionIds: ['b'] },
    sessions: {
      get: (id: string) =>
        ['a', 'b'].includes(id)
          ? {
              readEvents: async () =>
                id === 'a'
                  ? [
                      ...injected,
                      { type: 'session/title', data: { title: '旧标题' } },
                      { type: 'session/title', data: { title: '主项目' } },
                      { type: 'subagent/catalog', data: { childId: 'wp1', label: 'WP1' } },
                    ]
                  : [user(9, 'user', '旧会话')],
            }
          : undefined,
    },
    sessionPersistence: {
      list: async () => records,
      open: async (id: string, mode: string) => {
        assert.equal(mode, 'read')
        opened.push(id)
        return {
          read: async () => {
            if (id === 'bad') throw Error('missing')
            return {
              events: [
                { type: 'subagent/descriptor', data: { label: id === 'grand' ? '复核' : '' } },
                reply(id === 'grand' ? 12 : 10, '结论'),
              ],
            }
          },
          close: async () => {
            closed.push(id)
          },
        }
      },
    },
  } as unknown as Host
  const run = agentCall(host, store)
  const result = await run({ action: 'sessions' })
  assert.deepEqual(result.workspace, { id: ws.id, title: ws.title })
  assert.deepEqual(result.sessionIds, ['grand', 'wp1', 'b', 'a', 'bad'])
  const [grand, wp, b, a, bad] = result.sessions
  assert.deepEqual(
    [a.title, a.lastPromptAt, a.active, a.turns, b.archived, b.active],
    ['主项目', 800, true, 1, true, false],
  )
  assert.deepEqual(
    [grand.title, grand.parent, wp.title, wp.readOnly, wp.parent, bad.unavailable],
    ['复核', 'wp1', 'WP1', true, 'a', true],
  )
  assert.ok(!(await run({ action: 'sessions', excludeCurrent: true })).sessionIds.includes('a'))
  assert.equal(opened.filter((id) => id === 'wp1').length, 1)
  records[1].revision = '2'
  await run({ action: 'sessions' })
  assert.equal(opened.filter((id) => id === 'wp1').length, 2)
  const part = (await run({ action: 'sessions', sessionIds: ['grand'] })).sessions[0]
  assert.equal(part.source.parent, 'wp1')
  for (const id of ['elsewhere', 'fork', 'no-owner', 'cycle', 'ordinary']) {
    await assert.rejects(run({ action: 'sessions', sessionIds: [id] }), /工作区/)
    assert.ok(!opened.includes(id))
  }
  assert.deepEqual(opened, closed)
})
test('compact read and changed IDs from a 28-node graph do not return unrelated content', async (t) => {
  const { store } = setup(t)
  const run = agentCall({ workspaceRegistry: { list: () => [ws] } } as unknown as Host, store)
  store.import(ws, batch, { rev: 0 })
  const document = doc([
    {
      ...row('new'),
      summary: 'S'.repeat(300),
      text: 'body only',
      kind: 'snapshot',
      parents: ['item-2'],
    },
  ])
  const preview = await run({ action: 'import', document })
  assert.deepEqual(preview.ids, ['new'])
  await run({ action: 'import', document, dryRun: false, rev: preview.rev })
  const one = await run({ action: 'read', nodeIds: ['new'] })
  assert.equal(one.graph.nodes.length, 1)
  assert.equal(one.graph.nodes[0].text, 'body only')
  const compact = await run({ action: 'read', summaryOnly: true, nodeIds: ['new'] })
  assert.equal(compact.total, 29)
  assert.equal(compact.graph.nodes[0].summary.length, 240)
  assert.doesNotMatch(JSON.stringify(compact), /body only|frozen|history|item-0/)
  await assert.rejects(run({ action: 'read', nodeIds: ['absent'] }), /不存在/)
  assert.deepEqual((await run({ action: 'import', document })).ids, [])
  const replaced = await run({ action: 'import', mode: 'replace', document: batch })
  assert.deepEqual(replaced.ids, ['new'])
})
test('migration and Agent restore are revision-guarded, reversible and preserve frozen content, runs and existing metadata', async (t) => {
  const { store } = setup(t)
  const run = agentCall({ workspaceRegistry: { list: () => [ws] } } as unknown as Host, store)
  const runs = [{ session: 'a', time: 100, digest: 'abc' }]
  const sources = [{ session: 'a', first: 1, last: 1, firstTurn: 1, lastTurn: 1 }]
  const document = doc([
    { id: 'final', title: 'LoRa 协议说明', text: 'final', kind: 'snapshot', parents: ['wp'], runs },
    { id: 'root', title: '总览', text: 'project', tags: ['已有'] },
    { id: 'wp', title: '无线通信', text: 'branch', parents: ['root'], sources },
    { id: 'kept', title: '原有', text: 'original', group: '我的分组', tags: ['保留'] },
  ])
  store.import(ws, document, { rev: 0 })
  const before = store.read(ws)
  const preview = await run({ action: 'migrate' })
  assert.equal(preview.written, false)
  assert.equal(preview.suggestions.length, 3)
  assert.deepEqual(preview.suggestions[0].group, '无线通信')
  assert.ok(preview.suggestions[0].tags.includes('LoRa'))
  assert.deepEqual(store.read(ws), before)
  const partial = await run({ action: 'migrate', nodeIds: ['final'] })
  assert.deepEqual(partial.suggestions, preview.suggestions.slice(0, 1))
  await assert.rejects(run({ action: 'migrate', dryRun: false }), /rev/)
  const applied = await run({ action: 'migrate', dryRun: false, rev: preview.rev })
  assert.ok(applied.written)
  const after = store.read(ws)
  for (const [i, n] of before.nodes.entries()) {
    const suggestion = preview.suggestions.find((p: { id: string }) => p.id === n.id)
    if (suggestion) {
      const { updated, ...rest } = after.nodes[i]
      assert.ok(updated && updated >= n.created)
      assert.deepEqual(rest, { ...n, ...suggestion })
    } else assert.deepEqual(after.nodes[i], n)
  }
  assert.equal((await run({ action: 'migrate' })).suggestions.length, 0)
  const history = await run({ action: 'history' })
  assert.equal(history.history[0].id, applied.backup)
  const request = { action: 'restore', backup: applied.backup }
  const dry = await run(request)
  assert.equal(dry.replaced, 3)
  assert.equal(dry.written, false)
  assert.equal(store.revision(ws), 2)
  await assert.rejects(run({ action: 'restore' }), /backup/)
  await assert.rejects(run({ ...request, dryRun: false }), /rev/)
  await assert.rejects(run({ ...request, dryRun: false, rev: 1 }), /其他窗口/)
  const foreign = store.import({ ...ws, path: '/tmp/other' }, batch, { rev: 0 })
  await assert.rejects(run({ ...request, backup: foreign.backup }), /未找到/)
  const restored = await run({ ...request, dryRun: false, rev: dry.rev })
  assert.deepEqual(store.read(ws), { ...before, rev: 3 })
  assert.deepEqual(JSON.parse(store.original(ws, restored.backup)), after)
})
test('Markdown has a navigable DAG and a lossless appendix even with embedded JSON fences and duplicate titles', () => {
  const text = 'unique-body\n```json\n{"nodes":[]}\n```\n<!-- grove-graph-v1 -->\n```grove\n{}\n```'
  const input = importGraph(
    doc([
      { ...row('shared', ['left', 'right']), title: '结果', text },
      row('left', ['base']),
      row('right', ['base']),
      { ...row('base'), title: '根 [一]' },
    ]),
  ).graph
  input.rev = 14
  const markdown = exportGraph(input, 'markdown')
  const visible = markdown.split('<details>')[0]
  assert.match(visible, /## 目录[\s\S]*\n  - .*#grove-2[\s\S]*\n    - .*#grove-4/)
  assert.match(visible, /ID: base[\s\S]*ID: left[\s\S]*ID: right[\s\S]*ID: shared/)
  assert.match(visible, /#### 结果[\s\S]*上游：.*#grove-2.*#grove-3/)
  assert.equal(visible.split('unique-body').length, 2)
  assert.deepEqual(validateSerialized(markdown).graph, input)
  assert.deepEqual(
    validateSerialized(
      `## 旧格式\n\n<!-- grove-graph-v1 -->\n\`\`\`json\n${JSON.stringify(input)}\n\`\`\``,
    ).graph,
    input,
  )
})
