// Create a consistent copy of the knowledge graph even while WAL is active.
import { DatabaseSync, backup } from 'node:sqlite'
import { chmodSync } from 'node:fs'
const path = '/root/.dsh/profiles/web/grove/graph.sqlite'
const out = process.argv[2]
if (!/^\/tmp\/grove-\d+\.sqlite$/.test(out)) throw Error('Invalid backup path')
process.umask(0o077)
const source = new DatabaseSync(path, { readOnly: true })
try {
  await backup(source, out)
  chmodSync(out, 0o600)
} finally {
  source.close()
}
const copy = new DatabaseSync(out, { readOnly: true })
try {
  if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Backup failed')
  const projects = copy.prepare('SELECT count(*) AS n FROM grove_v1').get().n
  console.log(`已校验 ${projects} 个项目的图数据`)
} finally {
  copy.close()
}
