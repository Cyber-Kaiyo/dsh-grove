#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const argv = process.argv.slice(2)
const command = argv.shift() || 'help'
const args = {}
for (let i = 0; i < argv.length; i++) {
  const item = argv[i]
  if (item.startsWith('--')) args[item.slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i]
}
function need(name) { if (!args[name]) throw Error(`缺少 --${name}`); return args[name] }
function parse(text) {
  const value = text.trim()
  if (value.startsWith('{')) return JSON.parse(value)
  const block = value.match(/```json\s*([\s\S]*?)```/i)
  if (block) return JSON.parse(block[1])
  throw Error('输入不是 Grove JSON 或包含 JSON 代码块的 Markdown')
}
function validate(graph) {
  const issues = [], nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const ids = new Set()
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || ids.has(node.id) || !['skill','note','task','snapshot','result'].includes(node.kind)) issues.push(`无效节点：${node?.id ?? 'unknown'}`)
    ids.add(node?.id)
  }
  for (const node of nodes) for (const edge of node.parents ?? []) if (!ids.has(edge.from)) issues.push(`坏连线：${node.id} -> ${edge.from}`)
  if (!Number.isSafeInteger(graph?.rev) || graph.rev < 0) issues.push('rev 无效')
  return issues
}
function open() {
  const db = new DatabaseSync(need('db'))
  db.exec('CREATE TABLE IF NOT EXISTS grove_v1 (project TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL) STRICT;')
  return db
}
function read(db) {
  const row = db.prepare('SELECT rev,data FROM grove_v1 WHERE project=?').get(need('project'))
  if (!row) return { rev: 0, nodes: [] }
  return JSON.parse(String(row.data))
}
function write(db, graph) {
  const project = need('project'), row = db.prepare('SELECT rev FROM grove_v1 WHERE project=?').get(project)
  const next = Number(row?.rev ?? 0) + 1
  const data = JSON.stringify({ ...graph, rev: next })
  if (Buffer.byteLength(data) > 16 * 1024 * 1024) throw Error('图超过 16 MiB')
  db.prepare('INSERT INTO grove_v1(project,rev,data) VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET rev=excluded.rev,data=excluded.data').run(project, next, data)
  return next
}
function out(graph, format) {
  const json = JSON.stringify(graph, null, 2)
  return format === 'markdown' ? `---\nname: grove-graph\ndescription: Grove knowledge graph export\nformat: grove-graph-v1\n---\n\n# Grove graph export\n\n\`\`\`json\n${json}\n\`\`\`\n` : json + '\n'
}
try {
  if (command === 'help') { console.log('grove validate|export|import --db FILE --project PATH [--input FILE] [--format json|markdown] [--dry-run]'); process.exit(0) }
  const db = open(), graph = read(db)
  if (command === 'validate') { const issues = validate(graph); console.log(JSON.stringify({ valid: issues.length === 0, issues, rev: graph.rev, nodes: graph.nodes.length }, null, 2)); process.exitCode = issues.length ? 1 : 0 }
  else if (command === 'export') { const value = out(graph, args.format || 'json'); if (args.output) writeFileSync(args.output, value); else process.stdout.write(value) }
  else if (command === 'import') {
    const input = readFileSync(resolve(need('input')), 'utf8'), incoming = parse(input), issues = validate(incoming)
    if (issues.length) throw Error(`导入校验失败：${issues.join('；')}`)
    if (args['dry-run']) { console.log(JSON.stringify({ valid: true, nodes: incoming.nodes.length, dryRun: true }, null, 2)); process.exit(0) }
    const backup = `${need('db')}.before-import-${Date.now()}.bak`; copyFileSync(need('db'), backup); console.error(`backup: ${backup}`)
    console.log(JSON.stringify({ written: true, rev: write(db, incoming), nodes: incoming.nodes.length }, null, 2))
  } else throw Error(`未知命令：${command}`)
  db.close()
} catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
