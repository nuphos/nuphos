import { z } from 'zod'

import { requireDeviceAccess } from '@/lib/agent/devices/box-access'
import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import {
  cancelRuntimeLogin,
  requireLoginInstance,
  startRuntimeLogin,
  submitRuntimeLoginCode,
} from '@/lib/claude-code-preview/runtime-login'
import { publicLogin, readRuntimeLogin } from '@/lib/claude-code-preview/runtime-login-store'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { assertSealedSettings, sealedOr } from '@/routes/agent/device-settings-sealed'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono, MiddlewareHandler } from 'hono'

const attemptSchema = z.object({ attemptId: z.string().uuid() }).strict()

/** Whether this person uses the computer; a Box's owner is whoever holds it now. */
async function managesComputer(userId: string, teamId: string, deviceId: string): Promise<boolean> {
  try {
    await requireDeviceAccess(userId, teamId, deviceId, 'use')

    return true
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return false
    throw error
  }
}

/**
 * Signing a team's agent in is an administrator's job. Those who manage a computer sign in its
 * agents themselves, a Box's new owner included, though its runtime id still names the
 * transport user; those who only use it do not. The endpoint resolution checks access again.
 */
export function loginRole(
  manages: typeof managesComputer = managesComputer,
): MiddlewareHandler<{ Variables: TeamAuthVariables }> {
  return async (c, next) => {
    const ref = parseLocalRuntimeId(c.req.param('runtimeId') ?? '')

    if (ref && (await manages(c.get('userId'), c.get('teamId'), ref.deviceId))) await next()
    else await requireTeamRole('ADMINISTRATOR')(c, next)
  }
}

export const requireLoginRole = loginRole()

export function registerRuntimeLoginRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  const router = createRouter('/teams/:teamId', teamScoped)

  router.handle('teams.agentRuntimes.login.create', requireLoginRole, async (c) => {
    c.header('Cache-Control', 'no-store')

    return c.json(
      await startRuntimeLogin(c.get('teamId'), c.req.param('runtimeId'), c.get('userId')),
      202,
    )
  })
  router.handle('teams.agentRuntimes.login.list', requireLoginRole, async (c) => {
    c.header('Cache-Control', 'no-store')
    await requireLoginInstance(c.get('teamId'), c.req.param('runtimeId'), c.get('userId'))

    return c.json(
      publicLogin(
        await readRuntimeLogin(c.get('teamId'), c.req.param('runtimeId'), c.get('userId')),
      ),
    )
  })
  router.handle(
    'teams.agentRuntimes.login.delete',
    requireLoginRole,
    zv('json', attemptSchema),
    async (c) => {
      await cancelRuntimeLogin(
        c.get('teamId'),
        c.req.param('runtimeId'),
        c.get('userId'),
        c.req.valid('json').attemptId,
      )

      return c.body(null, 204)
    },
  )
  router.handle(
    'teams.agentRuntimes.login.code.create',
    requireLoginRole,
    zv(
      'json',
      // Or sealed for the computer that signs in.
      sealedOr(
        attemptSchema,
        attemptSchema.extend({
          // A code, an address, a choice or a typed value; checked against the step.
          code: z
            .string()
            .trim()
            .min(1)
            .max(4096)
            .regex(/^[^\r\n]+$/u),
        }),
      ),
    ),
    async (c) => {
      c.header('Cache-Control', 'no-store')
      const { attemptId, ...answer } = c.req.valid('json')

      await assertSealedSettings(c.get('teamId'), answer)

      return c.json(
        await submitRuntimeLoginCode(
          c.get('teamId'),
          c.req.param('runtimeId'),
          c.get('userId'),
          attemptId,
          'sealed' in answer ? answer.sealed : answer.code,
        ),
      )
    },
  )
}
