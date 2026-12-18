import { web } from './web.mjs'
if (process.env.GROVE_LIVE !== '1') throw Error('Set GROVE_LIVE=1 to run this test')
await web(async (page) => {
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  await button('继续')
    .click({ timeout: 1200 })
    .catch(() => {})
  await button('Grove · 知识树').click()
  await page.locator('[data-node="已确认的项目知识"]').click()
  await button('预览并开始对话').click()
  await page
    .getByPlaceholder(/继续提问/)
    .fill(
      '请调用 grove 工具，使用 action=export、format=json，读取当前项目知识图。不要调用其他工具。收到工具结果后只输出 GROVE_TOOL_OK 和图中的节点数量。',
    )
  await button('发送并打开').click()
  await page.locator('.gv').waitFor({ state: 'hidden' })
  await page.waitForFunction(
    () => document.body.innerText.split('GROVE_TOOL_OK').length > 2,
    {},
    { timeout: 90000 },
  )
  const text = await page.locator('body').innerText()
  if (!/GROVE_TOOL_OK[^0-9]{0,24}9\b/.test(text.split('GROVE_TOOL_OK').slice(1).join('GROVE_TOOL_OK')))
    throw Error('Model did not report the expected nine nodes')
  console.log('Model reported nine nodes')
})
