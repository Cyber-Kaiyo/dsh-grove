// Exercise a packaged build in a separate DSH home. No API key is needed.
import { mkdtemp, mkdir, realpath, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { redact } from './web.mjs'
import { localModel } from './canvas-browser.mjs'
const home = await realpath(await mkdtemp(join(tmpdir(), 'grove-package-')))
const env = { ...process.env, DSH_HOME: home }
delete env.DSH_PROFILE_DIR
const documentsDirectory = join(home, 'Documents')
const project =
  process.platform === 'darwin'
    ? join(documentsDirectory, 'deepseek-harness', 'default-workspace')
    : '/projects/example'
const root = process.argv[2] ?? '/tmp/check-grove'
let server, browser, model
try {
  if (process.platform === 'darwin') await mkdir(project, { recursive: true })
  const gitSource = root.startsWith('git+')
  const linked = root === '--linked'
  if (linked)
    execFileSync('dsh', ['plugin', '--profile', 'web', 'add', `link:${resolve('.')}`], {
      env,
      stdio: 'inherit',
    })
  else if (gitSource)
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
  const cli = join(home, 'profiles/web/node_modules/.bin/grove')
  const query = (...args) =>
    JSON.parse(execFileSync(cli, [...args, '--project', project], { env, encoding: 'utf8' }))
  const file = join(home, 'demo.json')
  await writeFile(file, JSON.stringify({ nodes: [{ id: 'demo', title: '演示', text: '已保存' }] }))
  assert.equal(query('import', '--input', file, '--dry-run').added, 1)
  assert.equal(query('import', '--input', file, '--rev', '0').rev, 1)
  assert.equal(query('export').nodes[0].id, 'demo')
  console.log('Installed CLI import, preview and export OK')
  // Supply a catalog so the DSH onboarding modal is dismissed, without an external model call.
  const patch = join(home, 'offline.yml')
  const workspace = { id: 'workspace-controller', config: { documentsDirectory } }
  if (process.env.GROVE_CANVAS === '1' && process.env.GROVE_LIVE !== '1') model = await localModel()
  const route = {
    api: 'openai-completions',
    apiKeyEnv: 'GROVE_OFFLINE',
    baseURL: model?.url ?? 'http://127.0.0.1:1/v1',
    models: [{ id: 'offline' }],
  }
  await writeFile(
    patch,
    JSON.stringify([
      workspace,
      { id: 'llm-pi-ai', config: { providers: { fixture: route } } },
      { id: 'agent-default-model', config: { provider: 'fixture', model: 'offline' } },
    ]),
  )
  env.GROVE_OFFLINE = 'offline-test'
  if (process.env.GROVE_LIVE === '1') {
    const { readFileSync } = await import('node:fs')
    const cfg = {}
    for (const line of readFileSync(0, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(base_url|key|model_name)\s*=\s*(.*?)\s*$/)
      if (m) cfg[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
    if (!cfg.key || !cfg.model_name || !cfg.base_url) throw Error('Missing test credentials')
    const url = new URL(cfg.base_url)
    if (url.protocol !== 'https:') throw Error('HTTPS required')
    if (url.pathname === '/') url.pathname = '/v1'
    const model = cfg.model_name
    env.GROVE_MODEL_KEY = cfg.key
    await writeFile(
      patch,
      JSON.stringify([
        workspace,
        {
          id: 'llm-pi-ai',
          config: {
            providers: {
              grove: {
                api: 'openai-completions',
                apiKeyEnv: 'GROVE_MODEL_KEY',
                baseURL: url.href.replace(/\/$/, ''),
                models: [{ id: model, contextWindow: 131072, maxTokens: 8192 }],
                compat: { thinkingFormat: 'deepseek' },
              },
            },
          },
        },
        { id: 'agent-default-model', config: { provider: 'grove', model } },
      ]),
    )
  }
  server = spawn('dsh', ['web', '--patch', patch, '--port', '0', '--no-open'], {
    env,
    cwd: project,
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
    executablePath:
      process.platform === 'darwin'
        ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        : '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const p = await browser.newPage({ locale: 'zh-CN' })
  p.setDefaultTimeout(9000)
  p.on('pageerror', (e) => console.error(redact(e.message)))
  await p.setViewportSize({ width: 1536, height: 960 })
  await p.goto(url)
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  await button('继续')
    .click({ timeout: 5000 })
    .catch(() => {})
  if (!model && process.env.GROVE_BATCH !== '1' && process.env.GROVE_LIVE !== '1') {
    await button('Grove · 知识树').click({ timeout: 8000 })
    await p.locator('.gv-project').waitFor({ timeout: 8000 })
    await p.waitForFunction(() => !document.body.innerText.includes('正在读取工作区'))
    assert.equal(await p.locator('.gv [role=alert]').count(), 0)
    assert.equal(await p.locator('.gv').evaluate((el) => getComputedStyle(el).display), 'flex')
    console.log('Clean DSH Web loaded the installed client and host')
  } else {
    try {
      await (
        await import('./batch-browser.mjs')
      ).exercise(p, query, home, process.env.GROVE_LIVE === '1', project, model)
    } catch (e) {
      await p.screenshot({ path: '/tmp/grove-check.png' })
      console.log(
        redact(
          await p
            .locator('body')
            .innerText()
            .catch(() => ''),
        ).slice(-400),
      )
      throw e
    }
  }
} catch (e) {
  console.error(redact(e.message))
  process.exitCode = 1
} finally {
  model?.server.close()
  await browser?.close()
  if (server && server.exitCode === null && server.signalCode === null) {
    const closing = once(server, 'exit')
    server.kill('SIGTERM')
    await closing
  }
  await rm(home, { recursive: true, force: true })
}
