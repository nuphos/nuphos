// Each agent in a chat with its presence (#3308), so the chat can say why one is not
// answering and its member list can show who can reply, whoever's agent it is.
import { logError } from '@/lib/observability'

import { botPresence, botRuntimes } from './bot-presence'
import { explainPresence, presenceLocale } from './bot-presence-message'
import { agentConversations } from './db/shared'
import { isActiveTeamMember } from './devices/store'
import { usageHeld } from './pending-message-types'
import { listPendingUserMessages } from './pending-queue'
import { getLocalActiveAgentRun } from './run-admission'
import { getActiveAgentRunsForSessions } from './run-store'

import type { ExplainedBotPresence } from './bot-presence-message'
import type { AgentConversation } from './db/shared'

type Listed = { sessionId: string; ownerId: string }

/** Who reads the presence: its text is in their language, and only an owner gets a fix. */
export type PresenceViewer = { id: string; acceptLanguage?: string }

/** The agents as they are when their presence cannot be read: the chat still lists them. */
export async function withPresence<T extends Listed>(
  teamId: string | undefined,
  agents: T[],
  viewer: PresenceViewer,
): Promise<(T & { presence?: ExplainedBotPresence })[]> {
  if (!teamId || agents.length === 0) return agents

  return presences(teamId, agents, viewer).catch((error: unknown) => {
    logError('agent.channel.presence_failed', error, { team_id: teamId })

    return agents
  })
}

async function presences<T extends Listed>(teamId: string, agents: T[], viewer: PresenceViewer) {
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

  return agents.map((agent, i) => ({
    ...agent,
    presence: explainPresence(
      botPresence({
        ownerRemoved: removed.has(agent.ownerId),
        runtime: runtimes[i] ?? null,
        // A run on this replica, else one the shared store knows, as the conversation list reads it.
        busy: Boolean(getLocalActiveAgentRun(agent.ownerId, agent.sessionId) ?? runs[i]),
        usageHold: holds[i],
      }),
      { owner: agent.ownerId === viewer.id, locale },
    ),
  }))
}
