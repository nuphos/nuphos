import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { useAgentRuntimeStates } from '../../lib/agentRuntimeStates'
import { entityRefQuery } from '../../lib/query/entityRefs'
import { queryKeys } from '../../lib/query/keys'
import { runtimeTurnActive } from '../../lib/runtimeExecution'
import { useAgentSessions } from '../sidebar/agentSessions'

import { botChatFallbackWorking, botDescendantIds, botWorkOf, workSince } from './botWork'
import { entityRefsOf } from './entityRefParts'

import type { AgentPersistedMessage, ChannelAgent } from '../../api'
import type { ResolvedEntityRef } from '../../api/entity-ref-types'
import type { Run } from '../sidebar/bot-activity'
import type { BotWork } from './botWork'

/**
 * What the Bot of this chat is doing, read as its sidebar row reads it: the
 * Bot's session and its sub-agents from the listed chats, with their live
 * runtime states. `since` is when it took up this work, if a run says.
 */
export function useBotWork(
  teamId: string,
  botId: string | undefined,
  channelId: string,
): { work: BotWork | null; since: number | undefined } {
  const sessions = useAgentSessions(teamId).data
  const states = useAgentRuntimeStates()
  const run = (conversation: Run['conversation']): Run => ({
    conversation,
    runtimeState: states.get(conversation.sessionId),
  })
  const conversation = botId ? sessions?.find((row) => row.sessionId === botId) : undefined
  const bot = conversation && run(conversation)
  const kids = botId ? (sessions ?? []).filter((row) => row.parentSessionId === botId).map(run) : []
  const work = botWorkOf(bot, kids, channelId)

  useRelistWhenTurnEnds(
    teamId,
    botId,
    runtimeTurnActive(bot?.runtimeState) ? conversation?.activeRun?.streamId : undefined,
  )

  return { work, since: workSince(work, bot) }
}

const isRunningTaskEntity = (data: ResolvedEntityRef | undefined): boolean =>
  data?.accessible === true && data.kind === 'thread' && !data.bot && data.status === 'running'

function agentForBot(
  botId: string,
  agents: ChannelAgent[],
  conversation: Run['conversation'] | undefined,
): ChannelAgent {
  return (
    agents.find((agent) => agent.sessionId === botId) ?? {
      sessionId: botId,
      title: conversation?.title ?? '',
      ownerId: conversation?.owner?.id ?? '',
      avatar: conversation?.avatar,
      avatarBackground: conversation?.avatarBackground,
      provider: conversation?.agentRuntime,
    }
  )
}

/**
 * The Bot to show in the chat's compact fallback working line ("Handling it"),
 * or undefined when the chat is not a 1:1 Bot chat, nothing is actively running,
 * or the chat already renders a live thinking/working line or bottom running Task card.
 */
export function useBotChatFallback(
  teamId: string,
  channelId: string,
  botId: string | undefined,
  agents: ChannelAgent[] | null,
  messages: AgentPersistedMessage[],
): ChannelAgent | undefined {
  const sessions = useAgentSessions(teamId).data
  const states = useAgentRuntimeStates()
  const latestMessage = messages.at(-1)
  const latestThreadRefs =
    botId && agents && latestMessage
      ? entityRefsOf(latestMessage).filter((ref) => ref.kind === 'thread')
      : []
  const resolvedLatestThreads = useQueries({
    queries: latestThreadRefs.map((ref) => entityRefQuery(teamId, ref)),
  })

  if (!botId || !agents) return undefined
  const run = (conversation: Run['conversation']): Run => ({
    conversation,
    runtimeState: states.get(conversation.sessionId),
  })
  const list = sessions ?? []
  const conversation = list.find((row) => row.sessionId === botId)
  const kidIds = botDescendantIds(list, botId)
  const kids = list.filter((row) => kidIds.has(row.sessionId)).map(run)
  const botAgent = agentForBot(botId, agents, conversation)

  return botChatFallbackWorking({
    bot: conversation && run(conversation),
    kids,
    botPresenceState: botAgent.presence?.state,
    channelId,
    hasBottomRunningTaskCard: resolvedLatestThreads.some((result) =>
      isRunningTaskEntity(result.data),
    ),
  })
    ? botAgent
    : undefined
}

/** The list polls every 10 s; while the Bot's turn runs, its end lists again at once, so the
 *  header and its row stop with the Bot. */
function useRelistWhenTurnEnds(teamId: string, botId: string | undefined, streamId?: string) {
  const client = useQueryClient()

  useEffect(() => {
    if (!botId || !streamId) return
    let open = true

    void window.api.agentWaitForRunEnd({ sessionId: botId, teamId, streamId }).then(() => {
      if (open) void client.invalidateQueries({ queryKey: queryKeys.agentSessions(teamId) })
    })

    return () => {
      open = false
      void window.api.agentStopWaitingForRunEnd(streamId)
    }
  }, [client, teamId, botId, streamId])
}

/** The time now, once a second while `on`. */
export function useTicking(on: boolean): number {
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (!on) return
    const tick = () => setNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 1000)

    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [on])

  return now
}
