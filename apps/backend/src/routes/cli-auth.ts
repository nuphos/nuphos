import { createHash } from 'node:crypto'

import { Hono } from 'hono'
import { z } from 'zod'

import { config } from '@/config'
import { getConversationBySessionId } from '@/lib/agent/db'
import { isLiveBotOf } from '@/lib/agent/db/read-state'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { trustedAvatarURL } from '@/lib/identity/avatar-url'
import {
  listCliTokens,
  mintCliToken,
  revokeCliToken,
  updateAgentProfile,
} from '@/lib/identity/cli-tokens'
import {
  decideDeviceLogin,
  findPendingDeviceLogin,
  pollDeviceLogin,
  startDeviceLogin,
} from '@/lib/identity/device-login'
import { deviceGuessQuota, redisQuota } from '@/lib/identity/device-login-quota'
import { clientIp } from '@/lib/request-origin'
import { zv } from '@/lib/validate'
import { requireAuth } from '@/middleware/auth'
import { avatarBodyLimit } from '@/routes/auth'
import { DEVICE_PAGE_PATH } from '@/routes/device-approval'
import { createRouter } from '@/routes/registry/router'

import type { Quota } from '@/lib/identity/device-login-quota'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

function verificationUri(): string {
  const origin = new URL(config.auth.publicBaseUrl).origin

  return ['https://api.nuphos.ai', 'https://nuphos.ai'].includes(origin)
    ? 'https://nuphos.ai/device'
    : `${config.auth.publicBaseUrl}${DEVICE_PAGE_PATH}`
}

const agentFields = {
  name: z.string().trim().min(1).max(64),
  teamId: z.string().regex(/^[a-f\d]{24}$/),
  avatarUrl: z
    .string()
    .optional()
    .refine((v) => v === undefined || trustedAvatarURL(v) !== undefined, 'Unsupported avatar URL'),
}

const decisionSchema = z.discriminatedUnion('decision', [
  z.object({ userCode: z.string(), decision: z.literal('deny') }),
  z.object({ userCode: z.string(), decision: z.literal('personal') }),
  z.object({ userCode: z.string(), decision: z.literal('agent'), ...agentFields }),
])

