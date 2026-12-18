// Read the existing demo graph in the real DSH UI, with no model calls.
import assert from 'node:assert/strict'
import { web } from './web.mjs'
import { readFile, writeFile } from 'node:fs/promises'
await web(async (page) => {
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const card = (title) => page.locator(`[data-node="${title}"]`)
  await button('继续')
    .click({ timeout: 1200 })
    .catch(() => {})
  await button('Grove · 知识树').click()
  await card('已确认的项目知识').click()
  const panel = page.locator('.gv')
  assert.equal(await panel.evaluate((el) => getComputedStyle(el).display), 'flex')
  assert.ok((await card('已确认的项目知识').boundingBox()).width > 110)
  if (process.env.GROVE_CHILD === '1') {
    await button('批量提炼').click()
    const dialog = page.locator('.gv-modal')
    const child = dialog.locator('.gv-sessions label').filter({ hasText: '子代理 ·' }).first()
    await child.locator('input[type=checkbox]').check()
    await button('预览材料 (1)').click()
    await dialog.locator('pre').waitFor()
    const material = await dialog.locator('pre').innerText()
    assert.match(material, /#\d+ assistant\]/)
    assert.match(material, /#\d+ tools\]/)
    assert.doesNotMatch(material, /#\d+ user\]|<system-reminder>|skill-catalog/)
    await button('取消').click()
    console.log('Stored demo child: selection, visible answer, tools, no false user messages OK')
  }
  await button('套用已有 Skill').click()
  await page.locator('.gv-choose', { hasText: 'review-brief' }).click()
  assert.equal(await page.locator('.gv-edge').count(), 2)
  await button('取消').click()
  if (process.env.GROVE_CHECK_FILE === '1') {
    const file = '/projects/example/src/cart.ts'
    const original = await readFile(file, 'utf8')
    const test = original + '\n// file refresh check\n'
    assert.match(original, /export const line_total/)
    try {
      await writeFile(file, test)
      await page.getByTitle('刷新画布与文件状态').click()
      await card('审阅报告').locator('.gv-alert').waitFor()
      assert.equal(await card('收据结论').locator('.gv-alert').count(), 0)
      assert.equal(await card('购物车结论').locator('.gv-alert').count(), 1)
      console.log('Only the changed branch and its report were marked stale')
    } finally {
      if ((await readFile(file, 'utf8')) === test) await writeFile(file, original)
    }
    await page.getByTitle('刷新画布与文件状态').click()
    await card('审阅报告').locator('.gv-alert').waitFor({ state: 'detached' })
  }
  await card('审阅报告').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('下载成果 Markdown').click(),
  ])
  const content = await readFile(await download.path(), 'utf8')
  assert.match(content, /cart\.ts/)
  assert.match(content, /receipt\.ts/)
  await writeFile('/tmp/grove-report.md', content)
  await page.mouse.move(80, 80)
  await page.screenshot({ path: '/tmp/grove-review.png' })
  await card('已确认的项目知识').click()
  await page.locator('.gv-session .gv-list').first().click()
  await page.getByText('知识树', { exact: true }).first().click()
  await button('保存当前会话知识').waitFor()
  assert.equal(await page.locator('.gv-tab').evaluate((el) => getComputedStyle(el).display), 'flex')
  await button('保存当前会话知识').click()
  await page.getByLabel('选取回复').locator('option').nth(1).waitFor({ state: 'attached' })
  await page.getByLabel('选取回复').selectOption({ index: 1 })
  assert.ok((await page.getByPlaceholder('写下指令、知识或阶段成果').inputValue()).length > 0)
  await button('取消').click()
  console.log('Sidebar, session tab, skill shortcut, report download and saved history OK')
})
