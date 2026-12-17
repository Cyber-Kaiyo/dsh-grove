import { parse, stringify } from 'yaml'
import { collect, render, type Graph, type Input, type Node } from './graph.ts'
function readHeader(header: string) {
  if (header.length > 16384) throw Error('Skill 元数据过长')
  const info = parse(header, { maxAliasCount: 0, schema: 'core' })
  if (
    !info ||
    typeof info.name !== 'string' ||
    !info.name.trim() ||
    typeof info.description !== 'string' ||
    !info.description.trim()
  )
    throw Error('Skill 必须包含 name 和 description')
  return info as Record<string, unknown> & { name: string; description: string }
}
export function importSkill(md: string): Input {
  const matched = md
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/)
  if (!matched || !matched[2].trim()) throw Error('请选择带 YAML 头部和正文的 SKILL.md')
  const { name, description } = readHeader(matched[1])
  return {
    kind: 'skill',
    title: name,
    text: matched[2].trim(),
    summary: description,
    paths: [],
    parents: [],
    skillHeader: matched[1],
  }
}
export function exportSkill(graph: Graph, node: Node, withParents: boolean) {
  const meta = node.skillHeader ? readHeader(node.skillHeader) : {}
  const name =
    node.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 64)
      .replace(/^-|-$/g, '') || `grove-${node.id.slice(0, 8)}`
  const header = stringify({ ...meta, name, description: (node.summary || node.title).slice(0, 1024) })
  const body = withParents ? render(collect(graph, node.id)) : node.text
  if (!body.trim()) throw Error('节点正文为空，无法单独导出')
  return `---\n${header}---\n\n${body}\n`
}
