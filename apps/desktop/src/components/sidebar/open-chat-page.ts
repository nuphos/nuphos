import { useIsChannel } from '../channels/channelKind'

import { onBotsPage } from './chat-item'

import type { SidebarPage } from './swipe-gesture'
import type { AgentConversation } from '../../api'

/**
 * The page the open chat belongs on, for a chat that no sidebar row lists.
 * Null while its kind is still unknown, so the sidebar stays put until then.
 */
export function useOpenChatPage(
  sessions: AgentConversation[],
  teamId: string,
  sessionId: string | null,
): SidebarPage | null {
  const chat = sessions.find((session) => session.sessionId === sessionId)
  const channel = useIsChannel(teamId, chat ? null : sessionId)

  if (chat) return onBotsPage(chat) ? 0 : 1
  if (channel === undefined) return null

  return channel ? 0 : 1
}
