import { releasableConversations } from '@/lib/agent/db'
import { logEvent } from '@/lib/observability'

import { sessionsByConversation } from './agent-chat-registry'
import { sessionWorking } from './team-openab-runtime'

import type { TeamSession } from './team-openab-runtime'

/**
 * OpenAB ends an inner session idle this long (`session_ttl_hours`, its own default). A runtime
 * configured with a longer TTL loses background wakeups armed between this and its own TTL.
 */
export const RUNTIME_SESSION_TTL_MS = 4 * 60 * 60 * 1000

/**
 * Lets go of the sessions nothing will prompt here again (#5002, #7645).
 *
 * An archived conversation's goes on the runtime too: archiving reclaims the
 * session home, so the agent's own session is gone either way.
 *
 * One idle past the runtime's session TTL only leaves this replica's map: the
 * runtime has ended its inner session, so no background work the agent armed can
 * report back, and the next prompt resumes the stored session. The backend cannot
 * see such work itself, so the TTL is what says it is gone.
 *
 * `holdsSession`: a turn may have resumed the session on another replica while
 * the read ran, and the holder claim is where that shows.
 */
export async function releaseIdleSessions(
  holdsSession: (session: TeamSession) => Promise<boolean>,
  now = Date.now(),
): Promise<number> {
  const byTeam = new Map<string, TeamSession[]>()

  for (const session of sessionsByConversation.values()) {
    if (sessionWorking(session)) continue
    byTeam.set(session.teamId, [...(byTeam.get(session.teamId) ?? []), session])
  }
  let released = 0

  for (const [teamId, sessions] of byTeam) {
    const releasable = await releasableConversations(
      sessions.map((session) => session.conversationId),
      teamId,
      new Date(now - RUNTIME_SESSION_TTL_MS),
    )

    for (const session of sessions) {
      const reason = releasable.get(session.conversationId)

      if (!reason) continue
      if (!(await holdsSession(session))) continue
      if (releaseSession(session, reason)) released += 1
    }
  }

  return released
}

/**
 * Lets go of one session. False when it was taken over or started working while
 * the caller's read of the conversation ran. Only an archived conversation's is
 * closed on the runtime: a close purges the agent's own session, which an idle
 * conversation's next prompt resumes.
 */
export function releaseSession(session: TeamSession, reason: 'archived' | 'idle'): boolean {
  const key = `${session.teamId}:${session.conversationId}`

  if (sessionsByConversation.get(key) !== session || sessionWorking(session)) return false
  session.stopObserving?.()
  sessionsByConversation.delete(key)
  // The runtime frees its own state; a failure leaves nothing behind here to retry.
  if (reason === 'archived')
    void session.client.closeSession(session.openabSessionId).catch(() => {})
  logEvent('info', 'agent.openab_session.released', {
    team_id: session.teamId,
    session_id: session.conversationId,
    reason,
  })

  return true
}
