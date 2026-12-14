import { botIsOnboarding } from '../../lib/agentInputRequests'
import { useAgentSessions } from '../sidebar/agentSessions'

import { hasEarlierBotChat } from './botEarlierChat'
import { useBotTaskAccess } from './useBotTaskAccess'

/**
 * Whether a Bot's chat may open the Bot's own Task, as its title bar pill does,
 * and whether that Task holds a conversation from before this chat (#5061, #6996).
 * The Task opens during setup too, so its owner can see or stop a turn that
 * stalls (#5660). A Bot still being set up has no earlier conversation to link.
 */
export function useBotTaskEntry(
  teamId: string,
  bot: string | undefined,
  owned: boolean,
) {
  const row = useAgentSessions(teamId).data?.find((session) => session.sessionId === bot)
  const settingUp = row ? botIsOnboarding(row) : false
  const canOpenTask = useBotTaskAccess(teamId, bot, owned)

  return { canOpenTask, earlier: canOpenTask && !settingUp && hasEarlierBotChat(row) }
}
