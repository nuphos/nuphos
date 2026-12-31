// A message that could not go back on the queue, and that no other record speaks for.
import { randomUUID } from 'node:crypto'

import { turnInterruptedPart } from '@/lib/claude-code-preview/preview-transcript'
import { logError } from '@/lib/observability'

import { channelIdOf } from './channel-wake'
import { agentMessages, appendConversationMessages } from './db'
import { systemSender } from './message-metadata'

import type { PendingUserMessage } from './pending-message-types'

/** A queued message as its conversation keeps it, when no turn will. */
export const transcriptLine = (message: PendingUserMessage) => ({
  id: message.id,
  role: 'user' as const,
  parts: [{ type: 'text' as const, text: message.renderedText }],
  metadata: message.metadata,
})

/**
 * For a message that will not run: reportUndelivered writes nothing here for one that is no
 * app send, answer or chat wake, so its conversation keeps it, and why.
 */
export async function keepUnsaid(
  data: { userId: string; teamId?: string; targetSessionId: string },
  messages: readonly PendingUserMessage[],
  /** What an MCP caller is told instead of that it could not be kept waiting. */
  why = 'it could not be kept waiting.',
): Promise<void> {
  const { userId, teamId, targetSessionId: sessionId } = data
  const unsaid = messages.filter((m) => !m.chat && !m.answers && !channelIdOf(m))

  if (!teamId || unsaid.length === 0) return
  const others = unsaid.filter((m) => m.source !== 'mcp')
  const what =
    others.length === 1 ? 'message above was not sent: it' : 'messages above were not sent: they'
  const notice = {
    id: randomUUID(),
    role: 'user' as const,
    parts: [{ type: 'text' as const, text: `The ${what} could not be kept waiting.` }],
    metadata: systemSender({ kind: 'nuphos' }, 'Nuphos'),
  }
  // An MCP caller reads the latest reply with nuphos_check, so its prompt ends as a failed
  // turn, written last.
  const asked = unsaid
    .filter((m) => m.source === 'mcp')
    .flatMap((m) => {
      const failed = turnInterruptedPart(`${m.id}:interrupted`, {
        reason: 'error',
        message: `This request was not sent: ${why} Send it again.`,
      })

      return [
        transcriptLine(m),
        { id: `${m.id}-interrupted`, role: 'assistant' as const, parts: [failed] },
      ]
    })

  await appendConversationMessages({
    sessionId,
    userId,
    teamId,
    messages: [...(others.length ? [...others.map(transcriptLine), notice] : []), ...asked],
  }).catch((error: unknown) => {
    logError('agent.chat.lost_message_store_failed', error, { session_id: sessionId })
  })
}

/**
 * keepUnsaid for a message that stopped waiting: only an MCP prompt has no other record then.
 * One a reply already follows stays as is. One stored without a reply gets the failed turn only,
 * since an append skips the messages already stored.
 */
export async function keepUnrunAsks(
  data: Parameters<typeof keepUnsaid>[0],
  messages: readonly PendingUserMessage[],
  why: string,
): Promise<void> {
  const at = { sessionId: data.targetSessionId, userId: data.userId }
  const unanswered: PendingUserMessage[] = []

  for (const message of messages.filter((m) => m.source === 'mcp')) {
    const replied = await agentMessages()
      .findOne({ ...at, messageId: message.id }, { projection: { index: 1 } })
      .then(
        (stored) =>
          stored &&
          agentMessages().findOne(
            { ...at, role: 'assistant', index: { $gt: stored.index } },
            { projection: { _id: 1 } },
          ),
      )
      // Better said twice than not at all.
      .catch(() => null)

    if (!replied) unanswered.push(message)
  }
  await keepUnsaid(data, unanswered, /[.!?]$/.test(why) ? why : `${why}.`)
}
