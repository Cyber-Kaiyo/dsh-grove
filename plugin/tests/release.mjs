// Exercise a packaged build in a separate DSH home. No API key is needed.
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { redact } from './web.mjs'
const home = await mkdtemp(join(tmpdir(), 'grove-package-'))
const env = { ...process.env, DSH_HOME: home }
const root = process.argv[2] ?? '/tmp/check-grove'
let server, browser
try {
  const gitSource = root.startsWith('git+')
  if (gitSource)
    execFileSync('dsh', ['plugin', '--profile', 'web', 'add', root], {
      env,
      stdio: 'inherit',
      timeout: 120000,
    })
  else execFileSync(join(root, 'install.sh'), { env, stdio: 'inherit' })
  const dest = join(home, 'profiles/web/node_modules/dsh-grove', gitSource ? 'plugin/dist' : 'dist')
  for (const name of await readdir('dist')) {
    const hash = async (path) =>
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
    assert.equal(
      await hash(join(dest, name)),
      await hash(join('dist', name)),
      'installed ' + name + ' is stale',
    )
  }
  // Supply a catalog so the DSH onboarding modal is dismissed, without an external model call.
  const patch = join(home, 'offline.yml')
  const route = {
    api: 'openai-completions',
    apiKeyEnv: 'GROVE_OFFLINE',
    baseURL: 'http://127.0.0.1:1/v1',
    models: [{ id: 'offline' }],
  }
  await writeFile(
    patch,
    JSON.stringify([
      { id: 'llm-pi-ai', config: { providers: { fixture: route } } },
      { id: 'agent-default-model', config: { provider: 'fixture', model: 'offline' } },
    ]),
  )
  env.GROVE_OFFLINE = 'offline-test'
  server = spawn('dsh', ['web', '--patch', patch, '--port', '0', '--no-open'], {
    env,
    cwd: '/projects/example',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const url = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(Error('DSH startup timed out')), 25000)
    const onData = (data) => {
      output += data.toString()
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+/)
      if (url) {
        clearTimeout(timer)
        resolve(url[0])
      }
    }
    server.stdout.on('data', onData)
    server.stderr.on('data', onData)
    server.once('exit', () => {
      clearTimeout(timer)
      reject(Error('DSH startup failed ' + redact(output).slice(-350)))
    })
  })
  browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const p = await browser.newPage({ locale: 'zh-CN' })
  await p.goto(url)
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  await button('继续')
    .click({ timeout: 5000 })
    .catch(() => {})
  await button('Grove · 知识树').click({ timeout: 8000 })
  await p.locator('.gv-project').waitFor({ timeout: 8000 })
  await p.waitForFunction(() => !document.body.innerText.includes('正在读取工作区'))
  assert.equal(await p.locator('.gv [role=alert]').count(), 0)
  assert.equal(await p.locator('.gv').evaluate((el) => getComputedStyle(el).display), 'flex')
  console.log('Clean DSH Web loaded the installed client and host')
} catch (e) {
  console.error(redact(e.message))
  process.exitCode = 1
} finally {
  await browser?.close()
  if (server && server.exitCode === null && server.signalCode === null) {
    const closing = once(server, 'exit')
    server.kill('SIGTERM')
    await closing
  }
  await rm(home, { recursive: true, force: true })
}
