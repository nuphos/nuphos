import { botGuestChatMessages, botGuestChats } from '@/lib/agent/bot-guest-chats'
import { AppError } from '@/lib/errors'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

// A Bot's owner sees the chats teammates brought it into without them, and reads them without writing (#5683).
agent.get('/conversations/:sessionId/guest-chats', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const chats = await botGuestChats(c.req.param('sessionId'), c.get('userId'), teamId)

  if (!chats) throw new AppError(404, 'not_found', 'Bot not found')

  return c.json({ chats })
})

agent.get('/conversations/:sessionId/guest-chats/:chatId', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const messages = await botGuestChatMessages(
    c.req.param('sessionId'),
    c.get('userId'),
    teamId,
    c.req.param('chatId'),
  )

  if (!messages) throw new AppError(404, 'not_found', 'Chat not found')

  return c.json({ messages })
})
