import { botDirectChatMessages, botDirectChats } from '@/lib/agent/bot-direct-chats'
import { AppError } from '@/lib/errors'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

// A Bot's owner sees who messaged it directly and reads those chats, without writing in them (#5683).
agent.get('/conversations/:sessionId/direct-chats', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const chats = await botDirectChats(c.req.param('sessionId'), c.get('userId'), teamId)

  if (!chats) throw new AppError(404, 'not_found', 'Bot not found')

  return c.json({ chats })
})

agent.get('/conversations/:sessionId/direct-chats/:chatId', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const messages = await botDirectChatMessages(
    c.req.param('sessionId'),
    c.get('userId'),
    teamId,
    c.req.param('chatId'),
  )

  if (!messages) throw new AppError(404, 'not_found', 'Chat not found')

  return c.json({ messages })
})
