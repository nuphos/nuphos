import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { canvaConnectLink, forgetCanvaSession } from '@/lib/byos/canva'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { errorTelemetryProperties, logEvent } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireCanvaIntegration,
} from '@/middleware/auth'
import {
  connectorOAuthReady,
  emptyTeamByosBindings,
  canvaPendingOAuth,
  teamByosBindings,
} from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { CanvaIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, CanvaIntegrationBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/canva-integrations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// Canva connects through Composio's managed OAuth app and its default scopes:
// Composio holds the grant and the agent reaches Canva only through the
// session-scoped proxy in routes/agent-sessions/canva.ts. All tools are open and
// Canva enforces the scopes. No token is ever handed out.

export function publicView(binding: CanvaIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    handle: binding.handle,
    email: binding.email,
    authorizedBy: binding.authorizedBy,
    createdAt: binding.createdAt,
  }
}

router.handle('teams.canvaIntegrations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { canvaIntegrations: 1 } },
  )

  return c.json({
    integrations: visibleBindings(doc?.canvaIntegrations, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.canvaIntegrations.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const requesterUserId = c.get('userId')
    const state = randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + 10 * 60_000)
    const base = publicBackendUrl()

    if (!base?.startsWith('https://'))
      throw new AppError(503, 'canva_not_configured', 'A public HTTPS backend URL is required')
    const callback = new URL('/canva-app/setup', base)

    callback.searchParams.set('state', state)
    const link = await canvaConnectLink(
      composioUserId(teamId.toHexString(), requesterUserId),
      callback.href,
    )

    await canvaPendingOAuth().insertOne({
      ...(await requestedBindingShare(c)),
      _id: state,
      teamId,
      requesterUserId,
      composioAccountId: link.accountId,
      expiresAt,
    })

    return c.json({ state, authorizeUrl: link.authorizeUrl, expiresAt: expiresAt.toISOString() })
  },
)

router.handle(
  'teams.canvaIntegrations.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const owner = {
      _id: c.req.param('state'),
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
    }
    const pending = await canvaPendingOAuth().findOneAndDelete(owner)
    // Once the browser step ran, the grant waits as a staged record instead. A
    // cancel or timeout must discard that too, or its Composio connection stays
    // behind holding a live Canva grant that no binding lists or disconnects.
    const staged = pending
      ? null
      : await connectorOAuthReady().findOneAndDelete({ ...owner, provider: 'canva' })
    const accountId = pending?.composioAccountId ?? staged?.binding.composioAccountId

    if (typeof accountId === 'string') {
      forgetCanvaSession(accountId)
      await deleteComposioAccount(accountId)
    }

    return c.body(null, 204)
  },
)

const integrationRouter = createRouter(
  '/teams/:teamId/canva-integrations/:integrationId',
  new Hono<{ Variables: CanvaIntegrationVariables }>(),
)

integrationRouter.use(requireCanvaIntegration())
handleBindingAccess(
  integrationRouter,
  { get: 'teams.canvaIntegrations.access.list', put: 'teams.canvaIntegrations.access.put' },
  'canvaIntegrations',
  (c) => c.get('canvaBinding'),
)
integrationRouter.handle('teams.canvaIntegrations.get', (c) =>
  c.json(publicView(c.get('canvaBinding'))),
)
integrationRouter.handle(
  'teams.canvaIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('canvaAccess'),
  async (c) => {
    const binding = c.get('canvaBinding')

    await disconnectBinding(c, parseObjectId(c.get('teamId'), 'teamId'), 'canvaIntegrations', {
      id: binding.id,
    })
    // After the guarded pull, so a disconnect that loses to an access change never deletes the
    // connection the binding still uses. Best effort, like the Asana and Plaud revokes: the
    // binding is already gone, and a failure only leaves an unreferenced Composio account.
    forgetCanvaSession(binding.composioAccountId)
    await deleteComposioAccount(binding.composioAccountId).catch((cause: unknown) => {
      logEvent('warn', 'canva.disconnect_cleanup_failed', errorTelemetryProperties(cause))
    })

    return c.body(null, 204)
  },
)
router.include(integrationRouter)

export const canvaIntegrationsRoutes = router.mount()

type Draft = Pick<
  CanvaIntegrationBinding,
  'handle' | 'email' | 'composioAccountId' | 'composioUserId' | 'authorizedBy'
>

export async function persistCanvaBinding(
  teamId: ObjectId,
  draft: Draft,
  access: BindingAccess,
): Promise<Record<string, string>> {
  // Every grant is its own binding: one Canva user can install into several scopes
  // (personal and teams), so matching on the user would replace a working connection.
  // The grant's scope is not readable here, so the connect date tells grants apart.
  const createdAt = new Date()
  const binding: CanvaIntegrationBinding = {
    ...draft,
    id: new ObjectId(),
    label: `${draft.handle} · ${createdAt.toISOString().slice(0, 10)}`,
    createdAt,
    access,
  }
  // `$push` owns canvaIntegrations here, so the insert defaults must not set it too.
  const { canvaIntegrations: _pushed, ...insertDefaults } = emptyTeamByosBindings()

  await teamByosBindings().updateOne(
    { _id: teamId },
    {
      $push: { canvaIntegrations: binding },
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
