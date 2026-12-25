import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { continueChat } from './web.mjs'
import { canvasChecks } from './canvas-browser.mjs'
export async function exercise(p, query, home, live, project, model) {
  const root = p.locator('.gv'),
    button = (name) => p.getByRole('button', { name, exact: true }).first(),
    click = (name) => button(name).click()
  const card = (name) => root.locator(`[data-node="${name}"]`).first()
  const modal = p.locator('.gv-modal')
  if (process.platform === 'darwin') {
    await p.getByText('默认工作区', { exact: true }).first().waitFor()
  } else {
    await click('添加工作区')
    await click('编辑路径')
    await p.keyboard.press('Control+a')
    await p.keyboard.insertText(project)
    await p.keyboard.press('Enter')
    await p
      .getByText('src', { exact: true })
      .first()
      .waitFor({ timeout: 3000 })
      .catch(() => {})
    await click('打开')
    await p.getByText('example', { exact: true }).first().waitFor()
  }
  await p.getByRole('button', { name: 'Grove · 知识树', exact: true }).first().click()
  await root.locator('.gv-top button.primary:enabled').waitFor()
  const selector = root.locator('.gv-project select')
  if ((await selector.getAttribute('title')) !== project)
    await selector.selectOption({ label: 'example' })
  await card('演示').waitFor()
  console.log('Selected workspace', await root.locator('.gv-project select').getAttribute('title'))
  if ((await root.locator('.gv-project select').getAttribute('title')) !== project)
    throw Error('Wrong workspace')
  if (model) return canvasChecks(p, query, home, model)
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
    if (process.env.GROVE_AGENT === '1') {
      await card('演示').click()
      await continueChat(
        p,
        '验证 Grove 只读接口。只调用 grove 工具两次：先用 {"action":"sessions"} 获取目录；再取 active=true 的会话 ID，用 {"action":"sessions","sessionIds":["替换为该ID"],"includeTools":false,"firstTurn":1,"lastTurn":1,"maxEvents":1} 读取当前会话。完成后只回复 GROVE_CATALOG_DONE，不需要复述任何材料。',
      )
      await root.waitFor({ state: 'hidden' })
      await p.getByText('GROVE_CATALOG_DONE', { exact: true }).first().waitFor({ timeout: 90000 })
      const id = query('export').nodes[0].runs[0].session
      const rows = await findSession(id)
      const calls = rows
        .filter((e) => e.type === 'assistant/message')
        .flatMap((e) => e.data.message.content)
        .filter((c) => c.type === 'tool-call' && c.name === 'grove')
      const results = calls.map((c) => {
        const e = rows.find(
          (e) => e.type === 'tool/result' && e.data.message.source.callId === c.id,
        )
        return JSON.parse(e.data.message.content[0].text)
      })
      const catalog = results.find((r) => r.workspace)
      assert.ok(catalog?.workspace.id)
      assert.equal(catalog.sessions.filter((s) => s.active).length, 1)
      const current = catalog.sessions.find((s) => s.active)
      assert.equal(current.id, id)
      assert.equal(current.turns, 2)
      assert.ok(current.lastPromptAt > 0)
      const page = results.find((r) => r.sessions?.[0]?.parts)?.sessions[0]
      const prompt = rows.find((e) => e.type === 'user/message' && e.data.source.kind === 'user')
      assert.equal(page.returned, 1)
      assert.equal(page.parts[0].role, 'user')
      assert.equal(page.source.first, prompt.seq)
      assert.equal(page.source.last, prompt.seq)
      assert.equal(page.source.session, id)
      console.log(
        'Native grove tool: model selected active session, stored tool results match turn, prompt and page bounds',
      )
      return
    }
    for (const [i, name] of names.entries()) {
      await card('演示').click()
      await continueChat(
        p,
        i
          ? '演示项目 Birch 中金额按分存储。只回复「已记录实验乙」即可，不要调用工具。'
          : '演示项目 Birch 中导出函数使用 camelCase 命名。只回复「已记录实验甲」即可，不要调用工具。',
      )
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
            (await findSession(id)).filter((e) =>
              ['user/message', 'assistant/message'].includes(e.type),
            ).length,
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
    assert.equal(material.match(/#\d+ user\]/g)?.length, 4)
    assert.doesNotMatch(
      material,
      /<system-reminder>|skill-catalog|runtime-context|The user changed the approval policy/,
    )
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
    for (const id of ids) {
      const visible = (await findSession(id)).filter(
        (e) =>
          (e.type === 'user/message' && e.data.source?.kind === 'user') ||
          (e.type === 'assistant/message' &&
            e.data.message?.content?.some((b) => b.type === 'text' || b.type === 'tool-call')) ||
          e.type === 'tool/result',
      )
      const source = sources.find((s) => s.session === id)
      assert.equal(source.first, visible[0].seq)
      assert.equal(source.last, visible.at(-1).seq)
    }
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
  assert.match(
    await readFile(await download.path(), 'utf8'),
    /## 目录[\s\S]*模块 27[\s\S]*<details>/,
  )
  await click('管理')
  const originalGraph = query('export')
  await click('补全分组和标签')
  await modal.getByText('预览分组和标签').waitFor()
  assert.equal(await modal.locator('.gv-suggestion').count(), 29)
  await modal.locator('.gv-suggestion input').first().uncheck()
  assert.deepEqual(query('export'), originalGraph)
  await click('确认补全')
  await modal.waitFor({ state: 'hidden' })
  const filled = query('export')
  assert.equal(filled.nodes.filter((n) => n.tags?.length).length, 28)
  assert.deepEqual(filled.nodes[0], originalGraph.nodes[0])
  assert.equal(filled.nodes[1].group, '公共')
  await click('历史与撤销')
  await modal.locator('input[type=radio]').first().check()
  await click('恢复所选版本')
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(query('export').nodes, originalGraph.nodes)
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
  console.log(
    '28-node UI preview, Markdown, group/tag, subtree, cascade, undo and stale draft copy OK',
  )
}
