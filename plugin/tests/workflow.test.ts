import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Store } from '../src/store.ts'
import { makeTool, type Host } from '../src/index.ts'
import { workspaceOf } from '../src/catalog.ts'
import { knowledgePrompt } from '../src/bridge.ts'
import { estimateTokens } from '../src/review.ts'

function setup(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'grove-workflow-'))
  const store = new Store(join(path, 'graph.sqlite'))
  t.after(() => {
    store.close()
    rmSync(path, { recursive: true, force: true })
  })
  const entity = { id: 'work', defaultEnvironmentId: 'env', title: 'Demo', sessionIds: ['a'] }
  const host = {
    workspaceRegistry: {
      list: () => [entity],
      environments: { mainDirectory: (id: string) => (id === 'env' ? path : '') },
    },
  } as unknown as Host
  const ws = workspaceOf(host, entity)
  const tool = makeTool(host, store)
  const call = async (args: object) =>
    JSON.parse(
      String(
        await tool.execute(args, {
          agent: { session: { header: { cwd: path, id: 'a' } } },
          signal: new AbortController().signal,
        } as never),
      ),
    )
  const init = (nodes: object[]) => {
    const result = store.import(ws, JSON.stringify({ nodes }), { rev: 0 })
    assert.ok(result.valid, JSON.stringify(result.issues))
  }
  return { path, store, ws, call, init }
}

test('0.4 environment resolution, read projection, filters, pagination and legacy update fallback', async (t) => {
  const { call, init, path, store } = setup(t)
  init(
    Array.from({ length: 500 }, (_, i) => ({
      id: `a${i}`,
      title: `模块 ${i}`,
      created: i + 1,
      group: i % 2 ? 'odd' : 'even',
      tags: ['net'],
      text: 'secret body',
      summary: 'S'.repeat(300) + '最终报告',
      description: '完整说明',
    })),
  )
  const query = {
    action: 'read',
    kind: 'note',
    tag: 'net',
    group: 'odd',
    updatedSince: 490,
    fields: ['id', 'updated', 'description', 'summary'],
    limit: 3,
  }
  const result = await call(query)
  assert.equal(result.project, path)
  assert.equal(result.db, store.path)
  assert.equal(result.rev, 1)
  assert.equal(result.total, 500)
  assert.equal(result.matched, 6)
  assert.equal(result.nextOffset, 3)
  assert.equal(result.graph.nodes[0].id, 'a489')
  assert.match(result.graph.nodes[0].summary, /最终报告/)
  assert.doesNotMatch(JSON.stringify(result), /secret body|history|frozen/)
  const end = await call({
    ...query,
    offset: result.nextOffset,
    includeText: true,
    maxTextChars: 2,
  })
  assert.equal(end.graph.nodes[2].text, 'se')
  assert.equal(end.graph.nodes[2].textTruncated, true)
  assert.equal(end.nextOffset, null)
  for (const bad of [
    { fields: ['__proto__'] },
    { limit: 0 },
    { offset: -1 },
    { maxSummaryChars: 9000 },
  ])
    await assert.rejects(call({ action: 'read', ...bad }))
})

test('ordered sparse patch has a single backup; ambiguous matches, cycles and snapshot mutations fail atomically', async (t) => {
  const { call, init, store, ws } = setup(t)
  init([
    { id: 'a', title: 'A', text: 'old\nsame same', summary: 'A' },
    { id: 'b', title: 'B', text: 'B', parents: ['a'] },
    { id: 'pin', kind: 'snapshot', title: 'Pin', text: 'snapshot', parents: ['a'] },
  ])
  const before = store.read(ws)
  const request = {
    action: 'patch',
    patches: [
      { nodeId: 'a', setTitle: 'New', replaceText: { from: 'old', to: '$&' }, setTags: ['x'] },
      { nodeId: 'a', appendText: '\nupdate', setSummary: 'summary', setDescription: 'details' },
      { nodeId: 'b', setGroup: 'net', setParents: [{ from: 'a', mode: 'summary' }] },
    ],
  }
  const preview = await call(request)
  assert.equal(preview.written, false)
  assert.equal(preview.replaced, 2)
  assert.equal(preview.textDiff.find((v: { field: string }) => v.field === 'title').after, 'New')
  assert.deepEqual(store.read(ws), before)
  await assert.rejects(call({ ...request, dryRun: false }), /rev/)
  await assert.rejects(
    call({ action: 'patch', nodeId: 'a', replaceText: { from: 'same', to: 'x' } }),
    /恰好/,
  )
  for (const patch of [
    { nodeId: 'pin', appendText: 'forbidden' },
    { nodeId: 'a', setParents: ['b'] },
  ]) {
    const r = await call({
      action: 'patch',
      patches: [request.patches[0], patch],
      dryRun: false,
      rev: 1,
    })
    assert.equal(r.valid, false)
    assert.deepEqual(store.read(ws), before)
  }
  const applied = await call({ ...request, dryRun: false, rev: preview.rev })
  assert.equal(applied.rev, 2)
  assert.equal(store.history(ws).length, 2)
  assert.equal(store.history(ws)[0].action, 'patch')
  assert.equal(store.read(ws).nodes[0].text, '$&\nsame same\nupdate')
  assert.equal(store.read(ws).nodes[0].version, 2)
  assert.equal(store.read(ws).nodes[0].description, 'details')
  await assert.rejects(call({ ...request, dryRun: false, rev: 1 }), /其他窗口/)
  const changed = await call({
    action: 'read',
    updatedSince: store.read(ws).nodes[0].updated,
    fields: ['id'],
  })
  assert.ok(changed.graph.nodes.some((n: { id: string }) => n.id === 'a'))
  await call({ action: 'restore', backup: applied.backup, rev: 2, dryRun: false })
  assert.deepEqual(store.read(ws).nodes, before.nodes)
})

