import { archivedConversations } from '@/lib/agent/db'
import { logEvent } from '@/lib/observability'

import { sessionsByConversation } from './agent-chat-registry'
import { sessionWorking } from './team-openab-runtime'

import type { TeamSession } from './team-openab-runtime'

/**
 * Lets go of a session nothing will prompt again: this replica forgets it, and
 * `session/close` has the runtime forget it too, so the gateway's per-connection
 * entry and the pool's session maps — the system prompt among them — go with it
 * instead of being kept for a resume that cannot come (#5002).
 *
 * An archived conversation is where that is safe to say: archiving reclaims the
 * session home, so the agent's own session is gone either way, and an unarchived
 * conversation's next prompt opens a session from the store.
 *
 * `holdsSession` is the same question across replicas: a turn that unarchived the
 * conversation may have resumed this very session elsewhere while the read ran,
 * and the holder claim is where that shows. Passed in because the claim's own
 * sweep is what calls this.
 */
export async function releaseArchivedSessions(
  holdsSession: (session: TeamSession) => Promise<boolean>,
): Promise<number> {
  const byTeam = new Map<string, TeamSession[]>()

  for (const session of sessionsByConversation.values()) {
    if (sessionWorking(session)) continue
    byTeam.set(session.teamId, [...(byTeam.get(session.teamId) ?? []), session])
  }
  let released = 0

  for (const [teamId, sessions] of byTeam) {
    const archived = await archivedConversations(
      sessions.map((session) => session.conversationId),
      teamId,
    )

    for (const session of sessions) {
      if (!archived.has(session.conversationId)) continue
      if (!(await holdsSession(session))) continue
      if (releaseSession(session)) released += 1
    }
  }

  return released
}

/**
 * Lets go of one session. False when it was taken over or started working while
 * the caller's read of the conversation ran.
 */
export function releaseSession(session: TeamSession): boolean {
  const key = `${session.teamId}:${session.conversationId}`

  if (sessionsByConversation.get(key) !== session || sessionWorking(session)) return false
  session.stopObserving?.()
  sessionsByConversation.delete(key)
  // The runtime frees its own state; a failure leaves nothing behind here to retry.
  void session.client.closeSession(session.openabSessionId).catch(() => {})
  logEvent('info', 'agent.openab_session.released', {
    team_id: session.teamId,
    session_id: session.conversationId,
    reason: 'archived',
  })

  return true
}
