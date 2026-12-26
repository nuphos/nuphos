import { z } from 'zod'

import {
  listRuntimeFiles,
  readRuntimeFile,
  shareRuntimeFile,
} from '@/lib/claude-code-preview/runtime-file'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

export function registerRuntimeFileRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  const router = createRouter('/teams/:teamId', teamScoped)

  router.handle(
    'teams.agentRuntimes.files.content.list',
    zv(
      'query',
      z.object({
        sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
        path: z.string().min(1).max(4096),
      }),
    ),
    async (c) => {
      const { sessionId, path } = c.req.valid('query')

      c.header('Cache-Control', 'no-store')

      return c.json(
        await readRuntimeFile(
          c.get('teamId'),
          c.get('userId'),
          c.req.param('runtimeId'),
          sessionId,
          path,
        ),
      )
    },
  )
  router.handle(
    'teams.agentRuntimes.files.list',
    zv(
      'query',
      z.object({
        sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
        path: z.string().min(1).max(4096),
      }),
    ),
    async (c) => {
      const { sessionId, path } = c.req.valid('query')

      c.header('Cache-Control', 'no-store')

      return c.json(
        await listRuntimeFiles(
          c.get('teamId'),
          c.get('userId'),
          c.req.param('runtimeId'),
          sessionId,
          path,
        ),
      )
    },
  )
  // A file too large for the inline preview, moved through the transfer store.
  router.handle(
    'teams.agentRuntimes.files.transfer.create',
    zv(
      'json',
      z.object({
        sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
        path: z.string().min(1).max(4096),
        maxBytes: z.number().int().positive().optional(),
      }),
    ),
    async (c) => {
      const { sessionId, path, maxBytes } = c.req.valid('json')

      return c.json(
        await shareRuntimeFile(
          c.get('teamId'),
          c.get('userId'),
          c.req.param('runtimeId'),
          sessionId,
          path,
          maxBytes,
        ),
        201,
      )
    },
  )
}
