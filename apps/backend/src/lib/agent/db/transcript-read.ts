import { outsideEnvelopes } from '@/lib/identity/encryption'

import { renderAttributedMessage } from '../message-metadata'
import { steeringHistoryText } from '../steering-history'

import { getReadableConversation } from './conversations'
import { agentMessages } from './shared'
import { transcriptTurnDiagnostics } from './transcript-diagnostics'

import type { AgentMessage } from './shared'
import type { LiveTurn } from '../live-turn'

const TRANSCRIPT_MESSAGE_MAX_CHARS = 4_000

const TOOL_DETAIL_MAX_CHARS = 1_500

type ToolPart = { name: string; input?: unknown; output?: unknown }

function messageToolParts(parts: unknown[]): ToolPart[] {
  const out: ToolPart[] = []

  for (const part of parts) {
    if (!part || typeof part !== 'object') continue
    const { type, toolName, input, output } = part as {
      type?: unknown
      toolName?: unknown
      input?: unknown
      output?: unknown
    }

    if (typeof toolName === 'string') out.push({ name: toolName, input, output })
    else if (typeof type === 'string' && type.startsWith('tool-')) {
      out.push({ name: type.slice(5), input, output })
    }
  }

  return out
}

/** Cut after `max`, and after the sealed text it would split: part of one opens nowhere. */
function clip(value: string, max: number): string {
  const end = value.length > max ? outsideEnvelopes(value, max) : value.length

  return end < value.length ? `${value.slice(0, end)}… [truncated]` : value
}

function toolDetail(value: unknown): string {
  if (value === undefined) return ''
  const text = typeof value === 'string' ? value : JSON.stringify(value)

  return clip(text, TOOL_DETAIL_MAX_CHARS)
}

function toolLine(part: ToolPart, includeDetails: boolean): string {
  if (!includeDetails) return `[tool: ${part.name}]`
  const input = toolDetail(part.input)
  const output = toolDetail(part.output)

  return [`[tool: ${part.name}]`, input && `  input: ${input}`, output && `  output: ${output}`]
    .filter(Boolean)
    .join('\n')
}

function historyPart(part: unknown, includeDetails: boolean): string {
  if (!part || typeof part !== 'object') return ''
  const value = part as Record<string, unknown>

  if (value.type === 'text' && typeof value.text === 'string') return value.text.trim()
  if (value.type === 'data-steering') return steeringHistoryText(value.data) ?? ''
  const tool = messageToolParts([part])[0]

  return tool ? toolLine(tool, includeDetails) : ''
}

export function compactTranscriptLine(
  message: Pick<AgentMessage, 'index' | 'role' | 'parts' | 'metadata'> & { messageId?: string },
  options: { includeToolDetails?: boolean } = {},
) {
  const body = clip(
    message.parts
      .map((part) => historyPart(part, options.includeToolDetails ?? false))
      .filter(Boolean)
      .join('\n'),
    TRANSCRIPT_MESSAGE_MAX_CHARS,
  )

  return `#${String(message.index)} ${message.role}: ${renderAttributedMessage(message.messageId ?? String(message.index), body || '(no text)', message.metadata)}`
}

/** The running turn as the transcript's next line, in arrival order. Clipped
 *  from the front: the latest narration is what a reader needs. */
export function liveTurnTranscriptLine(
  index: number,
  turn: LiveTurn,
  options: { includeToolDetails?: boolean } = {},
) {
  const body = turn.parts
    .map((part) => {
      if (part.type === 'tool') return toolLine(part, options.includeToolDetails ?? false)

      return part.text.trim()
    })
    .filter(Boolean)
    .join('\n')
  const clipped =
    body.length > TRANSCRIPT_MESSAGE_MAX_CHARS
      ? `[earlier output truncated] …${body.slice(outsideEnvelopes(body, body.length - TRANSCRIPT_MESSAGE_MAX_CHARS))}`
      : body

  return `#${String(index)} assistant (in progress, started ${turn.startedAt ?? 'unknown'}, last update ${turn.updatedAt ?? 'unknown'}): ${clipped || '(no output yet)'}`
}

