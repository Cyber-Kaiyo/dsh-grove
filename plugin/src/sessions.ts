import type { Source } from './graph.ts'
export interface EventRow {
  type: string
  seq: number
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
}
export type Selection = { source: Source; parts: ConversationPart[] }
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
export function visibleReplies(events: EventRow[]) {
  return events
    .flatMap((e) => {
      if (e.type !== 'assistant/message') return []
      const text = visible(record(e.data?.message).content)
      return text ? [{ seq: e.seq, text }] : []
    })
    .reverse()
}
export function conversationParts(
  events: EventRow[],
  options: { includeTools?: boolean } = {},
): ConversationPart[] {
  const parts: ConversationPart[] = [],
    calls = new Map<string, string>()
  let turn = 0,
    explicit = false
  for (const e of events) {
    const d = e.data ?? {},
      msg = record(d.message)
    if (e.type === 'turn/start') {
      explicit = true
      turn = typeof d.turn === 'number' ? d.turn : turn + 1
      continue
    }
    const add = (role: ConversationPart['role'], text: string) => {
      if (text) parts.push({ seq: e.seq, turn: Math.max(1, turn), role, text: clean(text) })
    }
    if (e.type === 'user/message') {
      if (!explicit) turn++
      add('user', visible(d.content ?? msg.content))
      continue
    }
    if (e.type === 'assistant/message') {
      const text = visible(msg.content),
        tools: string[] = []
      if (options.includeTools)
        for (const c of blocks(msg.content))
          if (c.type === 'tool-call') {
            const name = String(c.toolName ?? c.name ?? 'tool').slice(0, 100)
            if (typeof c.id === 'string') calls.set(c.id, name)
            tools.push(`调用 ${name}`)
          }
      add('assistant', [text, ...tools].filter(Boolean).join('\n'))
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
export function selectParts(events: EventRow[], range: Range, includeTools = true): Selection {
  const bounds = [range.first, range.last, range.firstTurn, range.lastTurn]
  if (
    bounds.some((v) => v !== undefined && (!Number.isSafeInteger(v) || v < 0)) ||
    (range.first ?? 0) > (range.last ?? Infinity) ||
    (range.firstTurn ?? 0) > (range.lastTurn ?? Infinity)
  )
    throw Error('消息序号或轮次范围无效')
  const parts = conversationParts(events, { includeTools }).filter(
    (p) =>
      p.seq >= (range.first ?? 0) &&
      p.seq <= (range.last ?? Infinity) &&
      p.turn >= (range.firstTurn ?? 0) &&
      p.turn <= (range.lastTurn ?? Infinity),
  )
  if (!parts.length) throw Error(`会话 ${range.session} 在范围内没有可提炼的消息`)
  const first = parts[0],
    last = parts.at(-1)!
  return {
    source: {
      session: range.session,
      first: first.seq,
      last: last.seq,
      firstTurn: first.turn,
      lastTurn: last.turn,
    },
    parts,
  }
}
export function transcript(selection: Selection) {
  return selection.parts.map((p) => `[第${p.turn}轮 #${p.seq} ${p.role}] ${p.text}`).join('\n')
}
