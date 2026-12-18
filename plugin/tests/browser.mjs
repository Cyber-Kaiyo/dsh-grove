import { web, redact } from './web.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const real = process.env.GROVE_LIVE === '1'
await web(async (p) => {
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  await button('继续')
    .click({ timeout: 1200 })
    .catch(() => {})
  const grove = async () => {
    await button('Grove · 知识树').click()
    await p
      .locator('.gv-project select option', { hasText: 'example' })
      .first()
      .waitFor({ state: 'attached' })
    await p.locator('.gv-top button.primary:enabled').waitFor()
  }
  await grove()
  const root = p.locator('.gv')
  if (
    !(await root
      .locator('.gv-project select')
      .evaluate((n) => n.selectedOptions[0].textContent === 'example'))
  )
    throw Error('Select the example workspace first')
  const card = (title) => root.locator(`[data-node="${title}"]`)
  const save = async () => {
    await button('确认保存').click()
    await p.locator('.gv-modal').waitFor({ state: 'detached' })
    assert.equal(await root.locator('[role=alert]').count(), 0)
  }
  const fill = async (title, body, path) => {
    await p.getByPlaceholder('给节点起个名字').fill(title)
    if (body) await p.getByPlaceholder('写下指令、知识或阶段成果').fill(body)
    if (path) await p.getByPlaceholder(/每行一个/).fill(path)
    await save()
    await card(title).waitFor()
  }
  const link = async (title) => {
    const select = p.getByLabel('添加上游')
    const option = select.locator('option', { hasText: title }).first()
    await select.selectOption(await option.getAttribute('value'))
  }
  const run = async (text = '') => {
    await button('预览并开始对话').click()
    if (text) await p.getByPlaceholder(/继续提问/).fill(text)
    const submitted = await p.locator('.gv-modal pre').innerText()
    await button('发送并打开').click()
    try {
      await root.waitFor({ state: 'hidden', timeout: 14000 })
    } catch {
      throw Error('未打开会话 ' + redact(await root.innerText()).slice(-220))
    }
    console.log('DSH admitted a prompt of', submitted.length, 'characters')
  }
  const setup = '书店项目规范',
    base = '已确认的项目知识',
    cart = '购物车模块',
    receipt = '收据模块',
    report = '生成审阅报告'
  if (!(await card(setup).count())) {
    await button('新建节点').click()
    await fill(setup, '示例项目代号 Birch。用中文回答，不要改动任何文件。', 'README.md')
  }
  await card(setup).click()
  assert.ok((await card(setup).boundingBox()).width > 70)
  await root.getByTitle('导出 Skill').click()
  const [download] = await Promise.all([p.waitForEvent('download'), button('仅此节点').click()])
  assert.match(readFileSync(await download.path(), 'utf8'), /Birch/)
  console.log('Workspace, graph and skill download OK')
  if (!real) return
  const hasSession = async (title) => {
    await card(title).click()
    await root.locator('.gv-info h2', { hasText: title }).waitFor()
    return await root.locator('.gv-session').count()
  }
  if (!(await hasSession(setup))) {
    await run(
      '请用文件工具阅读 README.md，概括计价方式和两个代码风格约定，保留项目代号。只写一段不超过 100 字的项目知识。',
    )
    await grove()
  }
  const capture = async (source, title, expected, kind = '快照') => {
    if (await card(title).count()) return
    await card(source).click()
    await root.locator('.gv-info h2', { hasText: source }).waitFor()
    for (let i = 0; i < 40; i++) {
      await button('存快照').click()
      await p.locator('.gv-modal').waitFor()
      if (kind !== '快照') await button(kind).click()
      const opt = p.getByLabel('选取回复').locator('option').nth(1)
      if (
        await opt.waitFor({ state: 'attached', timeout: 1800 }).then(
          () => true,
          () => false,
        )
      ) {
        await p.getByLabel('选取回复').selectOption({ index: 1 })
        const reply = await p.getByPlaceholder('写下指令、知识或阶段成果').inputValue()
        console.log(source, 'reply:', redact(reply).slice(0, 320))
        if (expected.test(reply)) {
          await fill(title)
          return
        }
      }
      await button('取消').click()
      await p.waitForTimeout(1800)
      if (
        i === 4 &&
        !(await root
          .locator('.gv-info .gv-session button.gv-list')
          .first()
          .innerText()
          .then((s) => s.includes('运行中')))
      ) {
        await root.locator('.gv-info .gv-session button.gv-list').first().click()
        await p.waitForTimeout(900)
        console.log(redact(await p.locator('body').innerText()).slice(-650))
        throw Error('No usable text in the latest reply')
      }
    }
    throw Error('Agent still running')
  }
  await capture(setup, base, /camelCase|驼峰/i)
  for (const [title, file] of [
    [cart, 'cart'],
    [receipt, 'receipt'],
  ]) {
    if (!(await card(title).count())) {
      await card(base).click()
      await button('新分支').click()
      await fill(
        title,
        `只用文件工具读取 src/${file}.ts，按已知的约定给出一条风格建议。写出文件名、原函数名和建议。请在 90 字内回复。`,
        `src/${file}.ts`,
      )
    }
    if (!(await hasSession(title))) {
      await run()
      await grove()
    }
  }
  await capture(cart, '购物车结论', /line_total|lineTotal/, '成果')
  await capture(receipt, '收据结论', /receiptLabel/, '成果')
  if (!(await card('review-brief').count())) {
    await p.locator('.gv input[accept=".md,text/markdown"]').setInputFiles('/projects/example/SKILL.md')
    await save()
  }
  if (!(await card(report).count())) {
    await card('购物车结论').click()
    await button('新分支').click()
    await link('收据结论')
    await link('review-brief')
    await fill(report, '按照报告 Skill 汇总两份结论。标题用 Birch，写出两个 .ts 文件名。')
  }
  if (!(await hasSession(report))) {
    await run()
    await grove()
  }
  await capture(report, '审阅报告', /cart\.ts[\s\S]*receipt\.ts|receipt\.ts[\s\S]*cart\.ts/i, '成果')
  await card('审阅报告').click()
  await button('预览并开始对话').click()
  const result = await root.locator('pre').innerText()
  assert.equal(result.match(/示例项目代号 Birch/g)?.length, 1)
  assert.doesNotMatch(result, /只用文件工具读取/)
  await button('取消').click()
  await p.locator('[title="自动排列"]').click()
  await p.waitForTimeout(500)
  console.log('Parallel branches, skill reuse, merged report OK')
})