export async function getConversationTranscriptForAgent(
  viewerUserId: string,
  options: {
    teamId: string | undefined
    sessionId: string
    fromIndex?: number
    limit?: number
    includeToolDetails?: boolean
  },
): Promise<{
  conversation: {
    sessionId: string
    userId: string
    title: string
    createdAt: Date
    messageCount: number
    /** 'channel' for a chat. */
    kind: string | undefined
    instructions?: string
  }
  lines: string[]
  turnDiagnostics: Awaited<ReturnType<typeof transcriptTurnDiagnostics>>
  nextIndex: number | null
  /** When the page's last message was first stored, if it is an assistant's. */
  lastAssistantAt: Date | null
} | null> {
  const conversation = await getReadableConversation(
    options.sessionId,
    viewerUserId,
    options.teamId,
  )

  if (!conversation) return null
  const fromIndex = Math.max(options.fromIndex ?? 0, 0)
  const limit = Math.min(Math.max(options.limit ?? 40, 1), 200)
  const messages = await agentMessages()
    .find(
      {
        sessionId: options.sessionId,
        userId: conversation.userId,
        index: { $gte: fromIndex, $lt: fromIndex + limit + 1 },
      },
      { projection: { index: 1, role: 1, parts: 1, messageId: 1, metadata: 1, createdAt: 1 } },
    )
    .sort({ index: 1 })
    .toArray()
  const page = messages.slice(0, limit)
  const last = page[page.length - 1]

  return {
    conversation: {
      sessionId: conversation.sessionId,
      userId: conversation.userId,
      title: conversation.title,
      createdAt: conversation.createdAt,
      messageCount: conversation.messageCount,
      kind: conversation.kind,
      instructions: conversation.instructions,
    },
    lines: page.map((message) =>
      compactTranscriptLine(message, { includeToolDetails: options.includeToolDetails }),
    ),
    turnDiagnostics: (await Promise.all(page.map(transcriptTurnDiagnostics))).flat(),
    nextIndex: messages.length > limit && last ? last.index + 1 : null,
    lastAssistantAt: last?.role === 'assistant' ? last.createdAt : null,
  }
}

/** Whether a person's or a Trigger's message began a turn after `since`. */
export async function hasUserMessageSince(sessionId: string, since: Date): Promise<boolean> {
  const message = await agentMessages().findOne(
    { sessionId, role: 'user', createdAt: { $gt: since } },
    { projection: { _id: 1 } },
  )

  return message !== null
}

/**
 * Whether the message already ran: it drew a reply, and nothing before the next
 * user message was cut short. Storing it alone does not say so, since its turn
 * may have been refused or failed.
 */
export async function hasBeenAnswered(
  sessionId: string,
  userId: string,
  messageId: string,
): Promise<boolean> {
  const scope = { sessionId, userId }
  const sent = await agentMessages().findOne({ ...scope, messageId }, { projection: { index: 1 } })

  if (!sent) return false
  const nextUser = await agentMessages().findOne(
    { ...scope, role: 'user', index: { $gt: sent.index } },
    { sort: { index: 1 }, projection: { index: 1 } },
  )
  const replies = await agentMessages()
    .find(
      {
        ...scope,
        role: 'assistant',
        index: { $gt: sent.index, ...(nextUser ? { $lt: nextUser.index } : {}) },
      },
      { projection: { parts: 1, turnOrigin: 1 } },
    )
    .toArray()
  const cutShort = replies.some((reply) =>
    reply.parts.some((part) => (part as { type?: unknown } | null)?.type === 'turn-interrupted'),
  )

  // Background output answers nothing, but a failure it reports still counts:
  // a replica that adopted the turn saves the rest of it that way.
  return !cutShort && replies.some((reply) => reply.turnOrigin !== 'autonomous')
}
