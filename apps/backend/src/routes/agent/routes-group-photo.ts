import { agentConversations, getReadableConversation } from '@/lib/agent/db'
import { isBotChat } from '@/lib/agent/db/archive'
import { AppError } from '@/lib/errors'
import { renderAvatar } from '@/lib/identity/avatar-upload'
import { avatarBodyLimit } from '@/routes/auth'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

type PhotoContext = Context<{ Variables: AuthVariables }, '/conversations/:sessionId/group-photo'>

const path = '/conversations/:sessionId/group-photo'

// A small inline thumbnail travels only in authorized chat responses. Putting it
// on the conversation makes replacement/removal atomic and uses its change stream.
async function changeGroupPhoto(c: PhotoContext, upload: boolean) {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const chat = await getReadableConversation(sessionId, userId, teamId)

  if (
    !teamId ||
    chat?.kind !== 'channel' ||
    chat.external ||
    chat.userId !== userId ||
    c.get('cliToken')?.botSessionId ||
    isBotChat(chat)
  )
    throw new AppError(404, 'not_found', 'Group chat not found')

  const photo = upload
    ? Buffer.from(await renderAvatar(new Uint8Array(await c.req.arrayBuffer()), 96)).toString(
        'base64',
      )
    : null
  // Match the group-defining fields again in case its membership changes
  // while the image is being decoded.
  const result = await agentConversations().updateOne(
    {
      _id: chat._id,
      sessionId,
      userId,
      teamId,
      kind: 'channel',
      title: chat.title,
      group: chat.group ?? { $exists: false },
      agentSessionIds: chat.agentSessionIds ?? { $exists: false },
      participantIds: chat.participantIds ?? { $exists: false },
    },
    photo ? { $set: { groupPhoto: photo } } : { $unset: { groupPhoto: '' } },
  )

  if (!result.matchedCount) throw new AppError(409, 'conflict', 'Group chat changed. Try again.')

  return c.json({ groupPhoto: photo })
}

agent.put(path, avatarBodyLimit, (c) => changeGroupPhoto(c, true))
agent.delete(path, (c) => changeGroupPhoto(c, false))
