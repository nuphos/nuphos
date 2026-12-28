import { createHash, randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { canSeeBinding, visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import {
  buildPlaudAuthorizeUrl,
  invalidatePlaudAccessToken,
  plaudRedirectUri,
  registerPlaudClient,
  revokePlaudGrant,
} from '@/lib/byos/plaud'
import { encryptPlaudSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import {
  canRequestUseBinding,
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
} from '@/middleware/auth'
import { plaudPendingOAuth, teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { PlaudAccountBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

export type PlaudAccountVariables = TeamAuthVariables & {
  plaudAccountId: string
  plaudBinding: PlaudAccountBinding
}

const router = createRouter(
  '/teams/:teamId/plaud-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000

export function publicView(b: PlaudAccountBinding) {
  return {
    id: b.id.toHexString(),
    label: b.label,
    userName: b.userName,
    userEmail: b.userEmail,
    createdAt: b.createdAt,
  }
}

export function findPlaudAccount(bindings: PlaudAccountBinding[] | undefined, id: ObjectId) {
  return (bindings ?? []).find((b) => b.id.equals(id)) ?? null
}

export function requirePlaudAccount(): MiddlewareHandler<{ Variables: PlaudAccountVariables }> {
  return async (c, next) => {
    const param = c.req.param('bindingId')

    if (!param || !/^[a-f0-9]{24}$/i.test(param)) {
      throw new AppError(400, 'invalid_binding_id', 'bindingId must be a 24-character hex ObjectId')
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const doc = await teamByosBindings().findOne(
      { _id: teamId },
      { projection: { plaudAccounts: 1 } },
    )
    const binding = findPlaudAccount(doc?.plaudAccounts, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'plaud_account_not_bound',
        `Plaud account ${param} is not bound to this team`,
      )
    }
    c.set('plaudAccountId', param)
    c.set('plaudBinding', binding)
    await next()
  }
}

export function requirePlaudMemberAccess(): MiddlewareHandler<{
  Variables: PlaudAccountVariables
}> {
  return async (c, next) => {
    if (!canRequestUseBinding(c, c.get('plaudBinding').access)) {
      throw new AppError(
        403,
        'plaud_account_access_denied',
        'You are not allowed to use this Plaud account binding',
      )
    }
    await next()
  }
}

router.handle('teams.plaudAccounts.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { plaudAccounts: 1 } },
  )

  return c.json({ accounts: visibleBindings(doc?.plaudAccounts, c.get('userId')).map(publicView) })
})

router.handle(
  'teams.plaudAccounts.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const redirectUri = plaudRedirectUri()

    if (!redirectUri) {
      throw new AppError(
        503,
        'plaud_oauth_unavailable',
        'Plaud OAuth needs a public HTTPS backend URL (NUPHOS_PUBLIC_BACKEND_URL); locally, run the dev launcher with its Cloudflare tunnel.',
      )
    }
    const clientId = await registerPlaudClient(redirectUri)
    const state = randomBytes(24).toString('hex')
    const verifier = randomBytes(48).toString('base64url')
    const expiresAt = new Date(Date.now() + OAUTH_PENDING_TTL_MS)

    await plaudPendingOAuth().insertOne({
      ...(await requestedBindingShare(c)),
      _id: state,
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
      clientId,
      redirectUri,
      encryptedCodeVerifier: encryptPlaudSecret(verifier),
      expiresAt,
    })

    return c.json({
      authorizeUrl: buildPlaudAuthorizeUrl({
        clientId,
        redirectUri,
        state,
        codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      }),
      state,
      expiresAt: expiresAt.toISOString(),
    })
  },
)

router.handle(
  'teams.plaudAccounts.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const state = c.req.param('state')

    if (!/^[a-f0-9]{1,128}$/i.test(state)) {
      throw new AppError(400, 'invalid_state', 'Invalid state token')
    }
    await plaudPendingOAuth().deleteOne({
      _id: state,
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
    })

    return c.body(null, 204)
  },
)

const bindingRouter = createRouter(
  '/teams/:teamId/plaud-accounts/:bindingId',
  new Hono<{ Variables: PlaudAccountVariables }>(),
)

bindingRouter.use(requirePlaudAccount())

bindingRouter.handle('teams.plaudAccounts.get', (c) => c.json(publicView(c.get('plaudBinding'))))

bindingRouter.handle(
  'teams.plaudAccounts.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('plaudBinding'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = c.get('plaudBinding')

    // A reconnect keeps the binding id and registers a new client; a refresh keeps it.
    const pulled = await disconnectBinding(c, teamId, 'plaudAccounts', {
      id: binding.id,
      clientId: binding.clientId,
    })

    // The binding read before the pull is gone or was reconnected: its new grant must stay.
    if (pulled.matchedCount === 0) {
      throw new AppError(
        409,
        'plaud_reconnect_conflict',
        'This Plaud connection was reconnected or removed while you were disconnecting it. Reload and try again.',
      )
    }
    // Revoke after the local delete so a Plaud outage never keeps the binding.
    await revokePlaudGrant(teamId, binding)
    invalidatePlaudAccessToken(teamId, binding.id)

    return c.body(null, 204)
  },
)

handleBindingAccess(
  bindingRouter,
  { get: 'teams.plaudAccounts.access.list', put: 'teams.plaudAccounts.access.put' },
  'plaudAccounts',
  (c) => c.get('plaudBinding'),
)

router.include(bindingRouter)

export const plaudAccountsRoutes = router.mount()
