import { descendantSessionIds, NOT_A_CHANNEL, setConversationArchived } from './archive'
import { agentConversations } from './shared'

import type { ArchiveActor, ArchiveUnit } from './archive'
import type { AgentConversation } from './shared'

/**
 * A shared Task out of one member's lists, or back; it stays as it is for everyone
 * else. Its threads move with it as `setTreeArchived` moves them, and a thread
 * coming back brings back the Tasks above it, so no list shows it without them.
 */
export async function setMemberArchived(
  sessionId: string,
  userId: string,
  archived: boolean,
): Promise<void> {
  const field = `memberArchivedAt.${userId}`
  const conversation = await agentConversations().findOne(
    { sessionId },
    { projection: { userId: 1, teamId: 1, parentSessionId: 1, memberArchivedAt: 1 } },
  )

  if (!conversation) return
  const at = conversation.memberArchivedAt?.[userId]
  const descendants = await descendantSessionIds(sessionId, {
    userId: conversation.userId,
    teamId: conversation.teamId ?? { $exists: false },
    ...(archived ? NOT_A_CHANNEL : {}),
  })

  if (archived) {
    await agentConversations().updateMany(
      { sessionId: { $in: [sessionId, ...descendants] }, [field]: { $exists: false } },
      { $set: { [field]: at ?? new Date() } },
    )

    return
  }
  if (at) {
    await agentConversations().updateMany(
      { sessionId: { $in: descendants }, [field]: at },
      { $unset: { [field]: '' } },
    )
  }
  for (let id: string | undefined = sessionId; id;) {
    const row: Pick<AgentConversation, 'parentSessionId'> | null =
      await agentConversations().findOneAndUpdate(
        { sessionId: id, [field]: { $exists: true } },
        { $unset: { [field]: '' } },
        { projection: { parentSessionId: 1 } },
      )

    id = row?.parentSessionId
  }
}

/**
 * Archive or restore as `userId`, as the app's Archive does: the owner moves the
 * conversation and what moves with it, anyone else in a Task only their own
 * view. Null when they may do neither, as for someone viewing a group chat.
 */
export async function archiveConversationAs(
  conversation: Pick<AgentConversation, 'sessionId' | 'userId' | 'kind' | 'participantIds'>,
  actor: ArchiveActor & { userId: string },
  archived: boolean,
): Promise<ArchiveUnit | null> {
  const { userId } = actor

  if (conversation.userId === userId) {
    return await setConversationArchived(conversation.sessionId, archived, actor)
  }
  if (conversation.kind === 'channel' || !conversation.participantIds?.includes(userId)) return null
  await setMemberArchived(conversation.sessionId, userId, archived)

  return { sessionIds: [conversation.sessionId] }
}
