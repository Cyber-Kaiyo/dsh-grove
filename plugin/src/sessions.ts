export interface EventRow {
  type: string
  seq: number
  data: Record<string, any>
}
export type ConversationPart = {
  seq: number
  role: 'user' | 'assistant' | 'tool' | 'reasoning'
  text: string
}
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block) => {
      if (!block || typeof block !== 'object') return []
      const value = block as Record<string, unknown>
      if (typeof value.text === 'string') return [value.text]
      if (typeof value.toolName === 'string') return [`[tool call: ${value.toolName}]`]
      return []
    })
    .join('\n')
    .trim()
}
export function conversationParts(
  events: EventRow[],
  options: { includeTools?: boolean; includeReasoning?: boolean } = {},
): ConversationPart[] {
  const parts: ConversationPart[] = []
  for (const event of events) {
    const message = event.data?.message as Record<string, unknown> | undefined
    const content =
      event.type === 'user/message' ? (event.data?.content ?? message?.content) : message?.content
    if (event.type === 'user/message') {
      const text = textOf(content)
      if (text) parts.push({ seq: event.seq, role: 'user', text })
    } else if (event.type === 'assistant/message') {
      const visible = textOf(Array.isArray(content) ? content.filter(block => block?.type === 'text' || block?.type === 'tool-call') : [])
      if (visible) parts.push({ seq: event.seq, role: 'assistant', text: visible })
      if (options.includeReasoning) {
        const reasoning = textOf(Array.isArray(content) ? content.filter(block => block?.type === 'reasoning') : [])
        if (reasoning) parts.push({ seq: event.seq, role: 'reasoning', text: reasoning })
      }
    } else if (event.type === 'tool/result' && options.includeTools) {
      const text = textOf(content)
      if (text) parts.push({ seq: event.seq, role: 'tool', text })
    } else if (event.type === 'assistant/attempt' && options.includeReasoning) {
      const text = textOf(content)
      if (text) parts.push({ seq: event.seq, role: 'reasoning', text })
    }
  }
  return parts
}
