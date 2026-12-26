// File-transfer routes. Mounted twice with the same handlers:
//   - team-scoped (Desktop):  /teams/:teamId/file-transfers
//   - agent-scoped (sandbox): /agent-sessions/:sid/teams/:teamId/file-transfers
//
// The agent mount injects `transferSessionId` so groups created from a turn
// are scoped to that conversation; the team mount leaves it undefined.

import { Hono } from 'hono'
import { z } from 'zod'

import { getReadableConversation } from '@/lib/agent/db'
import { AppError } from '@/lib/errors'
import {
  createTransfer,
  finalizeTransfer,
  getTransferGroup,
  listTransferGroups,
  resolveDownloads,
} from '@/lib/file-transfer/service'
import { getTeamMembership } from '@/lib/identity'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamMember } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { TransferScope } from '@/lib/file-transfer/service'
import type { AuthVariables, TeamAuthVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'
import type { MiddlewareHandler } from 'hono'

export type FileTransferVariables = TeamAuthVariables & {
  // Set by the agent-session mount; undefined for team-level (Desktop) calls.
  transferSessionId?: string
}

const fileIntentSchema = z.object({
  fileName: z.string().trim().min(1).max(512),
  relPath: z.string().trim().min(1).max(1024).optional(),
  size: z.number().int().positive(),
  contentType: z.string().trim().min(1).max(255).nullish(),
})

const createSchema = z
  .object({
    direction: z.enum(['upload', 'download']),
    label: z.string().trim().min(1).max(255).optional(),
    files: z.array(fileIntentSchema).min(1),
  })
  .strict()

function scopeOf(c: {
  get: <K extends keyof FileTransferVariables>(k: K) => FileTransferVariables[K]
}): TransferScope {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const userId = c.get('userId')
  const sessionId = c.get('transferSessionId')

  return { teamId, userId, ...(sessionId ? { sessionId } : {}) }
}

type FileTransfersPrefix =
  '/teams/:teamId/file-transfers' | '/agent-sessions/:sessionId/teams/:teamId/file-transfers'

/** The area of the route ids: the team's own path, or the same routes under a conversation. */
type FileTransfersArea = 'teams.fileTransfers' | 'agentSessions.teams.fileTransfers'

function registerFileTransferRoutes(
  router: Router<FileTransfersPrefix, { Variables: FileTransferVariables }>,
  area: FileTransfersArea,
): void {
  router.use(requireTeamMember())

  // Create a transfer group + presigned PUT URLs (producer side).
  router.handle(`${area}.create`, zv('json', createSchema), async (c) => {
    const { direction, files, label } = c.req.valid('json')
    const result = await createTransfer(scopeOf(c), direction, files, label)

    return c.json(result, 201)
  })

  // List download groups for this scope (e.g. files an agent produced in the
  // conversation). Must be declared before '/:groupId' so "downloads" isn't
  // parsed as a group id.
  router.handle(`${area}.downloads.list`, async (c) => {
    const groups = await listTransferGroups(scopeOf(c), 'download')

    return c.json({ groups })
  })

  // Confirm produced objects exist; set per-file + group status.
  router.handle(`${area}.finalize.create`, async (c) => {
    const result = await finalizeTransfer(scopeOf(c), c.req.param('groupId'))

    return c.json(result)
  })

  // Group metadata + per-file status (no download URLs).
  router.handle(`${area}.get`, async (c) => {
    const result = await getTransferGroup(scopeOf(c), c.req.param('groupId'))

    return c.json(result)
  })

  // Presigned GET URLs for every ready file (consumer side).
  router.handle(`${area}.download.list`, async (c) => {
    const result = await resolveDownloads(scopeOf(c), c.req.param('groupId'))

    return c.json(result)
  })
}

const teamRouter = createRouter(
  '/teams/:teamId/file-transfers',
  new Hono<{ Variables: FileTransferVariables }>(),
)

registerFileTransferRoutes(teamRouter, 'teams.fileTransfers')

export const fileTransfersRoutes = teamRouter.mount()

export const sessionFileTransfersRouter = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/file-transfers',
  new Hono<{ Variables: FileTransferVariables }>(),
)

registerFileTransferRoutes(sessionFileTransfersRouter, 'agentSessions.teams.fileTransfers')

// A conversation's file cards for anyone who may read it (#6237). Mounted on
// the agent-session router ahead of its owner gate, which guards the credential
// routes: this returns metadata only, for a conversation the caller can already
// open. Runtime and panel tokens keep the owner path, and so does every method
// but GET (Hono answers HEAD from the GET route).
export const readerDownloads: MiddlewareHandler<{
  Variables: AuthVariables & { agent?: unknown; previewConversationOwnerUserId?: string }
}> = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next()
  if (c.get('agent') || c.get('previewConversationOwnerUserId')) return next()
  const userId = c.get('userId')
  const teamId = parseObjectId(c.req.param('teamId') ?? '', 'teamId')
  const sessionId = c.req.param('sessionId') ?? ''

  if (!(await getTeamMembership(userId, teamId.toHexString()))) {
    throw new AppError(403, 'forbidden', 'You are not a member of this team')
  }
  if (!(await getReadableConversation(sessionId, userId, teamId.toHexString()))) {
    throw new AppError(403, 'forbidden', 'Session not found or not readable by caller')
  }

  return c.json({ groups: await listTransferGroups({ teamId, userId, sessionId }, 'download') })
}
