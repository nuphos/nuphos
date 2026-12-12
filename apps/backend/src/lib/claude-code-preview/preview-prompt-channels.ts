// The channels a conversation is in. They change while its session runs, so they lead each
// turn (`withPageContext`) rather than sit in the system prompt a running agent reads once (#6232).

import { FIRST_POST_LINE, OWNER_QUESTION_LINE } from '@/lib/agent/db/channel-notes'
import { agentConversations } from '@/lib/agent/db/shared'

/** The channels this conversation is in, Slack's marked. */
export async function channelsOf(sessionId: string) {
  return agentConversations()
    .find({ kind: 'channel', agentSessionIds: sessionId, archivedAt: { $exists: false } })
    .project<{ sessionId: string; external?: string }>({ _id: 0, sessionId: 1, external: 1 })
    .toArray()
}

// Ids only: a title is free text the channel's creator, maybe not the owner, chose.
const ids = (list: { sessionId: string }[]) => list.map((channel) => channel.sessionId).join(', ')

/** The channels this conversation is in as the turn starts, for the turn's lead. */
export async function channelsLine(sessionId: string): Promise<string | undefined> {
  const channels = await channelsOf(sessionId)

  if (channels.length === 0) return undefined
  const slack = channels.filter((channel) => channel.external)

  return [
    `Channels you are in: ${ids(channels)}.`,
    slack.length ? `Slack channels among them: ${ids(slack)}.` : '',
    'Only channel_post reaches the people there.',
    // The rules most often lost once the system prompt is compacted or never given (#6575, #6725).
    FIRST_POST_LINE,
    OWNER_QUESTION_LINE,
  ]
    .filter(Boolean)
    .join(' ')
}
