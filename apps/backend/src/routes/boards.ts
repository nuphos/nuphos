import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { artifactSourceSchema, reuseArtifactBoard } from '@/lib/agent/board-artifact-source'
import { placeBoard } from '@/lib/agent/board-folder-placement'
import { anchorSchema, boardsInScope, moveInOrder } from '@/lib/agent/board-order'
import { isBot } from '@/lib/agent/db/access'
import { agentConversations } from '@/lib/agent/db/shared'
import { creatorInTeam } from '@/lib/boards/holder'
import { ACCESS_PROJECTION, canReadBoard, readableFilter } from '@/lib/boards/visibility'
import { boardPage } from '@/lib/dashboards/board-page'
import { currentMemberIds } from '@/lib/dashboards/members'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { boards } from '@/models/boards'

import {
  assertAnchorReadable,
  boardFilter,
  boardNotFound,
  checkBoard,
  loadBoard,
  sharingOf,
  sharingSchema,
  sharingUpdate,
  viewerOf,
} from './board-access'
import { boardItemsRoutes } from './board-items'
import { boardRunnersRoutes } from './board-runners'

import type { BoardContext } from './board-access'
import type { BoardViewer } from '@/lib/boards/visibility'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { Board } from '@/models/boards'

const boardSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    html: z.string().max(500_000),
    botId: z.string().min(1).max(128).nullable().optional(),
    folderId: z
      .string()
      .regex(/^[0-9a-f]{24}$/iu)
      .toLowerCase()
      .nullable()
      .optional(),
    ...sharingSchema,
  })
  .strict()
// Only a save from an artifact sets the source; metadata edits never change it.
const createSchema = boardSchema.extend({ source: artifactSourceSchema.optional() }).strict()
const metadataSchema = boardSchema.partial().refine((input) => Object.keys(input).length > 0)
const positionSchema = z
  .object({ before: anchorSchema, folderId: anchorSchema.optional() })
  .strict()

export const boardsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

boardsRoutes.use('*', bodyLimit({ maxSize: 4 * 1024 * 1024 }))
boardsRoutes.route('/:boardId/items', boardItemsRoutes)
boardsRoutes.route('/:boardId/runners', boardRunnersRoutes)

type BoardSummaryFields = Omit<Board, 'teamId' | 'html' | 'items' | 'runners' | 'deletedAt'>

function summary(board: BoardSummaryFields, viewer: BoardViewer, inTeam: boolean) {
  return {
    id: board._id.toHexString(),
    title: board.title,
    botId: board.botId,
    folderId: board.folderId ?? null,
    position: board.position ?? null,
    pinnedAt: board.pinnedAt ?? null,
    source: board.source ?? null,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    ...sharingOf(board, viewer, inTeam),
  }
}

async function checkBot(c: BoardContext, botId: string | null | undefined) {
  if (!botId) return
  const bot = await agentConversations().findOne(
    { teamId: c.get('teamId'), userId: c.get('userId'), sessionId: botId },
    { projection: { kind: 1, avatar: 1 } },
  )

  if (!bot || !isBot(bot)) throw new AppError(404, 'bot_not_found', 'Bot not found')
}

boardsRoutes.get('/', async (c) => {
  const teamId = c.get('teamId')
  const viewer = viewerOf(c)
  const admin = viewer.role === 'ADMINISTRATOR'
  const rows = await boards()
    .find({ teamId, deletedAt: { $exists: false }, ...(admin ? {} : readableFilter(viewer)) })
    .project<BoardSummaryFields & Pick<Board, 'runners'>>({
      title: 1,
      botId: 1,
      folderId: 1,
      position: 1,
      pinnedAt: 1,
      source: 1,
      createdAt: 1,
      updatedAt: 1,
      ...ACCESS_PROJECTION,
      'runners.id': 1,
    })
    .sort({ updatedAt: -1 })
    .toArray()
  // An Administrator holds the boards of those no longer in the team, so only they need the members.
  const members = admin ? await currentMemberIds(parseObjectId(teamId, 'teamId')) : undefined
  const listed = await Promise.all(
    rows.map(async (row) => ({ row, inTeam: await creatorInTeam(teamId, row, viewer, members) })),
  )

  return c.json({
    boards: listed
      .filter(({ row, inTeam }) => canReadBoard(row, viewer, inTeam))
      .map(({ row, inTeam }) => ({
        ...summary(row, viewer, inTeam),
        runnerCount: row.runners?.length ?? 0,
      })),
  })
})