function hashed(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

/**
 * `/auth/device*`: device sign-in (see `lib/identity/device-login.ts`).
 * `/auth/cli-tokens*`: the signed-in user's CLI and agent tokens. Which token
 * kinds may call what is decided in `requireAuth` (`cliTokenDenied`).
 */
export function createCliAuthRoutes(quota: Quota = redisQuota) {
  const router = createRouter('/auth', new Hono<{ Variables: AuthVariables }>())

  router.handle('auth.device.create', async (c) => {
    const ip = clientIp(c)

    if (!(await quota(`device-login:ip:${hashed(ip ?? 'unknown')}`, 20, 3600))) {
      throw new AppError(429, 'rate_limited', 'Too many sign-in requests; try again later')
    }
    const body = (await c.req.json().catch(() => ({}))) as { clientName?: unknown }
    const started = await startDeviceLogin({ clientName: body.clientName, requesterIp: ip })

    return c.json({
      ...started,
      verificationUri: verificationUri(),
    })
  })

  router.handle('auth.device.token.create', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { deviceCode?: unknown }
    const result = await pollDeviceLogin(body.deviceCode)

    switch (result.status) {
      case 'pending':
        throw new AppError(409, 'authorization_pending', 'Waiting for approval')
      case 'slow_down':
        throw new AppError(429, 'slow_down', 'Polling too fast')
      case 'denied':
        throw new AppError(403, 'access_denied', 'The sign-in was denied')
      case 'expired':
        throw new AppError(400, 'expired_token', 'This sign-in code has expired; start again')
      case 'approved':
        return c.json({ token: result.token, user: result.user, cliToken: result.cliToken })
    }
  })

  // The approval page: what is asking, then the decision. A session only (`cliTokenDenied`).
  router.handle('auth.device.approve.list', requireAuth, async (c) => {
    await deviceGuessQuota(c.get('userId'), quota)
    const pending = await findPendingDeviceLogin(c.req.query('userCode'))

    if (!pending) throw new AppError(404, 'invalid_user_code', 'This code is wrong or has expired')

    return c.json(pending)
  })

  router.handle(
    'auth.device.approve.create',
    requireAuth,
    zv('json', decisionSchema),
    async (c) => {
      await deviceGuessQuota(c.get('userId'), quota)
      const { userCode, ...decision } = c.req.valid('json')

      await decideDeviceLogin(userCode, c.get('user'), decision, c.get('signedInAt'))

      return c.json({ ok: true })
    },
  )

  router.handle('auth.cliTokens.list', requireAuth, async (c) =>
    c.json({ tokens: await listCliTokens(c.get('userId')) }),
  )

  const mintFields = z.object({
    ...agentFields,
    // A Bot of the caller's in that team: the token then speaks as it, in its channels and its Tasks over MCP, until it is archived.
    botSessionId: z.string().min(1).max(100).optional(),
  })

  router.handle('auth.cliTokens.create', requireAuth, zv('json', mintFields), async (c) => {
    const input = c.req.valid('json')

    if (!(await getTeamMembership(c.get('userId'), input.teamId))) {
      throw new AppError(403, 'forbidden', 'You are not a member of this team')
    }
    if (input.botSessionId) {
      const bot = await getConversationBySessionId(input.botSessionId)

      if (!isLiveBotOf(bot, c.get('userId'), input.teamId))
        throw new AppError(404, 'not_found', 'No such Bot of yours in this team')
    }
    const { token, principal } = await mintCliToken({
      kind: 'agent',
      userId: c.get('userId'),
      teamId: input.teamId,
      ...(input.botSessionId ? { botSessionId: input.botSessionId } : {}),
      name: input.name,
      ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
      createdIp: clientIp(c),
      signedInAt: c.get('signedInAt'),
    })

    return c.json({ token, cliToken: principal }, 201)
  })

  router.handle('auth.cliTokens.delete', requireAuth, async (c) => {
    if (!(await revokeCliToken(c.get('userId'), c.req.param('id')))) {
      throw new AppError(404, 'not_found', 'No such token')
    }

    return c.json({ ok: true })
  })

  // The calling agent token's own name and avatar. No id in the path: the
  // token can only ever reach itself (`updateAgentProfile` filters by owner too).
  router.handle(
    'auth.agentProfile.update',
    requireAuth,
    zv('json', z.object({ name: agentFields.name })),
    async (c) =>
      c.json({
        cliToken: await updateAgentProfile(c.get('userId'), ownAgentTokenId(c), {
          name: c.req.valid('json').name,
        }),
      }),
  )

  router.handle('auth.agentProfile.avatar.put', requireAuth, avatarBodyLimit, async (c) =>
    c.json({
      cliToken: await updateAgentProfile(c.get('userId'), ownAgentTokenId(c), {
        avatar: new Uint8Array(await c.req.arrayBuffer()),
      }),
    }),
  )

  // The owner setting one of their agent tokens' avatar (nuphos.ai/settings/tokens).
  // Agent tokens are refused here by `cliTokenDenied`.
  router.handle('auth.cliTokens.avatar.put', requireAuth, avatarBodyLimit, async (c) =>
    c.json({
      cliToken: await updateAgentProfile(c.get('userId'), c.req.param('id'), {
        avatar: new Uint8Array(await c.req.arrayBuffer()),
      }),
    }),
  )

  router.handle('auth.cliTokens.avatar.delete', requireAuth, async (c) =>
    c.json({
      cliToken: await updateAgentProfile(c.get('userId'), c.req.param('id'), { avatar: null }),
    }),
  )

  return router.mount()
}

function ownAgentTokenId(c: Context<{ Variables: AuthVariables }>): string {
  const cliToken = c.get('cliToken')

  if (cliToken?.kind !== 'agent') {
    throw new AppError(403, 'forbidden', 'Only an agent token has an agent profile')
  }

  return cliToken.id
}

export const cliAuthRoutes = createCliAuthRoutes()
