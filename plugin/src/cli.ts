import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import { Store } from './store.ts'
import { checkCapacity, importGraph } from './codec.ts'
import { newGraph } from './graph.ts'
import { lintGraph } from './review.ts'
const help = `grove validate|export|import|patch|read|history|restore|migrate [--project PATH] [--db FILE]
  validate [--input FILE|-]   Check a document or the stored graph
  read [--input FILE|-]       Query with a JSON object (filters, fields, offset, limit)
  export [--format json|markdown] [--output FILE] [--raw] [--backup ID]
  import --input FILE|- [--dry-run] [--rev N] [--layout] [--replace]
  patch --input FILE|- [--dry-run | --rev N]  Preview a patch object or array; --rev commits
  history                     List the last 30 pre-write backups
  restore --backup ID [--dry-run | --rev N]  Preview or restore a backup
  migrate [--dry-run | --rev N]  Suggest or fill missing groups and tags
  Default project: current directory. Default profile: DSH_PROFILE_DIR or DSH_HOME/profiles/web.`
function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      project: { type: 'string' },
      format: { type: 'string' },
      input: { type: 'string' },
      output: { type: 'string' },
      rev: { type: 'string' },
      backup: { type: 'string' },
      raw: { type: 'boolean' },
      layout: { type: 'boolean' },
      replace: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  const [cmd] = positionals
  if (v.help || !cmd || cmd === 'help') {
    console.log(help)
    return
  }
  if (
    positionals.length !== 1 ||
    !['import', 'export', 'validate', 'history', 'restore', 'migrate', 'patch', 'read'].includes(
      cmd,
    )
  )
    throw Error(help)
  if (v.format && !['json', 'markdown', 'md'].includes(v.format))
    throw Error('format: json / markdown')
  const db = resolve(
    v.db ??
      join(
        process.env.DSH_PROFILE_DIR ||
          join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'web'),
        'grove',
        'graph.sqlite',
      ),
  )
  const ws = { id: 'offline', title: '', path: resolve(v.project ?? process.cwd()), sessionIds: [] }
  const input = v.input ? readFileSync(v.input === '-' ? 0 : resolve(v.input), 'utf8') : undefined
  const rev = v.rev !== undefined ? Number(v.rev) : undefined
  const backup = v.backup === undefined ? undefined : Number(v.backup)
  for (const num of [rev, backup])
    if (num !== undefined && (!Number.isSafeInteger(num) || num < 0))
      throw Error('rev 与 backup 必须为非负整数')
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2))
  if (cmd === 'validate' && input !== undefined && !v.db && !v.project) {
    const { graph, ...report } = importGraph(input)
    print({ ...report, nodes: graph.nodes.length })
    if (!report.valid) process.exitCode = 1
    return
  }
  const dry = !!v['dry-run'] || cmd === 'validate' || (cmd === 'patch' && rev === undefined)
  if (['import', 'patch'].includes(cmd) && input === undefined)
    throw Error('请用 --input 提供输入文档')
  if (v['dry-run'] && !['import', 'patch', 'validate', 'restore', 'migrate'].includes(cmd))
    throw Error('当前操作不支持 --dry-run')
  const empty = !existsSync(db)
  if (empty && cmd !== 'import' && !(cmd === 'validate' && input !== undefined))
    throw Error('没有找到图数据库，请检查 --db')
  const writable = ['restore', 'import', 'patch', 'migrate'].includes(cmd) && !dry
  if (empty && writable) {
    const preview = importGraph(input!, newGraph())
    if (!preview.valid) {
      const { graph, ...report } = preview
      print(report)
      process.exitCode = 1
      return
    }
    mkdirSync(dirname(db), { recursive: true, mode: 0o700 })
  }
  const store = new Store(empty && !writable ? ':memory:' : db, !empty && !writable)
  return (async () => {
    try {
      if (cmd === 'read') {
        const query = JSON.parse(input ?? '{}')
        if (!query || Array.isArray(query) || typeof query !== 'object')
          throw Error('查询需要 JSON 对象')
        print(store.project(ws, query))
        return
      }
      if (cmd === 'patch') {
        const patch = JSON.parse(input!)
        const result = store.patch(ws, Array.isArray(patch) ? patch : (patch?.patches ?? [patch]), {
          rev,
          dryRun: dry,
        })
        print(result)
        if (!result.valid) process.exitCode = 1
        return
      }
      const base = store.readValidated(ws)
      if (cmd === 'history') {
        print({ rev: base.graph.rev, history: store.history(ws) })
        return
      }
      if (cmd === 'restore' || cmd === 'migrate') {
        if (!dry && rev === undefined) throw Error(`${cmd} 需要 --dry-run 预览或提供 --rev`)
        print(
          cmd === 'restore'
            ? store.restore(ws, { rev, backup, dryRun: dry })
            : store.migrate(ws, { rev, dryRun: dry }),
        )
        return
      }
      if (cmd === 'export') {
        const document =
          v.raw || backup !== undefined
            ? store.original(ws, backup)
            : store.export(ws, v.format === 'md' || v.format === 'markdown' ? 'markdown' : 'json')
                .document
        if (v.output && v.output !== '-')
          writeFileSync(v.output, document, { mode: 0o600, flag: 'wx' })
        else process.stdout.write(document)
        return
      }
      if (input === undefined) {
        const issues = [...base.issues, ...checkCapacity(base.graph).issues]
        print({
          valid: !issues.length,
          rev: base.graph.rev,
          nodes: base.graph.nodes.length,
          warnings: lintGraph(base.graph),
          issues,
        })
        if (issues.length) process.exitCode = 1
        return
      }
      if ((v.replace || base.graph.rev > 0) && !dry && rev === undefined)
        throw Error('更新已有图或替换整图请提供 --rev 预览版本号')
      const result = store.import(ws, input, {
        dryRun: dry,
        rev: rev ?? base.graph.rev,
        mode: v.replace ? 'replace' : 'merge',
        autoLayout: v.layout,
      })
      print(result)
      if (!result.valid) process.exitCode = 1
    } finally {
      store.close()
    }
  })()
}
try {
  await main()
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode = 1
}
