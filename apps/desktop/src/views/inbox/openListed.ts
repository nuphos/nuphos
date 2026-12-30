import { openBotChannel } from '../../components/channels/botChannel.ts'
import { openChannelAtPost } from '../../components/channels/postJump.ts'
import { setSidebarMode } from '../../components/sidebar/sidebarModeStore.ts'
import { agentAvatarPick, isBotRow } from '../../lib/agentAvatarChoices.ts'

import type { AgentConversation } from '../../api/agent-types.ts'
import type { ChannelMention } from '../../api/mention-types.ts'
import type { JournalChatTarget } from '../../lib/journalEvent.ts'

type Listed = Pick<AgentConversation, 'sessionId' | 'avatar' | 'kind'>

/**
 * Opens a conversation from the Inbox where the sidebar lists it, and turns the
 * sidebar to that page: a Bot by its chat, as its row in Bots opens it, a chat
 * in Bots, a Task in Tasks.
 */
export function openListed(teamId: string, listed: Listed, open: (sessionId: string) => void) {
  const bot = isBotRow(listed, agentAvatarPick(listed.sessionId))
  const show = (sessionId: string) => {
    setSidebarMode(teamId, bot || listed.kind === 'channel' ? 0 : 1)
    open(sessionId)
  }

  if (bot)
    openBotChannel(teamId, listed.sessionId, (key) => show(key.replace(/^agent-session:/, '')))
  else show(listed.sessionId)
}

/**
 * Opens the message that @mentions the viewer. In a chat, `reply` also starts a reply that
 * quotes it. A shared Bot or Task opens as itself, where the message is, not by its chat.
 */
export function openMention(
  teamId: string,
  mention: Pick<ChannelMention, 'channelId' | 'kind' | 'messageId'>,
  open: (sessionId: string, locate?: JournalChatTarget) => void,
  { avatar, reply }: { avatar?: string; reply?: boolean } = {},
) {
  const { channelId, kind, messageId } = mention

  if (kind === 'agent') {
    setSidebarMode(teamId, isBotRow({ avatar }, agentAvatarPick(channelId)) ? 0 : 1)
    open(channelId, { messageId })
  } else {
    openChannelAtPost(channelId, messageId, { reply })
    openListed(teamId, { sessionId: channelId, kind: 'channel' }, open)
  }
}
