import { t } from '../../i18n/index.ts'
import {
  runtimeControlSendBlock,
  selectedAgentReachability,
} from '../agent/panel/runtimeControlSignOut.ts'

import type { AgentConversationDetail, ChannelAgent, ChannelFace } from '../../api/agent-types.ts'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'
import type { CallTarget } from '../live-voice/CallButton'

/**
 * Live voice call target for a 1:1 Bot chat (#7245). Group chats and read-only
 * chats offer no call target; an offline or blocked Bot disables calling with why.
 */
export function botCallTarget({
  teamId,
  channelId,
  bot,
  title,
  detail,
  chat,
  agents,
  botOwned,
  runtimeControl,
}: {
  teamId: string
  channelId: string
  /** Set only for a 1:1 Bot chat (`botOfChannel`); undefined for group chats. */
  bot: string | undefined
  title: string
  detail: Pick<AgentConversationDetail, 'readOnly' | 'questionsBotId'> | null
  chat: { faces?: ChannelFace[] } | undefined
  agents: readonly ChannelAgent[]
  botOwned: boolean
  runtimeControl?: RuntimeControl
}): CallTarget | undefined {
  if (!bot || !detail || detail.readOnly) return undefined
  const agent = agents.find((member) => member.sessionId === bot)
  const face =
    chat?.faces?.find((member) => member.id === bot) ??
    (agent
      ? {
          id: bot,
          name: title,
          agent: {
            avatar: agent.avatar,
            avatarBackground: agent.avatarBackground,
            provider: agent.provider,
          },
        }
      : undefined)
  const offline =
    agent?.presence?.state === 'offline' || selectedAgentReachability(runtimeControl) === 'offline'
  const disabledReason = offline
    ? t('{name} is offline', { name: title })
    : (runtimeControlSendBlock(runtimeControl) ?? undefined)
  const questionsSessionId = botOwned ? (detail.questionsBotId ?? bot) : undefined

  return {
    teamId,
    sessionId: channelId,
    name: title,
    bot: {
      botId: bot,
      ...(questionsSessionId ? { questionsSessionId } : {}),
      ...(face ? { face } : {}),
    },
    ...(disabledReason ? { disabledReason } : {}),
  }
}
