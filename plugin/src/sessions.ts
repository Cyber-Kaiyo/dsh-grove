import type { Source } from './graph.ts'
export interface EventRow {
  type: string
  seq: number
  time?: number
  data: Record<string, unknown>
}
export type Range = {
  session: string
  first?: number
  last?: number
  firstTurn?: number
  lastTurn?: number
}
export type ConversationPart = {
  seq: number
  turn: number
  role: 'user' | 'assistant' | 'tool'
  text: string
  tools?: string[]
}
export type Selection = {
  source: Source
  parts: ConversationPart[]
  total?: number
  returned?: number
  truncated?: boolean
  nextSeq?: number
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
function clean(value: string) {
  return value
    .replace(/\b(?:Bearer\s+|sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_.-]{8,}/gi, '[已隐藏]')
    .replace(
      /(\b(?:password|api[_-]?key|access[_-]?token|authorization|cookie)\b["']?\s*[:=]\s*)[^\n,;]+/gi,
      '$1[已隐藏]',
    )
}
function blocks(value: unknown) {
  return Array.isArray(value) ? value.map(record) : []
}
function visible(content: unknown) {
  return blocks(content)
    .flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : []))
    .join('\n')
    .trim()
}
// DSH also puts context, catalogs and notices in the user role. Only a
// user-attributed event can advance an inferred turn or date a prompt.
function* messages(events: EventRow[]) {
  let turn = 0,
    explicit = false
  for (const e of events) {
    if (e.type === 'turn/start') {
      explicit = true
      turn = typeof e.data.turn === 'number' ? e.data.turn : turn + 1
      continue
    }
    if (e.type === 'user/message') {
      if (record(e.data?.source).kind !== 'user') continue
      if (!explicit) turn++
    } else if (e.type !== 'assistant/message' && e.type !== 'tool/result') continue
    yield { e, turn: Math.max(1, turn) }
  }
}
export function visibleReplies(events: EventRow[]) {
  const replies = []
  for (const { e, turn } of messages(events)) {
    if (e.type !== 'assistant/message') continue
    const text = visible(record(e.data?.message).content)
    if (text) replies.push({ seq: e.seq, turn, text })
  }
  return replies.reverse()
}
export function sessionFacts(events: EventRow[]) {
  let lastPromptAt: number | null = null,
    updatedAt = 0,
    title = '',
    label = '',
    firstPrompt = ''
  const turns = new Set<number>()
  const children = new Map<string, string>()
  for (const e of events) {
    const d = e.data
    if (e.type === 'session/title' && typeof d.title === 'string') title = d.title
    if (e.type === 'subagent/descriptor' && typeof d.label === 'string') label = d.label
    if (e.type === 'subagent/catalog' && typeof d.childId === 'string') {
      const name = [d.name, d.label].filter((v) => typeof v === 'string' && v).join(' · ')
      if (name) children.set(d.childId, clean(name).slice(0, 120))
    }
  }
  for (const { e, turn } of messages(events)) {
    turns.add(turn)
    updatedAt = Math.max(updatedAt, e.time ?? 0)
    if (e.type === 'user/message') {
      lastPromptAt = e.time ?? lastPromptAt
      if (!firstPrompt) firstPrompt = visible(e.data.content).split('\n')[0]
    }
  }
  return {
    title: clean(title.trim() || label.trim()).slice(0, 120),
    fallback: clean(firstPrompt).slice(0, 80),
    children,
    turns: turns.size,
    lastPromptAt,
    updatedAt,
  }
}
export function conversationParts(
  events: EventRow[],
  options: { includeTools?: boolean } = {},
): ConversationPart[] {
  const parts: ConversationPart[] = [],
    calls = new Map<string, string>()
  for (const { e, turn } of messages(events)) {
    const d = e.data ?? {},
      msg = record(d.message)
    const add = (role: ConversationPart['role'], text: string, tools?: string[]) => {
      if (text || tools?.length)
        parts.push({
          seq: e.seq,
          turn,
          role,
          text: clean(text),
          ...(tools?.length ? { tools } : {}),
        })
    }
    if (e.type === 'user/message') {
      add('user', visible(d.content))
      continue
    }
    if (e.type === 'assistant/message') {
      const text = visible(msg.content),
        tools: string[] = []
      if (options.includeTools)
        for (const c of blocks(msg.content))
          if (c.type === 'tool-call') {
            const name = clean(String(c.toolName ?? c.name ?? 'tool').slice(0, 100))
            if (typeof c.id === 'string') calls.set(c.id, name)
            tools.push(name)
          }
      add('assistant', text, tools)
    } else if (e.type === 'tool/result' && options.includeTools) {
      const id = String(record(msg.source).callId ?? msg.toolCallId ?? ''),
        name = calls.get(id) ?? '工具'
      const text = visible(msg.content).replace(/\s+/g, ' ')
      add(
        'tool',
        `${name} · ${msg.isError ? '失败' : '完成'} · ${text.slice(0, 280)}${text.length > 280 ? '…' : ''}`,
      )
    }
  }
  return parts
}
export const defaultMaxEvents = 20
export function selectParts(
  events: EventRow[],
  range: Range,
  includeTools = true,
  maxEvents?: number,
) {
  if (
    maxEvents !== undefined &&
    (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 200)
  )
    throw Error('maxEvents 必须为 1–200 的整数')
  const bounds = [range.first, range.last, range.firstTurn, range.lastTurn]
  if (
    bounds.some((v) => v !== undefined && (!Number.isSafeInteger(v) || v < 0)) ||
    (range.first ?? 0) > (range.last ?? Infinity) ||
    (range.firstTurn ?? 0) > (range.lastTurn ?? Infinity)
  )
    throw Error('消息序号或轮次范围无效')
  const all = conversationParts(events, { includeTools }).filter(
    (p) =>
      p.seq >= (range.first ?? 0) &&
      p.seq <= (range.last ?? Infinity) &&
      p.turn >= (range.firstTurn ?? 0) &&
      p.turn <= (range.lastTurn ?? Infinity),
  )
  if (!all.length) throw Error(`会话 ${range.session} 在范围内没有可提炼的消息`)
  const parts = all.slice(0, maxEvents)
  const first = parts[0],
    last = parts.at(-1)!
  const source: Source = {
    session: range.session,
    first: first.seq,
    last: last.seq,
    firstTurn: first.turn,
    lastTurn: last.turn,
  }
  return {
    source,
    parts,
    total: all.length,
    returned: parts.length,
    truncated: parts.length < all.length,
    ...(all[parts.length] ? { nextSeq: all[parts.length].seq } : {}),
  }
}
export function transcript(selection: Selection) {
  return selection.parts
    .flatMap((p) => {
      const label = `第${p.turn}轮 #${p.seq}`
      return [
        ...(p.text ? [`[${label} ${p.role}] ${p.text}`] : []),
        ...(p.tools?.length ? [`[${label} tools] ${p.tools.join('、')}`] : []),
      ]
    })
    .join('\n')
}
