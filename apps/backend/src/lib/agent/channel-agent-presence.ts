// Each agent in a chat with its presence (#3308), so the chat can say why one is not
// answering and its member list can show who can reply, whoever's agent it is. With it,
// the turn an agent runs for this chat, so every member sees it at work, not its owner alone.
import { readRuntimeStates } from '@/lib/claude-code-preview/runtime-state-store'
import { logError } from '@/lib/observability'

import { botPresence, botRuntimes } from './bot-presence'
import { explainPresence, presenceLocale } from './bot-presence-message'
import { channelAgentWork } from './channel-agent-work'
import { agentConversations, liveAttachment } from './db/shared'
import { isActiveTeamMember } from './devices/store'
import { usageHeld } from './pending-message-types'
import { listPendingUserMessages } from './pending-queue'
import { getLocalActiveAgentRun, runChannels } from './run-admission'
import { getActiveAgentRunsForSessions } from './run-store'

import type { ExplainedBotPresence } from './bot-presence-message'
import type { ChannelAgentWork } from './channel-agent-work'
import type { AgentConversation } from './db/shared'

type Listed = { sessionId: string; ownerId: string }

/** Who reads the presence: its text is in their language, and only an owner gets a fix. */
export type PresenceViewer = { id: string; acceptLanguage?: string }

type Run = { streamId: string; channelIds: string[] }

/** The channels a run answers: one steered in on another replica is only in the shared store. */
async function answered(agent: Listed, local: Run | null, shared: Run | null) {
  if (!local) return shared
  const channelIds = await runChannels({
    userId: agent.ownerId,
    sessionId: agent.sessionId,
    streamId: local.streamId,
  }).catch(() => local.channelIds)

  return { ...local, channelIds }
}

/**
 * The agents as they are when their presence cannot be read: the chat still lists them.
 * That one is at work for this chat rides along as its `runtimeState`, without its words.
 */
export async function withPresence<T extends Listed>(
  chat: { teamId?: string; sessionId: string },
  agents: T[],
  viewer: PresenceViewer,
): Promise<(T & { presence?: ExplainedBotPresence; runtimeState?: ChannelAgentWork })[]> {
  const { teamId, sessionId: channelId } = chat

  if (!teamId || agents.length === 0) return agents

  return presences({ teamId, channelId }, agents, viewer).catch((error: unknown) => {
    logError('agent.channel.presence_failed', error, { team_id: teamId })

    return agents
  })
}

type Chat = { teamId: string; channelId: string }

async function presences<T extends Listed>(chat: Chat, agents: T[], viewer: PresenceViewer) {
  const { teamId } = chat
  const locale = presenceLocale(viewer.acceptLanguage)
  const owners = [...new Set(agents.map((agent) => agent.ownerId))]
  const [rows, runs, members, holds] = await Promise.all([
    agentConversations()
      .find({ sessionId: { $in: agents.map((agent) => agent.sessionId) } })
      .project<
        { sessionId: string; runtimeId?: string } & Pick<AgentConversation, 'claudeCodePreview'>
      >({ _id: 0, sessionId: 1, runtimeId: 1, claudeCodePreview: 1 })
      .toArray(),
    getActiveAgentRunsForSessions(
      agents.map((agent) => ({ userId: agent.ownerId, sessionId: agent.sessionId })),
    ),
    Promise.all(owners.map((owner) => isActiveTeamMember(owner, teamId))),
    Promise.all(
      agents.map(async (agent) =>
        usageHeld((await listPendingUserMessages(agent.ownerId, agent.sessionId))[0]),
      ),
    ),
  ])
  const rowOf = new Map(rows.map((row) => [row.sessionId, row]))
  const removed = new Set(owners.filter((_, i) => !members[i]))
  const runtimes = await botRuntimes(
    teamId,
    agents.map((agent) => ({ userId: agent.ownerId, ...rowOf.get(agent.sessionId) })),
  )
  // A run on this replica, else one the shared store knows, as the conversation list reads it.
  const local = agents.map((agent) => getLocalActiveAgentRun(agent.ownerId, agent.sessionId))
  const live = agents.map((_, i) => local[i] ?? runs[i] ?? null)
  const work = await working(chat, agents, rowOf, { local, shared: runs })

  return agents.map((agent, i) => ({
    ...agent,
    presence: explainPresence(
      botPresence({
        ownerRemoved: removed.has(agent.ownerId),
        runtime: runtimes[i] ?? null,
        busy: Boolean(live[i]),
        usageHold: holds[i],
      }),
      { owner: agent.ownerId === viewer.id, locale },
    ),
    ...(work[i] ? { runtimeState: work[i] } : {}),
  }))
}

/** Each agent's turn for this chat, or nothing: only the agents with a run are read. */
async function working(
  { teamId, channelId }: Chat,
  agents: Listed[],
  rowOf: Map<string, Pick<AgentConversation, 'claudeCodePreview'>>,
  { local, shared }: { local: (Run | null)[]; shared: (Run | null)[] },
): Promise<(ChannelAgentWork | undefined)[]> {
  const live = agents.map((_, i) => Boolean(local[i] ?? shared[i]))

  if (!live.includes(true)) return []
  const [states, runs] = await Promise.all([
    readRuntimeStates(
      teamId,
      agents.map((agent, i) =>
        live[i] ? liveAttachment(rowOf.get(agent.sessionId))?.openabSessionId : undefined,
      ),
    ),
    Promise.all(agents.map((agent, i) => answered(agent, local[i] ?? null, shared[i] ?? null))),
  ])

  return agents.map((_, i) => channelAgentWork(channelId, states[i], runs[i]))
}
