import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function localModel() {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { messages, tools } = JSON.parse(body)
    const prompt = messages
      .filter((m) => m.role === 'user')
      .map((m) => JSON.stringify(m.content))
      .join('')
    const tool = messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_grove')
    const offered = tools?.some((t) => t.function.name === 'grove')
    const read = !!offered && prompt.includes('等待我的下一条消息') && !tool
    calls.push({ read, tool, offered, prompt })
    const delta = read
      ? {
          tool_calls: [
            {
              id: 'call_grove',
              index: 0,
              type: 'function',
              function: {
                name: 'grove',
                arguments: JSON.stringify({ action: 'context', nodeId: 'demo' }),
              },
            },
          ],
        }
      : { content: tool ? 'GROVE_CONTEXT_TEST' : '测试' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [data, reason] of [
      [delta, null],
      [{}, read ? 'tool_calls' : 'stop'],
    ]) {
      res.write(
        `data: ${JSON.stringify({
          id: 'test',
          model: 'offline',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: data, finish_reason: reason }],
        })}\n\n`,
      )
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, calls, url: `http://127.0.0.1:${server.address().port}/v1` }
}

async function checkGrid(page) {
  const result = await page.locator('.gv-grid').evaluate((grid) => {
    const { width, height } = grid
    const data = grid.getContext('2d').getImageData(0, 0, width, height).data
    const counts = Array(12).fill(0)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (data[i + 3] > 64 && data[i + 1] > data[i])
          counts[Math.floor((3 * y) / height) * 4 + Math.floor((4 * x) / width)]++
      }
    return { counts, width, height }
  })
  assert.ok(
    result.counts.every((count) => count > 0),
    JSON.stringify(result),
  )
  assert.ok(Math.min(...result.counts) >= Math.max(...result.counts) * 0.45)
}

export async function canvasChecks(page, query, home, model) {
  const root = page.locator('.gv')
  const click = (name) => root.getByRole('button', { name, exact: true }).click()
  const card = (name) => root.locator(`[data-node="${name}"]`)
  const drag = async (target, dx, dy) => {
    const { x, y, width, height } = await target.boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 5 })
    await page.mouse.up()
  }
  const file = join(home, 'canvas.json')
  await writeFile(
    file,
    JSON.stringify({
      nodes: [
        { id: 'demo', x: 0, y: 0 },
        { id: 'two', title: '协议', text: '协议正文', x: 264, y: 0 },
        { id: 'sink', title: '汇总', text: '第三个节点', x: 132, y: 180, parents: ['two', 'demo'] },
      ],
    }),
  )
  query('import', '--input', file, '--rev', '1')
  await root.getByTitle('刷新画布与文件状态').click()
  await card('协议').waitFor()
  const inspector = root.locator('.gv-inspector')
  const width = (await inspector.boundingBox()).width
  await drag(root.locator('.gv-divider'), -64, 0)
  assert.equal((await inspector.boundingBox()).width, width + 64)
  await click('收起详情栏')
  assert.equal(await inspector.count(), 0)
  await click('展开详情栏')
  assert.equal((await inspector.boundingBox()).width, width + 64)
  await root.locator('.gv-divider').dblclick()
  await root.getByTitle('适应画布').click()
  await root.getByTitle('还原比例').click()
  await click('移动画布')
  const demo = card('演示')
  const old = await demo.boundingBox()
  await drag(demo, 40, 10)
  assert.equal((await demo.boundingBox()).x, old.x + 40)
  assert.equal(query('export').rev, 2)
  await click('移动节点')
  const first = await demo.boundingBox()
  const second = await card('协议').boundingBox()
  await page.mouse.move(first.x - 12, first.y - 12)
  await page.mouse.down()
  await page.mouse.move(second.x + second.width + 10, second.y + second.height + 10, { steps: 4 })
  await page.mouse.up()
  assert.equal(await root.locator('.marked').count(), 2)
  const wire = root.locator('.gv-wires path').first()
  const beforeWire = await wire.getAttribute('d')
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let blocked = false
  await page.route('**/api/grove/graph*', async (route) => {
    if (!blocked && route.request().postDataJSON()?.payload?.action?.type === 'move') {
      blocked = true
      await gate
    }
    await route.continue()
  })
  try {
    await drag(demo, 42, 24)
    await page.waitForTimeout(120)
    assert.equal(blocked, true)
    assert.equal((await demo.boundingBox()).x, first.x + 42)
    assert.equal((await card('协议').boundingBox()).y, second.y + 24)
    assert.notEqual(await wire.getAttribute('d'), beforeWire)
    await drag(demo, 18, 11)
    assert.equal((await demo.boundingBox()).x, first.x + 60)
  } finally {
    release()
  }
  await root.locator('.gv-top button.primary:enabled').waitFor()
  const after = query('export')
  assert.deepEqual(
    after.nodes.map((n) => [n.x, n.y]),
    [
      [60, 35],
      [324, 35],
      [132, 180],
    ],
  )
  assert.equal((await demo.boundingBox()).x, first.x + 60)
  assert.equal(after.rev, 4)
  await root.getByTitle('适应画布').click()
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const deltaY of [123, 163, 100, 37, 1050, -248, -480, -790, -420]) {
      await root
        .locator('.gv-canvas')
        .dispatchEvent('wheel', { deltaY, clientX: 640, clientY: 400 })
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      )
      await checkGrid(page)
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await root.getByTitle('适应画布').click()
  await page.screenshot({ path: '/tmp/grove-desktop.png', animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  const closeDrawer = page.getByRole('button', { name: '收起侧边栏', exact: true }).first()
  await closeDrawer.waitFor({ state: 'hidden' })
  await root.getByTitle('适应画布').click()
  await checkGrid(page)
  await page.screenshot({ path: '/tmp/grove-mobile.png', animations: 'disabled' })
  await page.setViewportSize({ width: 1536, height: 960 })
  await root.getByTitle('适应画布').click()
  console.log(
    'Canvas: pan, marquee, delayed drops, durable positions, sidebar and light/dark dots OK',
  )
  await click('开启对话：演示')
  await root.waitFor({ state: 'hidden' })
  try {
    await page.getByText('GROVE_CONTEXT_TEST', { exact: true }).first().waitFor({ timeout: 15000 })
  } finally {
    console.log(
      'Local model requests:',
      model.calls.map(({ read, offered, tool }) => ({ read, offered, result: !!tool })),
    )
  }
  assert.equal(model.calls.filter((c) => c.read).length, 1)
  const initial = model.calls.find((c) => c.read)
  assert.ok(initial.offered)
  assert.match(initial.prompt, /demo/)
  assert.doesNotMatch(initial.prompt, /已保存/)
  assert.match(JSON.stringify(model.calls.find((c) => c.tool)?.tool), /已保存/)
  assert.deepEqual(
    query('export').nodes.map((n) => n.runs.length),
    [1, 0, 0],
  )
  console.log(
    'New DSH session invoked Grove context once with the clicked node and persisted the link',
  )
}
