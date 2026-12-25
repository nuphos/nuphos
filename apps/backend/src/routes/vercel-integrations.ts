import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { requestedBindingShare, requestedWriteConsent } from '@/lib/byos/initial-access'
import { requirePublicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { deleteComposioAccount } from '@/lib/personal-credentials/composio'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireVercelIntegration,
} from '@/middleware/auth'
import {
  connectorOAuthReady,
  emptyTeamByosBindings,
  vercelPendingOAuth,
  teamByosBindings,
} from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { VercelIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, VercelIntegrationBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/vercel-integrations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// Vercel connects through the deployment's own Vercel integration: installing it yields an
// installation id, and the backend renews that installation's 1-hour tokens itself
// (lib/byos/vercel-token.ts). The agent reaches Vercel only through the allow-listed tool
// proxy in routes/agent-sessions/vercel.ts. No token is ever handed out.

export function publicView(binding: VercelIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    handle: binding.handle,
    email: binding.email,
    authorizedBy: binding.authorizedBy,
    writeEnabled: Boolean(binding.writeEnabled),
    createdAt: binding.createdAt,
  }
}

router.handle('teams.vercelIntegrations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { vercelIntegrations: 1 } },
  )

  return c.json({
    integrations: visibleBindings(doc?.vercelIntegrations, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.vercelIntegrations.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const requesterUserId = c.get('userId')
    const state = randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + 10 * 60_000)
    const { clientId, clientSecret, integrationSlug } = config.byos.vercel

    if (!clientId || !clientSecret || !integrationSlug)
      throw new AppError(503, 'vercel_not_configured', 'Vercel connection is not configured here')
    requirePublicBackendUrl()

    await vercelPendingOAuth().insertOne({
      ...(await requestedBindingShare(c)),
      ...((await requestedWriteConsent(c)) && { writeConsent: true }),
      _id: state,
      teamId,
      requesterUserId,
      expiresAt,
    })

    const authorizeUrl = new URL(`/integrations/${integrationSlug}/new`, 'https://vercel.com')

    authorizeUrl.searchParams.set('state', state)

    return c.json({ state, authorizeUrl: authorizeUrl.href, expiresAt: expiresAt.toISOString() })
  },
)

router.handle(
  'teams.vercelIntegrations.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const owner = {
      _id: c.req.param('state'),
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
    }

    // Once the browser step ran, the grant waits as a staged record instead; a cancel or
    // timeout discards that too.
    await vercelPendingOAuth().deleteOne(owner)
    await connectorOAuthReady().deleteOne({ ...owner, provider: 'vercel' })

    return c.body(null, 204)
  },
)

const integrationRouter = createRouter(
  '/teams/:teamId/vercel-integrations/:integrationId',
  new Hono<{ Variables: VercelIntegrationVariables }>(),
)

integrationRouter.use(requireVercelIntegration())
handleBindingAccess(
  integrationRouter,
  { get: 'teams.vercelIntegrations.access.list', put: 'teams.vercelIntegrations.access.put' },
  'vercelIntegrations',
  (c) => c.get('vercelBinding'),
)
integrationRouter.handle('teams.vercelIntegrations.get', (c) =>
  c.json(publicView(c.get('vercelBinding'))),
)
integrationRouter.handle(
  'teams.vercelIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('vercelAccess'),
  async (c) => {
    const binding = c.get('vercelBinding')

    await disconnectBinding(c, parseObjectId(c.get('teamId'), 'teamId'), 'vercelIntegrations', {
      id: binding.id,
    })
    if (binding.composioAccountId)
      await deleteComposioAccount(binding.composioAccountId).catch(() => {})

    return c.body(null, 204)
  },
)
router.include(integrationRouter)

export const vercelIntegrationsRoutes = router.mount()

type Draft = Pick<
  VercelIntegrationBinding,
  'handle' | 'email' | 'installationId' | 'authorizedBy' | 'writeEnabled'
>

export async function persistVercelBinding(
  teamId: ObjectId,
  draft: Draft,
  access: BindingAccess,
): Promise<Record<string, string>> {
  // Every grant is its own binding: one Vercel user can install into several scopes
  // (personal and teams), so matching on the user would replace a working connection.
  // The grant's scope is not readable here, so the connect date tells grants apart.
  const createdAt = new Date()
  const binding: VercelIntegrationBinding = {
    ...draft,
    id: new ObjectId(),
    label: `${draft.handle} · ${createdAt.toISOString().slice(0, 10)}`,
    writeEnabled: draft.writeEnabled === true,
    createdAt,
    access,
  }
  // `$push` owns vercelIntegrations here, so the insert defaults must not set it too.
  const { vercelIntegrations: _pushed, ...insertDefaults } = emptyTeamByosBindings()

  await teamByosBindings().updateOne(
    { _id: teamId },
    {
      $push: { vercelIntegrations: binding },
      $set: { updatedAt: new Date() },
      $setOnInsert: insertDefaults,
    },
    { upsert: true },
  )

  return {
    binding_id: binding.id.toHexString(),
    team_id: teamId.toHexString(),
    account_name: binding.label,
  }
}
