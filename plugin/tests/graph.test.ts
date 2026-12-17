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
  async function create(title: string, kind: Kind, parents: Node[] = [], values: Partial<Input> = {}) {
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
  await assert.rejects(store.change(ws, 1, { type: 'delete', id: b.id }), /刷新/)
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
    [{ seq: 2, text: 'visible' }],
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
