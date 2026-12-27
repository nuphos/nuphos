import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import {
  appendConversationMessages,
  getReadableConversation,
  renameConversation,
} from '@/lib/agent/db'
import { isBotChat } from '@/lib/agent/db/archive'
import { conversationParticipantIds } from '@/lib/agent/db/participants'
import { systemSender } from '@/lib/agent/message-metadata'
import { AppError } from '@/lib/errors'
import { isEnvelope } from '@/lib/identity/encryption'

import { buildConversationOwnerMap } from './conversation-view'
import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

agent.patch('/conversations/:sessionId/title', async (c) => {
  const body = await c.req.json<Record<string, unknown>>()
  const title = z.string().trim().min(1).max(120).safeParse(body.title)

  if (!title.success)
    throw new AppError(400, 'invalid_request', 'Title must contain 1–120 characters')
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))
  const chat = await getReadableConversation(sessionId, userId, teamId)
  // Any member of a group chat renames it as its owner would; a Task or a Bot stays its owner's.
  const groupChat =
    chat?.kind === 'channel' &&
    !isBotChat(chat) &&
    conversationParticipantIds(chat).includes(userId)
      ? chat
      : null
  const previousTitle = groupChat?.title
  const found = await renameConversation(sessionId, groupChat?.userId ?? userId, teamId, title.data)

  if (!found) throw new AppError(404, 'not_found', 'Conversation not found')
  if (groupChat && teamId && previousTitle !== title.data)
    await announceRename(groupChat, userId, teamId, title.data)

  return c.json({ title: title.data })
})

/** The chat says who renamed it. An end-to-end encrypted title stays off the line. */
async function announceRename(
  chat: { sessionId: string; userId: string },
  actorId: string,
  teamId: string,
  title: string,
) {
  const name = (await buildConversationOwnerMap(teamId, [actorId])).get(actorId)?.name ?? 'Someone'
  // Annotated, so the guard does not narrow the title to never on the readable side.
  const sealed: boolean = isEnvelope(title)

  await appendConversationMessages({
    sessionId: chat.sessionId,
    userId: chat.userId,
    teamId,
    messages: [
      {
        id: randomUUID(),
        role: 'user',
        parts: [
          {
            type: 'text',
            text: sealed ? `${name} renamed the chat.` : `${name} renamed the chat to "${title}".`,
          },
        ],
        metadata: systemSender({ kind: 'nuphos', subkind: 'chat' }, 'Nuphos'),
      },
    ],
  })
}
