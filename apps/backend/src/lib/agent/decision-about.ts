import { randomUUID } from 'node:crypto'

import { logError } from '@/lib/observability'

import { systemSender } from './message-metadata'
import { mayStillReply } from './teammate-answer-turn'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'
import type { Asker } from './decision-answer'

/** The sender origin of every notice about a question's fate. */
export const DECISION_SENDER = { kind: 'nuphos', subkind: 'decision' } as const

/**
 * Tells each conversation the question was `about` the answer, as Nuphos, so
 * it need not ask again: only those the asker may message, as when it was
 * asked, and the member who answered may reply in. Each runs as that member.
 * The asker already has the answer, so a failure here is only logged.
 */
export async function tellAbout(
  conversation: AgentConversation,
  request: InputRequest,
  actor: { id: string },
  teamId: string,
  notice: (asker: Asker) => string,
): Promise<void> {
  const linked = new Set(conversation.linkedResources?.map((resource) => resource.id))
  const refs = (request.about ?? []).filter((ref) => !linked.has(ref))

  if (!refs.length) return
  const { authorizeThreadDelivery } = await import('./thread-bridge')
  const { startConversationTurn } = await import('./conversation-turn')
  const locale = conversation.metadata?.locale ?? 'en-US'
  const asker = { sessionId: conversation.sessionId, title: conversation.title }

  for (const ref of refs) {
    try {
      const { target } = await authorizeThreadDelivery({
        userId: conversation.userId,
        teamId,
        sessionId: conversation.sessionId,
        locale,
        targetSessionId: ref,
      })

      if (!(await mayStillReply(target, actor.id, teamId))) continue
      const { run } = await startConversationTurn(
        {
          userId: target.userId,
          actorUserId: actor.id,
          teamId,
          targetSessionId: ref,
          messageId: randomUUID(),
          locale,
        },
        target,
        notice(asker),
        'agent.resource',
        systemSender(DECISION_SENDER, 'Nuphos'),
      )

      run.catch((error: unknown) => {
        logError('agent.decision.about_turn_failed', error, { session_id: ref })
      })
    } catch (error) {
      logError('agent.decision.about_notice_failed', error, {
        session_id: ref,
        source_session_id: conversation.sessionId,
      })
    }
  }
}
