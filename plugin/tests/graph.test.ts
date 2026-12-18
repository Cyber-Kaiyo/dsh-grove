import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, inspectGraph } from '../src/store.ts'
import { inputs, collect, render, type Input, type Kind, type Node } from '../src/graph.ts'
import { importSkill, exportSkill } from '../src/skill.ts'
import { visibleReplies } from '../src/index.ts'
function setup(t: { after(cb: () => void): void }) {
  const path = mkdtempSync(join(tmpdir(), 'grove-'))
  const ws = { id: 'demo', title: 'Example', path, sessionIds: ['ok'] }
  const db = join(path, 'graph.sqlite'),
    store = new Store(db)
  const read = () => store.read(ws)
  async function create(
    title: string,
    kind: Kind,
    parents: Node[] = [],
    values: Partial<Input> = {},
  ) {
    const g = await store.change(ws, read().rev, {
      type: 'create',
      input: {
        title,
        kind,
        text: title + ' body',
        summary: title + ' short',
        paths: [],
        parents: parents.map((n) => ({ from: n.id, mode: 'full' })),
        ...values,
      },
    })
    return g.nodes.at(-1)!
  }
  const edit = (n: Node, patch: Partial<Input>) =>
    store.change(ws, read().rev, { type: 'edit', id: n.id, input: { ...inputs(n), ...patch } })
  t.after(() => {
    store.close()
    rmSync(path, { recursive: true, force: true })
  })
  return { ws, db, store, read, create, edit }
}
test('branches share pinned instructions once, never replay ancestor tasks, reopen after restart', async (t) => {
  const { create, edit, read, db, ws } = setup(t)
  const skill = await create('style', 'skill'),
    task = await create('once', 'task', [skill]),
    base = await create('base', 'snapshot', [task])
  const a = await create('one', 'result', [base]),
    b = await create('two', 'result', [base]),
    out = await create('report', 'task', [a, b])
  const before = render(collect(read(), out.id))
  assert.equal(before.match(/style body/g)?.length, 1)
  assert.doesNotMatch(before, /once/)
  assert.match(before, /one body[\s\S]*two body[\s\S]*report body/)
  await edit(skill, { text: 'changed' })
  await assert.rejects(edit(base, { text: 'tampered' }), /锁定/)
  const copy = new Store(db)
  assert.equal(render(collect(copy.read(ws), out.id)), before)
  copy.close()
})
test('only affected descendants change, a snapshot keeps its old file hash', async (t) => {
  const { ws, read, create, edit } = setup(t)
  for (const f of ['a', 'b']) writeFileSync(join(ws.path, f), '1')
  const a = await create('a', 'note', [], { paths: ['a'] }),
    b = await create('b', 'note', [], { paths: ['b'] }),
    frozen = await create('a1', 'snapshot', [a])
  const off = await create('off', 'task', [], { parents: [{ from: a.id, mode: 'off' }] })
  writeFileSync(join(ws.path, 'a'), '2')
  await edit(a, { title: 'new title' })
  const { changes } = await inspectGraph(ws, read())
  assert.deepEqual(changes, { [a.id]: ['a'], [frozen.id]: ['a'] })
  assert.ok(!changes[b.id] && !changes[off.id])
})
test('overlapping saves cannot erase unrelated nodes, cycles and cross-project links fail', async (t) => {
  const { store, ws, create, edit, read } = setup(t)
  const a = await create('scope', 'note'),
    b = await create('next', 'task', [a])
  await assert.rejects(edit(a, { parents: [{ from: b.id, mode: 'off' }] }), /循环/)
  await assert.rejects(store.change(ws, 1, { type: 'delete', id: b.id }), /其他窗口/)
  assert.deepEqual(
    read().nodes.map((n) => n.id),
    [a.id, b.id],
  )
  const grant = { type: 'run' as const, id: a.id, session: 'elsewhere', digest: 'a' }
  await assert.rejects(store.change(ws, 2, grant), /工作区/)
  assert.equal(store.read({ ...ws, path: '/other' }).nodes.length, 0)
  assert.equal(read().rev, 2)
})
test('Skill metadata survives import and export, summary mode omits private detail', async (t) => {
  const { read, create } = setup(t)
  const s = importSkill(
    '---\nname: house-style\ndescription: concise\nmetadata:\n  edition: 2\n---\n\nPrivate details',
  )
  const n = await create('s', 'skill', [], s)
  const x = await create('public', 'task', [], { parents: [{ from: n.id, mode: 'summary' }] })
  const publicText = render(collect(read(), x.id))
  assert.match(publicText, /concise/)
  assert.doesNotMatch(publicText, /Private/)
  assert.deepEqual(importSkill(exportSkill(read(), n, false)), s)
  assert.throws(() => importSkill('malformed'))
})
test('file evidence cannot leave the project, replies exclude tools and reasoning', async (t) => {
  const { create, ws } = setup(t)
  symlinkSync('/etc/hosts', join(ws.path, 'outside'))
  for (const f of ['outside', '../outside', '.key', '/etc/hosts'])
    await assert.rejects(create('x', 'note', [], { paths: [f] }))
  const data = {
    message: {
      content: [
        { type: 'thinking', text: 'hidden' },
        { type: 'text', text: 'visible' },
      ],
    },
  }
  assert.deepEqual(
    visibleReplies([
      { type: 'tool/result', data, seq: 1 },
      { type: 'assistant/message', data, seq: 2 },
    ]),
    [{ seq: 2, turn: 1, text: 'visible' }],
  )
})
test('a saved result follows the task’s evidence without including the original command', async (t) => {
  const { ws, create, read } = setup(t)
  const file = 'cart.ts'
  writeFileSync(join(ws.path, file), 'original')
  const task = await create('do not repeat', 'task', [], { paths: [file] })
  const result = await create('finding', 'result', [task])
  const report = await create('report', 'task', [result])
  writeFileSync(join(ws.path, file), 'changed')
  const state = await inspectGraph(ws, read())
  assert.deepEqual(state.changes[report.id], [file])
  assert.doesNotMatch(render(collect(read(), report.id)), /do not repeat/)
})

