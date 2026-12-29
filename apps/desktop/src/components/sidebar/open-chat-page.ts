import { useEffect, useState } from 'react'

import { api } from '../../api'
import { cachedIsChannel, isUnstored, markStored } from '../channels/channelKind'

import { onBotsPage } from './chat-item'

import type { SidebarPage } from './swipe-gesture'
import type { AgentConversation } from '../../api'

/**
 * The page the open chat belongs on, for a chat that no sidebar row lists.
 * A chat the listing lacks (archived, or never joined) is read from its detail,
 * since a Bot's own session is known by its face, not its kind. Null until then,
 * so the sidebar stays put.
 */
export function useOpenChatPage(
  sessions: AgentConversation[],
  teamId: string,
  sessionId: string | null,
): SidebarPage | null {
  const chat = sessions.find((session) => session.sessionId === sessionId)
  const channel = sessionId ? cachedIsChannel(teamId, sessionId) : undefined
  const lookUp = sessionId && !chat && !channel && !isUnstored(sessionId) ? sessionId : null
  const [found, setFound] = useState<{ sessionId: string; page: SidebarPage } | null>(null)

  useEffect(() => {
    for (const session of sessions) markStored(session.sessionId)
  }, [sessions])

  useEffect(() => {
    if (!lookUp) return
    let live = true

    api
      .agentGetConversation(lookUp, teamId, { tail: 1, messages: 'omit', runtimeState: 'omit' })
      .then(
        (detail) => {
          if (live) setFound({ sessionId: lookUp, page: onBotsPage(detail) ? 0 : 1 })
        },
        // Unreadable: stay where the user is.
        () => {},
      )

    return () => {
      live = false
    }
  }, [lookUp, teamId])

  if (chat) return onBotsPage(chat) ? 0 : 1
  if (channel) return 0

  return found && found.sessionId === sessionId ? found.page : null
}