boardsRoutes.post('/', zv('json', createSchema), async (c) => {
  const { visibility = 'team', members, ...input } = c.req.valid('json')
  const teamId = c.get('teamId')
  const viewer = viewerOf(c)

  await checkBot(c, input.botId)
  // Saving an artifact again updates its Board, unless the caller may not change that Board.
  const saved = await reuseArtifactBoard(teamId, viewer, input)

  if (saved) {
    const inTeam = await creatorInTeam(teamId, saved, viewer)

    return c.json({ ...summary(saved, viewer, inTeam), html: saved.html, updated: true })
  }
  // A new board is its creator's to share: the team's takes a team write role.
  const sharing = await sharingUpdate(
    teamId,
    { createdBy: viewer.userId, visibility },
    viewer,
    { visibility, members },
    true,
  )

  const now = new Date()
  const board: Board = {
    ...input,
    ...sharing?.set,
    _id: new ObjectId(),
    teamId,
    botId: input.botId ?? null,
    items: [],
    createdAt: now,
    updatedAt: now,
  }

  await placeBoard(board.teamId, board.folderId, (session) =>
    boards().insertOne(board, { session }),
  )

  // The caller holds the board they just created.
  return c.json({ ...summary(board, viewer, true), html: board.html }, 201)
})

boardsRoutes.get('/:boardId', async (c) => {
  const { board, viewer, inTeam } = await loadBoard(c)

  return c.json({ ...summary(board, viewer, inTeam), html: await boardPage(board) })
})

boardsRoutes.patch('/:boardId', zv('json', metadataSchema), async (c) => {
  const { visibility, members, ...input } = c.req.valid('json')
  // The title, page, Bot and folder take an editor; who sees the board takes its holder.
  const { access, viewer, inTeam } = await checkBoard(
    c,
    Object.keys(input).length ? 'edit' : 'read',
  )
  const filter = boardFilter(c)
  const sharing = await sharingUpdate(
    filter.teamId,
    access,
    viewer,
    { visibility, members },
    inTeam,
  )

  await checkBot(c, input.botId)
  const unset: { position?: ''; members?: '' } = { ...sharing?.unset }

  // A board moved to another folder joins the end of that folder's order.
  if ('folderId' in input) unset.position = ''
  const board = await placeBoard(filter.teamId, input.folderId, (session) =>
    boards().findOneAndUpdate(
      filter,
      {
        $set: { ...input, ...sharing?.set },
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
        $currentDate: { updatedAt: true },
      },
      { returnDocument: 'after', session },
    ),
  )

  if (!board) throw boardNotFound()

  // Whoever just shared the board holds it, so their own membership is not in question.
  return c.json({
    ...summary(board, viewer, Boolean(sharing) || inTeam),
    html: await boardPage(board),
  })
})

boardsRoutes.delete('/:boardId', async (c) => {
  await checkBoard(c, 'delete')
  // Who could see the board stays, so only they hear that it is gone.
  const result = await boards().updateOne(boardFilter(c), {
    $set: { title: '', html: '', items: [], runners: [], botId: null, folderId: null },
    $unset: { position: '', pinnedAt: '' },
    $currentDate: { deletedAt: true, updatedAt: true },
  })

  if (!result.matchedCount) throw boardNotFound()

  return c.body(null, 204)
})

boardsRoutes.put('/:boardId/position', zv('json', positionSchema), async (c) => {
  const { before, folderId } = c.req.valid('json')
  const filter = boardFilter(c)

  await checkBoard(c, 'edit')
  await assertAnchorReadable(c, before)
  const current = await boards().findOne(filter, { projection: { folderId: 1 } })

  if (!current) throw boardNotFound()
  const moving = folderId !== undefined
  const scope = { teamId: filter.teamId, folderId: moving ? folderId : (current.folderId ?? null) }

  await moveInOrder(scope, filter._id.toHexString(), before, async (position, session) => {
    // Without a folderId the board must still be where it was read, or its new
    // position would be measured against a list it has since left.
    const where = moving ? filter : { ...filter, ...boardsInScope(scope) }
    const result = await boards().updateOne(
      where,
      { $set: { position, ...(moving ? { folderId } : {}) } },
      { session },
    )

    return result.matchedCount > 0
  })
  const { board, viewer, inTeam } = await loadBoard(c)

  return c.json(summary(board, viewer, inTeam))
})

boardsRoutes.put('/:boardId/pin', async (c) => {
  await checkBoard(c, 'edit')
  // Pinning twice keeps the first time, so the pinned list keeps its order.
  await boards().updateOne(
    { ...boardFilter(c), pinnedAt: { $exists: false } },
    { $currentDate: { pinnedAt: true } },
  )
  const { board, viewer, inTeam } = await loadBoard(c)

  return c.json(summary(board, viewer, inTeam))
})

boardsRoutes.delete('/:boardId/pin', async (c) => {
  await checkBoard(c, 'edit')
  await boards().updateOne(boardFilter(c), { $unset: { pinnedAt: '' } })
  const { board, viewer, inTeam } = await loadBoard(c)

  return c.json(summary(board, viewer, inTeam))
})
