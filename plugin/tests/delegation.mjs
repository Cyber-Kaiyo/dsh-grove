import { web, redact } from './web.mjs'
if (process.env.GROVE_LIVE !== '1') throw Error('Set GROVE_LIVE=1 to run the demonstration')
await web(async (p) => {
  const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
  await p
    .getByRole('button', { name: '继续', exact: true })
    .click({ timeout: 1200 })
    .catch(() => {})
  await click('Grove · 知识树')
  await p.locator('[data-node="已确认的项目知识"]').click()
  await click('预览并开始对话')
  await p
    .getByPlaceholder(/继续提问/)
    .fill(
      '本任务验证 DSH 子代理是否可用。调用一次 subagent，委托它只读 README.md，返回项目名称和金额单位。不要自己读取文件，不要修改任何内容。等子代理完成后用一句话汇报，并写上标识 GROVE-DELEGATED。若工具不可用，请说失败。',
    )
  await click('发送并打开')
  await p.locator('.gv').waitFor({ state: 'hidden' })
  await p.waitForFunction(
    () => {
      const txt = document.body.innerText
      return txt.split('GROVE-DELEGATED').length > 2 && txt.includes('分')
    },
    {},
    { timeout: 110000 },
  )
  console.log(redact(await p.locator('body').innerText()).slice(-500))
})
