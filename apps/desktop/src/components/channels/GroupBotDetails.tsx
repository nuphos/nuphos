import { useEffect, useSyncExternalStore } from 'react'

import { runtimeStateOf, subscribeRuntimeStates } from '../../lib/agentRuntimeStates'
import { setBotDetailsOpen } from '../../lib/botDetailsPanel'

import { ownsBot } from './botChannel'
import { BotDetailsPanel } from './BotDetails'
import { useBotCredentials } from './useBotCredentials'
import { useBotRuntimeControl } from './useBotRuntimeControl'

import type { ChannelAgent } from '../../api'
import type { UserInfo } from '../../types'
import type { ComponentProps } from 'react'

/** The details of a Bot a group chat's post named: what a Bot's own chat keeps for its one Bot. */
export function GroupBotDetails({
  teamId,
  named,
  user,
  agents,
  refresh,
  ...panel
}: {
  teamId: string
  named: { bot: string } | undefined
  user: UserInfo
  agents: ChannelAgent[]
  refresh: () => void
} & Pick<ComponentProps<typeof BotDetailsPanel>, 'onOpenSession' | 'onOpenLink' | 'onOpenTask'>) {
  const bot = named?.bot
  const owned = ownsBot(teamId, bot, user.id, agents)
  const botState = useSyncExternalStore(subscribeRuntimeStates, () => runtimeStateOf(bot))
  const runtime = useBotRuntimeControl(teamId, bot, owned, user, refresh, { agents })
  const credentials = useBotCredentials(teamId, bot)

  // Opened once the panel below has told the store whether it fits beside the chat.
  useEffect(() => {
    if (bot) setBotDetailsOpen(bot, true)
  }, [named, bot])

  if (!bot) return null

  return (
    <BotDetailsPanel
      {...panel}
      onOpenTask={owned ? (panel.onOpenTask ?? panel.onOpenSession) : undefined}
      teamId={teamId}
      bot={bot}
      title={agents.find((agent) => agent.sessionId === bot)?.title ?? ''}
      agents={agents}
      loading={false}
      owned={owned}
      botState={botState}
      onEdited={refresh}
      credentials={credentials}
      runtime={runtime}
    />
  )
}
