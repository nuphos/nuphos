import { ObjectId } from 'mongodb'
import { z } from 'zod'

import {
  forgetDeletedPins,
  MAX_PINNED_BOARDS,
  pinnedBoards,
  setBotPinnedBoard,
  teamBot,
} from '@/lib/agent/db'
import { AppError } from '@/lib/errors'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

type AgentContext = Context<{ Variables: AuthVariables }>

const pinBody = z.object({ teamId: z.string().optional() }).strict()

/**
 * The team's Bot behind this chat; 404 for a Task. Its pins are Boards every member can list,
 * so every member sees them, even one who cannot read the Bot's own chat.
 */
async function teamBotOf(c: AgentContext, bodyTeamId?: string) {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, bodyTeamId))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const bot = await teamBot(c.req.param('sessionId') ?? '', teamId)

  if (!bot) throw new AppError(404, 'not_found', 'Bot not found')

  return { bot, teamId }
}

// The Boards pinned to a Bot's details, for everyone who can open the Bot.
agent.get('/conversations/:sessionId/pinned-boards', async (c) => {
  const { bot, teamId } = await teamBotOf(c)

  return c.json({ boards: await pinnedBoards(teamId, bot.pinnedBoardIds ?? []) })
})

async function changePin(c: AgentContext, pinned: boolean) {
  const body = pinBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'Unknown field')
  const { bot, teamId } = await teamBotOf(c, body.data.teamId)
  const userId = c.get('userId')

  // Readers see the pins; only the Bot's owner changes them, as with its face and instructions.
  if (bot.userId !== userId) throw new AppError(404, 'not_found', 'Bot not found')
  const boardId = c.req.param('boardId') ?? ''

  if (pinned && (!ObjectId.isValid(boardId) || !(await pinnedBoards(teamId, [boardId])).length))
    throw new AppError(404, 'not_found', 'Board not found')
  if (pinned) await forgetDeletedPins(bot.sessionId, teamId, bot.pinnedBoardIds ?? [])
  if (!(await setBotPinnedBoard(bot.sessionId, userId, teamId, boardId, pinned)))
    throw new AppError(
      409,
      'pin_limit',
      `A Bot can pin at most ${String(MAX_PINNED_BOARDS)} Boards; unpin one first`,
    )

  const ids = bot.pinnedBoardIds ?? []
  let next = ids.filter((id) => id !== boardId)

  if (pinned) next = ids.includes(boardId) ? ids : [...ids, boardId]

  return c.json({ boards: await pinnedBoards(teamId, next) })
}

agent.put('/conversations/:sessionId/pinned-boards/:boardId', (c) => changePin(c, true))
agent.delete('/conversations/:sessionId/pinned-boards/:boardId', (c) => changePin(c, false))
