import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import net from 'node:net'

export async function continueChat(page, text) {
  await page.locator('.gv-info').getByRole('button', { name: '开启对话', exact: true }).click()
  await page.locator('.gv').waitFor({ state: 'hidden' })
  const composer = page.locator('[data-composer-input][contenteditable=true]').first()
  await composer.fill(text)
  await composer.press('Enter')
}

export const redact = (s) =>
  s.replace(/https?:\/\/\S+/g, '[url]').replace(/[a-zA-Z0-9_\-]{36,}/g, '[id]')
export async function web(run) {
  const url = readFileSync('/tmp/grove-web.log', 'utf8').match(
    /http:\/\/127\.0\.0\.1:17465\/\?[^\s]+/,
  )?.[0]
  if (!url) throw Error('Run dev.sh start first')
  // Match the exposed loopback origin in a browser running inside the container.
  const host = Object.values(networkInterfaces())
    .flat()
    .find((a) => a.family === 'IPv4' && !a.internal).address
  const proxy = net.createServer((s) => {
    const upstream = net.connect(17465, host)
    s.pipe(upstream).pipe(s)
    s.on('error', () => upstream.destroy())
    upstream.on('error', () => s.destroy())
  })
  await new Promise((r, j) => proxy.on('error', j).listen(17465, '127.0.0.1', r))
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({
    viewport: { width: 1536, height: 960 },
    locale: 'zh-CN',
    acceptDownloads: true,
  })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => console.log('Browser error', redact(e.message).slice(0, 300)))
  page.on('console', (c) => {
    if (c.type() === 'error') console.log('Console', redact(c.text()).slice(0, 220))
  })
  try {
    await page.goto(url)
    await page
      .getByText('Grove · 知识树', { exact: true })
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => {})
    await run(page)
  } catch (e) {
    console.error(redact(e.message).slice(0, 700))
    process.exitCode = 1
  } finally {
    await page.screenshot({ path: '/tmp/grove-screen.png' }).catch(() => {})
    await browser.close()
    proxy.close()
  }
}
