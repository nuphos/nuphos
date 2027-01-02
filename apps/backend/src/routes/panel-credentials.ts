import { intersectTriggerCredentialAccess } from '@/lib/agent/trigger-credential-access'
import { resolveAgentCredentialAccess } from '@/routes/agent/credential-resolve'
import { getAgentCredentialAccess, normalizeCredentialAccess } from '@/routes/agent-sessions/shared'

import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { AgentRef } from '@/lib/agents/identity'
import type { ObjectId } from 'mongodb'

/** Selections are checked against the member's allow lists and, for a
 *  conversation, held to what it holds — also when none is given, which
 *  would otherwise mean every credential the member can reach. */
export async function panelCredentialAccess(
  c: { get(key: 'userId'): string },
  teamId: ObjectId,
  selection: unknown,
  existing?: AgentCredentialAccess,
): Promise<AgentCredentialAccess | undefined> {
  const requested =
    selection === undefined
      ? existing && { ...existing, ...normalizeCredentialAccess(existing) }
      : (
          await resolveAgentCredentialAccess({
            teamId: teamId.toHexString(),
            userId: c.get('userId'),
            selection,
          })
        ).access
  const agent = (c as unknown as { get(key: 'conversationAgent'): AgentRef | undefined }).get(
    'conversationAgent',
  )

  if (!agent) return requested
  // A conversation with nothing stored yet holds an unstamped empty selection.
  const held = {
    updatedAt: new Date(),
    updatedBy: c.get('userId'),
    ...(await getAgentCredentialAccess(agent, teamId.toHexString())),
  }

  return intersectTriggerCredentialAccess(requested ?? held, held)
}