test('first turn requests only the target; paged knowledge respects frozen, summary, paused and task boundaries', async (t) => {
  const { init, call, store, ws } = setup(t)
  init([
    { id: 'base', title: 'base', text: 'old knowledge' },
    { id: 'pin', kind: 'snapshot', title: 'Pin', text: 'saved', parents: ['base'] },
    { id: 'brief', title: 'brief', text: 'hidden text', summary: 'public' },
    { id: 'off', title: 'ignored', text: 'paused' },
    { id: 'task', title: 'old request', kind: 'task', text: 'never replay', parents: ['pin'] },
    {
      id: 'branch',
      title: 'Branch',
      text: '资料'.repeat(7000),
      parents: ['task', 'pin', { from: 'brief', mode: 'summary' }, { from: 'off', mode: 'off' }],
    },
  ])
  await call({ action: 'patch', nodeId: 'base', appendText: 'new info', rev: 1, dryRun: false })
  const request = knowledgePrompt(store.read(ws).nodes[5])
  assert.match(request, /"nodeId":"branch"/)
  assert.match(request, /无需回复/)
  assert.doesNotMatch(request, /old knowledge|资料资料/)
  const get = (offset = 0) => call({ action: 'context', nodeId: 'branch', offset })
  const a = await get()
  assert.equal(a.nextOffset, 12000)
  const b = await get(a.nextOffset)
  assert.equal(b.nextOffset, null)
  const text = a.text + b.text
  assert.equal(text.match(/old knowledge/g).length, 1)
  assert.match(text, /public/)
  assert.doesNotMatch(text, /new info|hidden text|paused|never replay/)
  assert.ok(estimateTokens(text) > 14000)
  assert.doesNotMatch(
    JSON.stringify(await call({ action: 'read', nodeIds: ['pin'], includeText: false })),
    /old knowledge|saved/,
  )
  await assert.rejects(call({ action: 'context', nodeId: 'unknown' }), /不存在/)
})

test('workspace file import requires unchanged preview; export never overwrites or follows links', async (t) => {
  const { call, path, store, ws } = setup(t)
  const input = join(path, 'batch.json')
  const doc = JSON.stringify({ nodes: [{ id: 'n', title: 'N', text: 'data' }] })
  writeFileSync(input, doc)
  const req = { action: 'import', documentPath: 'batch.json' }
  const preview = await call(req)
  assert.equal(preview.valid, true)
  assert.equal(store.revision(ws), 0)
  const apply = { ...req, rev: 0, dryRun: false, documentHash: preview.documentHash }
  writeFileSync(input, doc + '\n')
  await assert.rejects(call(apply), /documentHash/)
  writeFileSync(input, doc)
  assert.ok((await call(apply)).written)
  const dest = join(path, 'graph.md')
  const out = { action: 'export', outputPath: 'graph.md' }
  const check = await call(out)
  assert.equal(check.written, false)
  assert.equal(existsSync(dest), false)
  const save = { ...out, rev: check.rev, dryRun: false }
  assert.ok((await call(save)).written)
  assert.match(readFileSync(dest, 'utf8'), /grove-graph-v1/)
  await assert.rejects(call(save), /EEXIST/)
  symlinkSync(input, join(path, 'linked.json'))
  symlinkSync(path, join(path, 'folder'))
  for (const documentPath of [
    '../batch.json',
    'linked.json',
    'folder/batch.json',
    '.hidden.json',
    input,
    'data.sqlite',
  ])
    await assert.rejects(call({ ...req, documentPath }))
  await assert.rejects(call({ ...save, outputPath: 'folder/out.md' }))
})

test('CLI warnings are advisory and patch/read share Agent behavior', (t) => {
  const { path, store, init } = setup(t)
  init([
    {
      id: 'x',
      title: 'transport',
      text: '# link\ntext',
      tags: ['Net', 'net'],
      summary: 'x'.repeat(300),
    },
  ])
  const cli = (args: string[], input = '') =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['dist/grove.mjs', ...args, '--project', path, '--db', store.path],
        { encoding: 'utf8', input },
      ),
    )
  const report = cli(['validate'])
  assert.equal(report.valid, true)
  assert.deepEqual(
    report.warnings.map((w: { code: string }) => w.code),
    ['title_h1', 'long_summary', 'duplicate_tags'],
  )
  const patch = JSON.stringify({ nodeId: 'x', setTitle: 'link' })
  assert.equal(cli(['patch', '--input', '-'], patch).written, false)
  assert.equal(cli(['patch', '--input', '-', '--rev', '1'], patch).written, true)
  const result = cli(['read', '--input', '-'], JSON.stringify({ fields: ['title'] }))
  assert.deepEqual(result.graph.nodes, [{ title: 'link' }])
})
