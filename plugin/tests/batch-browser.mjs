import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
export async function exercise(p, query, home, live) {
  const root = p.locator('.gv'),
    button = (name) => p.getByRole('button', { name, exact: true }).first(),
    click = (name) => button(name).click()
  const card = (name) => root.locator(`[data-node="${name}"]`).first()
  const modal = p.locator('.gv-modal')
  await click('添加工作区')
  await click('编辑路径')
  await p.keyboard.press('Control+a')
  await p.keyboard.type('/projects/example')
  await p.keyboard.press('Enter')
  await p
    .getByText('src', { exact: true })
    .first()
    .waitFor({ timeout: 3000 })
    .catch(() => {})
  await click('打开')
  await p.getByText('example', { exact: true }).first().waitFor()
  await p.getByRole('button', { name: 'Grove · 知识树', exact: true }).first().click()
  await root.locator('.gv-top button.primary:enabled').waitFor()
  console.log('Selected workspace', await root.locator('.gv-project select').getAttribute('title'))
  if ((await root.locator('.gv-project select').getAttribute('title')) !== '/projects/example')
    throw Error('Wrong workspace')
  await card('演示').waitFor()
  if (live) {
    const names = ['实验甲', '实验乙']
    const findSession = async (id) => {
      const { globSync, readFileSync } = await import('node:fs'),
        { zstdDecompressSync } = await import('node:zlib')
      for (const path of globSync(join(home, 'sessions', '*', '*', '*.zstd'))) {
        const rows = zstdDecompressSync(readFileSync(path))
          .toString()
          .split('\n')
          .filter(Boolean)
          .map(JSON.parse)
        if (rows[0].id === id || path.includes(id)) return rows
      }
      throw Error('Session not found')
    }
    for (const [i, name] of names.entries()) {
      await card('演示').click()
      await click('预览并开始对话')
      await p
        .getByPlaceholder(/继续提问/)
        .fill(
          i
            ? '演示项目 Birch 中金额按分存储。只回复「已记录实验乙」即可，不要调用工具。'
            : '演示项目 Birch 中导出函数使用 camelCase 命名。只回复「已记录实验甲」即可，不要调用工具。',
        )
      await click('发送并打开')
      await root.waitFor({ state: 'hidden' })
      await p
        .getByText('已记录' + name, { exact: true })
        .first()
        .waitFor({ timeout: 65000 })
      await click('Grove · 知识树')
      await card('演示').waitFor()
    }
    const before = query('export'),
      ids = before.nodes[0].runs.map((r) => r.session)
    const lengths = async () =>
      Promise.all(
        ids.map(
          async (id) =>
            (await findSession(id)).filter((e) => ['user/message', 'assistant/message'].includes(e.type))
              .length,
        ),
      )
    const original = await lengths()
    assert.equal(ids.length, 2)
    await click('批量提炼')
    for (const id of ids)
      await modal
        .locator('.gv-sessions label')
        .filter({ hasText: id.slice(-8) })
        .locator('input[type=checkbox]')
        .check()
    await click('预览材料 (2)')
    await modal.locator('pre').waitFor()
    const material = await modal.locator('pre').innerText()
    assert.match(material, /camelCase/)
    assert.match(material, /金额/)
    await click('独立会话生成草稿')
    await modal
      .locator('.gv-json')
      .or(modal.locator('[role=alert]'))
      .first()
      .waitFor({ timeout: 120000 })
    const pending = JSON.parse(await modal.locator('.gv-json').inputValue())
    assert.ok(pending.nodes.length > 0)
    assert.equal(query('export').rev, before.rev)
    assert.deepEqual(await lengths(), original)
    const sources = pending.nodes.flatMap((n) => n.sources)
    assert.equal(new Set(sources.map((s) => s.session)).size, 2)
    assert.ok(sources.some((s) => s.draft && !ids.includes(s.draft)))
    await click('校验并预览')
    await modal.locator('pre').waitFor()
    await click('确认导入')
    await modal.waitFor({ state: 'hidden' })
    assert.equal(query('export').rev, before.rev + 1)
    console.log(
      'Verified two source sessions stayed unchanged; independent model draft, manual review, one commit:',
      pending.nodes.length,
    )
    return
  }
  const input = join(home, 'batch.json')
  const nodes = Array.from({ length: 28 }, (_, i) => ({
    id: 'sample-' + i,
    title: '模块 ' + i,
    text: '示例内容 ' + i,
    parents: i ? ['sample-' + Math.floor((i - 1) / 3)] : [],
    group: i < 5 ? '公共' : '业务',
  }))
  await writeFile(input, JSON.stringify({ nodes }))
  await root.locator('input[accept*="json"]').setInputFiles(input)
  await click('校验并预览')
  await modal
    .getByText(/新增 28/)
    .first()
    .waitFor()
  assert.equal(query('export').rev, 1)
  await click('确认导入')
  await modal.waitFor({ state: 'hidden' })
  assert.equal(query('export').nodes.length, 29)
  await click('导出整图')
  const [download] = await Promise.all([p.waitForEvent('download'), click('Markdown')])
  assert.match(await readFile(await download.path(), 'utf8'), /模块 27/)
  await click('管理')
  await p.getByLabel('分组', { exact: true }).selectOption('公共')
  await click('全选可见')
  await p.getByLabel('批量标签').fill('已核验')
  await click('替换标签')
  await p.getByText('全选可见', { exact: true }).waitFor()
  await p.getByLabel('标签', { exact: true }).selectOption('已核验')
  assert.equal(await root.locator('.gv-card').count(), 5)
  await click('重置视图')
  await root.locator('.gv-finder input').fill('模块 0')
  await root.locator('.gv-finder input').press('Enter')
  await click('折叠子树')
  assert.equal(await root.locator('.gv-card').count(), 2)
  await click('展开子树')
  await click('加入多选')
  await click('批量删除')
  await modal.locator('input[type=checkbox]').check()
  await click('确认删除')
  await modal.waitFor({ state: 'hidden' })
  assert.equal(query('export').nodes.length, 1)
  await click('历史与撤销')
  await modal.locator('input[type=radio]').first().check()
  await click('恢复所选版本')
  await modal.waitFor({ state: 'hidden' })
  assert.equal(query('export').nodes.length, 29)
  await card('演示').click()
  await click('编辑')
  await p.getByPlaceholder('写下指令、知识或阶段成果').fill('未保存草稿')
  await writeFile(input, JSON.stringify({ nodes: [{ id: 'demo', text: 'CLI 新版本' }] }))
  query('import', '--input', input, '--rev', String(query('export').rev))
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  await click('另存为新节点')
  await click('确认保存')
  await modal.waitFor({ state: 'hidden' })
  const after = query('export')
  assert.equal(after.nodes.find((n) => n.id === 'demo').text, 'CLI 新版本')
  assert.equal(after.nodes.at(-1).text, '未保存草稿')
  console.log('28-node UI preview, Markdown, group/tag, subtree, cascade, undo and stale draft copy OK')
}