test('rev zero rows are initialized and can be saved normally', async (t) => {
  const { store, ws, read, create } = setup(t)
  store.db
    .prepare('INSERT INTO grove_v1 VALUES(?,?,?)')
    .run(ws.path, 0, JSON.stringify({ rev: 0, nodes: [] }))
  const node = await create('first', 'note')
  assert.equal(node.title, 'first')
  assert.equal(read().rev, 1)
})

test('malformed graphs are salvaged with issues instead of blocking the workspace', async (t) => {
  const { store, ws } = setup(t)
  store.db.prepare('INSERT INTO grove_v1 VALUES(?,?,?)').run(
    ws.path,
    1,
    JSON.stringify({
      rev: 1,
      nodes: [
        {
          id: 'n1',
          title: 'bad edge',
          text: 'x',
          summary: 'x',
          kind: 'note',
          version: 1,
          files: [],
          parents: [{ from: 'missing', mode: 'full' }],
          runs: [],
          created: 1,
          x: 0,
          y: 0,
        },
      ],
    }),
  )
  const loaded = store.readValidated(ws)
  assert.equal(loaded.graph.nodes.length, 1)
  assert.ok(loaded.issues.some((issue) => issue.code === 'broken_edge'))
  assert.doesNotThrow(() => store.read(ws))
})

test('conversation extraction includes user, assistant and tool content', async () => {
  const { conversationParts } = await import('../src/sessions.ts')
  const parts = conversationParts(
    [
      {
        seq: 1,
        type: 'user/message',
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'read the project' }] },
      },
      {
        seq: 2,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'tool-call', toolName: 'read' }] } },
      },
      {
        seq: 3,
        type: 'tool/result',
        data: { message: { content: [{ type: 'text', text: 'README contents' }] } },
      },
      {
        seq: 4,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: 'The project is Birch' }] } },
      },
    ] as any,
    { includeTools: true },
  )
  assert.deepEqual(
    parts.map((part) => part.role),
    ['user', 'assistant', 'tool', 'assistant'],
  )
})

test('codec supports dry-run compatible JSON and Markdown exports', async () => {
  const { exportGraph, importGraph, validateSerialized } = await import('../src/codec.ts')
  const source = { rev: 3, nodes: [] }
  const markdown = exportGraph(source, 'markdown')
  assert.deepEqual(validateSerialized(markdown).graph, source)
  const report = importGraph(JSON.stringify({ rev: 0, nodes: [] }), source)
  assert.equal(report.graph.nodes.length, 0)
})

test('an oversized graph can be reduced by deletion', async (t) => {
  const { store, ws, read } = setup(t)
  const huge = 'x'.repeat(9 * 1024 * 1024)
  const graph = {
    rev: 1,
    nodes: [
      {
        id: 'a',
        title: 'a',
        kind: 'note',
        text: huge,
        summary: '',
        files: [],
        parents: [],
        version: 1,
        created: 1,
        runs: [],
        x: 0,
        y: 0,
      },
      {
        id: 'b',
        title: 'b',
        kind: 'note',
        text: huge,
        summary: '',
        files: [],
        parents: [],
        version: 1,
        created: 1,
        runs: [],
        x: 0,
        y: 0,
      },
    ],
  }
  store.db.prepare('INSERT INTO grove_v1 VALUES(?,?,?)').run(ws.path, 1, JSON.stringify(graph))
  await assert.doesNotReject(store.change(ws, 1, { type: 'delete', id: 'b' }))
  assert.equal(read().nodes.length, 1)
})
