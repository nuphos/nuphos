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
import { getTeamMembership } from '@/lib/identity'
import { createRouter } from '@/routes/registry/router'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

import type { BoardViewer } from '@/lib/boards/visibility'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

type AgentContext = Context<{ Variables: AuthVariables }>

const router = createRouter('/agent', agent)

const pinBody = z.object({ teamId: z.string().optional() }).strict()

/**
 * The team's Bot behind this chat, for someone who may see it; 404 for a Task. A public Bot is
 * the whole team's to see. A private one is its owner's alone, so to anyone else it is not there.
 * The caller comes back as a Board viewer: each pin shows only to those who can read its Board.
 */
async function teamBotOf(c: AgentContext, bodyTeamId?: string) {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, bodyTeamId))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const userId = c.get('userId')
  const membership = await getTeamMembership(userId, teamId)

  if (!membership) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const bot = await teamBot(c.req.param('sessionId') ?? '', teamId)

  if (!bot || (!bot.public && bot.userId !== userId))
    throw new AppError(404, 'not_found', 'Bot not found')
  const viewer: BoardViewer = { userId, role: membership.role }

  return { bot, teamId, viewer }
}

// The Boards pinned to a Bot's details that the caller can read, for everyone who can open the Bot.
router.handle('agent.conversations.pinnedBoards.list', async (c) => {
  const { bot, teamId, viewer } = await teamBotOf(c)

  return c.json({ boards: await pinnedBoards(teamId, bot.pinnedBoardIds ?? [], viewer) })
})

async function changePin(c: AgentContext, pinned: boolean) {
  const body = pinBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'Unknown field')
  const { bot, teamId, viewer } = await teamBotOf(c, body.data.teamId)
  const { userId } = viewer

  // Readers see the pins; only the Bot's owner changes them, as with its face and instructions.
  if (bot.userId !== userId) throw new AppError(404, 'not_found', 'Bot not found')
  const boardId = c.req.param('boardId') ?? ''

  // A Board the owner cannot read is not there to pin.
  if (
    pinned &&
    (!ObjectId.isValid(boardId) || !(await pinnedBoards(teamId, [boardId], viewer)).length)
  )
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

  return c.json({ boards: await pinnedBoards(teamId, next, viewer) })
}

router.handle('agent.conversations.pinnedBoards.put', (c) => changePin(c, true))
router.handle('agent.conversations.pinnedBoards.delete', (c) => changePin(c, false))
