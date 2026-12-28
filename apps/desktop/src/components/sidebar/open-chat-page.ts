import { cachedIsChannel } from '../channels/channelKind'

import { onBotsPage } from './chat-item'

import type { SidebarPage } from './swipe-gesture'
import type { AgentConversation } from '../../api'

/** The page the open chat belongs on, for a chat that no sidebar row lists. */
export function openChatPage(
  sessions: AgentConversation[],
  teamId: string,
  sessionId: string | null,
): SidebarPage {
  if (!sessionId) return 1
  const chat = sessions.find((session) => session.sessionId === sessionId)

  return (chat ? onBotsPage(chat) : cachedIsChannel(teamId, sessionId)) ? 0 : 1
}
