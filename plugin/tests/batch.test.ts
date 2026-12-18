import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { Store, inspectGraph } from '../src/store.ts'
import { collect, layout, type Graph } from '../src/graph.ts'
import { importGraph, exportGraph } from '../src/codec.ts'
import { selectParts, visibleReplies, type EventRow } from '../src/sessions.ts'
import { draftNodes, splitHistory } from '../src/drafts.ts'
import { makeTool, handle, type Host } from '../src/index.ts'
const ws = { id: 'example', path: '/tmp/p', sessionIds: ['a', 'b'], title: 'Demo' }
const doc = (nodes: unknown[]) => JSON.stringify({ nodes })
const row = (id: string, parents: string[] = []) => ({ id, title: '重复标题', text: id, parents })
const batch = doc(
  Array.from({ length: 28 }, (_, i) => row(`item-${i}`, i ? [`item-${Math.floor((i - 1) / 2)}`] : [])),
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
})
test('36 turns with sparse replies: ranges, summaries, chunking and draft lineage preserve user messages only where selected', () => {
  const events: EventRow[] = []
  for (let i = 1; i <= 36; i++) {
    events.push(
      { seq: i * 10, type: 'turn/start', data: { turn: i } },
      {
        seq: i * 10 + 1,
        type: 'user/message',
        data: { content: [{ type: 'text', text: `question_${i}` }] },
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
  const input = selectParts(events, { session: 'a', firstTurn: 3, lastTurn: 17, first: 31, last: 173 })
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
        readEvents: async () => [
          { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'WP1' }] } },
        ],
      }),
    },
  } as unknown as Host
  const catalog = await handle(host, store, project, 'sessions', {})
  assert.ok('children' in catalog)
  assert.deepEqual(catalog.children, { b: 'a' })
  const response = await handle(host, store, project, 'sessions', { ranges: [{ session: 'b' }] })
  assert.ok('sessions' in response && response.sessions)
  assert.equal(response.sessions[0].source.parent, 'a')
  await assert.rejects(
    handle(host, store, project, 'sessions', { ranges: [{ session: 'elsewhere' }] }),
    /工作区/,
  )
})
