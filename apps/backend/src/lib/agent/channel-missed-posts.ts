// A post an agent never got while it was away reaches it once it is back.
import { authRefusedRuntimes } from '@/lib/claude-code-preview/runtime-auth-refusal'
import { logError, logEvent } from '@/lib/observability'

import { notifyAgent } from './channel-chat'
import { readChannelMessages } from './db/channels'
import { agentConversations } from './db/shared'
import { parseSystemSenderOrigin } from './message-system-sender'
import { lastTurnFailsAgain } from './reply-failed'

import type { AgentConversation } from './db'
import type { TeamRuntimeEndpoint } from '@/lib/claude-code-preview/team-openab-runtime'

/**
 * A runtime answered again, for any conversation's reason: its agents are woken for
 * the posts they missed while it was away (#3284). Only that runtime's, in that team: on a
 * person's computer, the others (another Claude Code, signed out, say) did not answer, and the
 * computer coming back wakes them all already.
 */
export function wakeOnRuntime(teamId: string, endpoint: TeamRuntimeEndpoint): Promise<void> {
  return endpoint.runtimeId
    ? wakeMissedPosts({ teamId, runtimeId: endpoint.runtimeId })
    : Promise.resolve()
}

/**
 * Whether the agent may have missed a post in the channel: it is in it and was woken there
 * before (otherwise nothing it was sent went missing), and its last turn there did not fail as
 * too long for its model (#6296).
 */
function missedIn(
  channel: AgentConversation,
  sessionId: string,
): channel is AgentConversation & { teamId: string } {
  return (
    channel.teamId !== undefined &&
    channel.agentSessionIds?.includes(sessionId) === true &&
    channel.agentReadIndex?.[sessionId] !== undefined &&
    !lastTurnFailsAgain(channel, sessionId, false)
  )
}

/**
 * The agents `filter` picks can run again (their computer is back): each one a
 * post in a channel never reached is woken for it, as the post would have. Its
 * place in the channel already records what it missed. One whose sign-in was refused cannot
 * run: its refused turn left the post unread, so waking it on each reconnect only failed again,
 * until it signs in or a turn there succeeds. Never throws.
 */
export async function wakeMissedPosts(filter: Record<string, unknown>): Promise<void> {
  try {
    const started = performance.now()
    let channelReads = 0
    let woken = 0
    const found = await agentConversations()
      .find(
        { ...filter, archivedAt: { $exists: false } },
        { projection: { sessionId: 1, teamId: 1, runtimeId: 1 } },
      )
      .limit(500)
      .toArray()
    const refused = new Set<string>()

    for (const teamId of new Set(found.flatMap(({ teamId }) => teamId ?? [])))
      for (const runtimeId of await authRefusedRuntimes(teamId))
        refused.add(`${teamId}/${runtimeId}`)
    const agents = found.filter(({ teamId, runtimeId }) => !refused.has(`${teamId}/${runtimeId}`))

    const channels = await agentConversations()
      .find({
        kind: 'channel',
        agentSessionIds: { $in: agents.map(({ sessionId }) => sessionId) },
        archivedAt: { $exists: false },
      })
      .toArray()

    for (const { sessionId } of agents) {
      for (const channel of channels) {
        if (!missedIn(channel, sessionId)) continue
        // One agent that cannot be woken now (being moved, say) keeps its place for
        // the next wake and does not hold back the others (#4831).
        try {
          channelReads++
          const { messages } = await readChannelMessages(channel, sessionId, channel.userId, true)
          const immediate = messages.some(
            (message) =>
              message.sender?.type === 'user' ||
              (message.sender?.type === 'system' &&
                parseSystemSenderOrigin(message.sender.id).kind === 'trigger'),
          )

          // Every post wakes the other agents online (#5454), so one it missed does too. Agents'
          // posts alone wait for its running turn to end, as online, and its waiting notice keeps
          // every reconnect to one wake.
          if (immediate || messages.some((message) => message.sender?.type === 'agent')) {
            await notifyAgent(channel, sessionId, !immediate)
            woken++
          }
        } catch (error) {
          logError('agent.channel.missed_wake_failed', error, {
            channel_id: channel.sessionId,
            session_id: sessionId,
          })
        }
      }
    }
    // It runs on every runtime connect, so its cost is worth seeing.
    if (found.length > 0)
      logEvent('info', 'agent.channel.missed_wake', {
        conversations: found.length,
        channels: channels.length,
        channel_reads: channelReads,
        woken,
        duration_ms: Math.round(performance.now() - started),
      })
  } catch (error) {
    logError('agent.channel.missed_wake_failed', error)
  }
}
