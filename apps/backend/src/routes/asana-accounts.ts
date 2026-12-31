import crypto from 'node:crypto'

import { Hono } from 'hono'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import {
  buildAuthorizeUrl,
  getAccessTokenWithExpiry,
  getDefaultClientCredentials,
  getSetupRedirect,
  isAsanaConfigured,
  invalidateAsanaAccessToken,
  revokeGrant,
  ASANA_API_BASE_URL,
} from '@/lib/byos/asana'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import {
  disconnectBinding,
  requireAsanaAccount,
  requireAsanaMemberAccess,
  requireCanDisconnect,
  requireTeamRole,
} from '@/middleware/auth'
import { asanaPendingOAuth, teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables, AsanaAccountVariables } from '@/middleware/auth'
import type { AsanaAccountBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/asana-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// `default` grants the app the full set of permissions the authorising user
// holds — read/write access to their workspaces, projects, tasks and users.
// Asana always returns a long-lived (non-rotating) refresh token, so no
// offline-access-style scope is required.
const DEFAULT_SCOPE = 'default'
const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000

export function publicView(b: AsanaAccountBinding) {
  return {
    id: b.id.toHexString(),
    label: b.label,
    accountGid: b.accountGid,
    accountName: b.accountName,
    accountEmail: b.accountEmail,
    scope: b.scope,
    createdAt: b.createdAt,
  }
}

router.handle('teams.asanaAccounts.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { asanaAccounts: 1 } },
  )

  return c.json({
    accounts: visibleBindings(doc?.asanaAccounts, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.asanaAccounts.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    if (!isAsanaConfigured()) {
      throw new AppError(
        503,
        'asana_oauth_not_configured',
        'Asana OAuth is not configured on the server (set ASANA_OAUTH_CLIENT_ID/SECRET, ASANA_OAUTH_SETUP_REDIRECT, ASANA_TOKEN_ENCRYPTION_KEY)',
      )
    }
    const credentials = getDefaultClientCredentials()
    const setupRedirect = getSetupRedirect()

    if (!credentials || !setupRedirect) {
      throw new AppError(503, 'asana_oauth_not_configured', 'Asana OAuth is not fully configured')
    }

    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const requesterUserId = c.get('userId')

    const state = crypto.randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + OAUTH_PENDING_TTL_MS)

    await asanaPendingOAuth().insertOne({
      ...(await requestedBindingShare(c)),
      _id: state,
      teamId,
      requesterUserId,
      expiresAt,
    })

    const authorizeUrl = buildAuthorizeUrl({
      clientId: credentials.clientId,
      redirectUri: setupRedirect,
      state,
      scope: DEFAULT_SCOPE,
    })

    return c.json({
      authorizeUrl,
      state,
      expiresAt: expiresAt.toISOString(),
    })
  },
)

router.handle(
  'teams.asanaAccounts.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    // Allow the desktop to cancel a pending grant if the user closes the dialog
    // before authorising in the browser. Idempotent.
    const state = c.req.param('state')

    if (!state || !/^[a-f0-9]{1,128}$/i.test(state)) {
      throw new AppError(400, 'invalid_state', 'Invalid state token')
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')

    await asanaPendingOAuth().deleteOne({ _id: state, teamId })

    return c.body(null, 204)
  },
)

const bindingRouter = createRouter(
  '/teams/:teamId/asana-accounts/:bindingId',
  new Hono<{ Variables: AsanaAccountVariables }>(),
)

bindingRouter.use(requireAsanaAccount())
handleBindingAccess(
  bindingRouter,
  { get: 'teams.asanaAccounts.access.list', put: 'teams.asanaAccounts.access.put' },
  'asanaAccounts',
  (c) => c.get('asanaBinding'),
)

bindingRouter.handle('teams.asanaAccounts.get', (c) => {
  return c.json(publicView(c.get('asanaBinding')))
})

bindingRouter.handle(
  'teams.asanaAccounts.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('asanaAccess'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = c.get('asanaBinding')

    // A reconnect keeps the binding id and stores a new refresh token; a refresh keeps it.
    const pulled = await disconnectBinding(c, teamId, 'asanaAccounts', {
      id: binding.id,
      encryptedRefreshToken: binding.encryptedRefreshToken,
    })

    // The binding read before the pull is gone or was reconnected: its new grant must stay.
    if (pulled.matchedCount === 0) {
      throw new AppError(
        409,
        'asana_reconnect_conflict',
        'This Asana connection was reconnected or removed while you were disconnecting it. Reload and try again.',
      )
    }
    invalidateAsanaAccessToken(teamId, binding.id)
    // Best-effort: revoke the grant at Asana so the long-lived refresh token (and
    // any access token already handed to a sandbox) stops working. Runs AFTER the
    // DB write so a revoke failure/crash never leaves a persisted binding whose
    // tokens are already dead at Asana. Don't block the unbind on it — the local
    // binding is already gone even if Asana is unreachable.
    await revokeGrant(binding)

    return c.body(null, 204)
  },
)

// Agent credential handout, mirroring jira-sites /credentials: the sandbox
// exchanges its NUPHOS_TOKEN for a fresh (auto-refreshed) Asana access token and
// calls app.asana.com/api/1.0 directly. Gated by the per-binding member
// allow-list.
bindingRouter.handle(
  'teams.asanaAccounts.credentials.list',
  requireAsanaMemberAccess(),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = c.get('asanaBinding')
    const { token, expiresAt } = await getAccessTokenWithExpiry(teamId, binding)

    if (expiresAt) c.header('X-Credentials-Expires-At', expiresAt.toISOString())
    // A reusable bearer token over GET must never be cached by intermediaries.
    c.header('Cache-Control', 'no-store, private')
    c.header('Pragma', 'no-cache')

    return c.json({
      bindingId: binding.id.toHexString(),
      accountGid: binding.accountGid,
      accountName: binding.accountName,
      accountEmail: binding.accountEmail,
      apiBaseUrl: ASANA_API_BASE_URL,
      scope: binding.scope,
      accessToken: token,
      expiresAt: expiresAt?.toISOString() ?? null,
      authType: 'oauth_bearer',
    })
  },
)

router.include(bindingRouter)

export const asanaAccountsRoutes = router.mount()
