import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { validPath, type Workspace } from './graph.ts'
import type { Store } from './store.ts'

// Only the workspace-bound Agent can request path I/O, never a web RPC payload.
async function localFile(ws: Workspace, path: string) {
  validPath(path)
  if (
    /[\\:\0-\x1f]/.test(path) ||
    path.split('/').some((part) => part.startsWith('.')) ||
    !/\.(json|md)$/i.test(path)
  )
    throw Error('请提供工作区中的非隐藏 .json 或 .md 文件')
  const root = await realpath(ws.path)
  const file = resolve(root, path)
  if ((await realpath(dirname(file))) !== dirname(file)) throw Error('文档目录不能是符号链接')
  return file
}

export async function readDocument(ws: Workspace, path: string, signal: AbortSignal) {
  const file = await localFile(ws, path)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > 60 * 1024 * 1024) throw Error('只接受不超过 60 MiB 的普通文件')
  const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const current = await input.stat()
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size)
      throw Error('导入文件已变化，请重新预览')
    const data = await input.readFile({ signal })
    return {
      document: new TextDecoder('utf-8', { fatal: true }).decode(data),
      documentHash: createHash('sha256').update(data).digest('hex'),
    }
  } finally {
    await input.close()
  }
}

export async function exportDocument(
  store: Store,
  ws: Workspace,
  outputPath: string,
  format: 'json' | 'markdown' | undefined,
  options: { dryRun?: boolean; rev?: number },
  signal: AbortSignal,
) {
  const path = await localFile(ws, outputPath)
  const expected = /\.md$/i.test(path) ? 'markdown' : 'json'
  if (format !== undefined && format !== expected) throw Error('format 与导出文件扩展名不一致')
  const { rev, document } = store.export(ws, expected)
  const preview = { outputPath, format: expected, rev, bytes: Buffer.byteLength(document) }
  if (options.dryRun !== false) return { ...preview, written: false }
  if (options.rev !== rev) throw Error('导出需要当前图的预览 rev')
  signal.throwIfAborted()
  const out = await open(path, 'wx', 0o600)
  try {
    await out.writeFile(document)
  } finally {
    await out.close()
  }
  return { ...preview, written: true }
}
