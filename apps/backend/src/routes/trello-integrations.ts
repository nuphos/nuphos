import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import { trelloConnectLink } from '@/lib/byos/trello'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import {
  disconnectComposioBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireTrelloIntegration,
} from '@/middleware/auth'
import { teamByosBindings, trelloPendingOAuth } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { TrelloIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, TrelloIntegrationBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/trello-integrations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

export function publicView(binding: TrelloIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    memberId: binding.memberId,
    username: binding.username,
    authorizedBy: binding.authorizedBy,
    createdAt: binding.createdAt,
  }
}

router.handle('teams.trelloIntegrations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { trelloIntegrations: 1 } },
  )

  return c.json({
    integrations: visibleBindings(doc?.trelloIntegrations, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.trelloIntegrations.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const requesterUserId = c.get('userId')
    const state = randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + 10 * 60_000)
    const base = publicBackendUrl()

    if (!base?.startsWith('https://'))
      throw new AppError(503, 'trello_not_configured', 'A public HTTPS backend URL is required')
    const callback = new URL('/trello-app/setup', base)

    callback.searchParams.set('state', state)
    const link = await trelloConnectLink(
      composioUserId(teamId.toHexString(), requesterUserId),
      callback.href,
    )

    await trelloPendingOAuth().insertOne({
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
  'teams.trelloIntegrations.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const pending = await trelloPendingOAuth().findOneAndDelete({
      _id: c.req.param('state'),
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
    })

    if (pending) await deleteComposioAccount(pending.composioAccountId)

    return c.body(null, 204)
  },
)

const integrationRouter = createRouter(
  '/teams/:teamId/trello-integrations/:integrationId',
  new Hono<{ Variables: TrelloIntegrationVariables }>(),
)

integrationRouter.use(requireTrelloIntegration())
handleBindingAccess(
  integrationRouter,
  { get: 'teams.trelloIntegrations.access.list', put: 'teams.trelloIntegrations.access.put' },
  'trelloIntegrations',
  (c) => c.get('trelloBinding'),
)
integrationRouter.handle('teams.trelloIntegrations.get', (c) =>
  c.json(publicView(c.get('trelloBinding'))),
)
integrationRouter.handle(
  'teams.trelloIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('trelloAccess'),
  async (c) => {
    await disconnectComposioBinding(
      c,
      parseObjectId(c.get('teamId'), 'teamId'),
      'trelloIntegrations',
      c.get('trelloBinding'),
      { key: 'trello', name: 'Trello' },
    )

    return c.body(null, 204)
  },
)
router.include(integrationRouter)

export const trelloIntegrationsRoutes = router.mount()

type Draft = Pick<
  TrelloIntegrationBinding,
  'memberId' | 'username' | 'composioAccountId' | 'composioUserId' | 'authorizedBy'
>

export async function persistTrelloBinding(
  teamId: ObjectId,
  draft: Draft,
  access: BindingAccess,
): Promise<Record<string, string>> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { trelloIntegrations: 1 } },
  )
  const existing = doc?.trelloIntegrations?.find(
    (binding) => binding.memberId === draft.memberId && binding.authorizedBy === draft.authorizedBy,
  )
  const binding: TrelloIntegrationBinding = {
    ...draft,
    id: existing?.id ?? new ObjectId(),
    label: existing?.label ?? draft.username,
    createdAt: existing?.createdAt ?? new Date(),
    access: existing?.access ?? access,
  }

  if (existing) {
    const result = await teamByosBindings().updateOne(
      { _id: teamId, 'trelloIntegrations.id': existing.id },
      { $set: { 'trelloIntegrations.$': binding, updatedAt: new Date() } },
    )

    if (!result.matchedCount)
      throw new AppError(
        409,
        'trello_reconnect_conflict',
        'Trello connection changed during authorization. Try again.',
      )
    if (existing.composioAccountId !== binding.composioAccountId) {
      await deleteComposioAccount(existing.composioAccountId).catch((error: unknown) => {
        logError('trello.previous_connection_cleanup_failed', error)
      })
    }
  } else
    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { trelloIntegrations: binding },
        $set: { updatedAt: new Date() },
        $setOnInsert: {
          awsRoles: [],
          gcpServiceAccounts: [],
          grafanaInstances: [],
          githubInstallations: [],
          cloudflareAccounts: [],
          tailscaleClients: [],
          zeaburProviders: [],
        },
      },
      { upsert: true },
    )

  return {
    binding_id: binding.id.toHexString(),
    team_id: teamId.toHexString(),
    account_name: binding.label,
  }
}
