import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { registerBindingAccessRoutes } from '@/lib/byos/access-routes'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import { trelloConnectLink } from '@/lib/byos/trello'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { errorTelemetryProperties, logError, logEvent } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireTrelloIntegration,
} from '@/middleware/auth'
import { teamByosBindings, trelloPendingOAuth } from '@/models'

import type { TrelloIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, TrelloIntegrationBinding } from '@/models'

export const trelloIntegrationsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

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

trelloIntegrationsRoutes.get('/', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { trelloIntegrations: 1 } },
  )

  return c.json({ integrations: (doc?.trelloIntegrations ?? []).map(publicView) })
})

trelloIntegrationsRoutes.post('/start-oauth', requireTeamRole('ADMINISTRATOR'), async (c) => {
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
})

trelloIntegrationsRoutes.delete(
  '/start-oauth/:state',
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

const integrationScoped = new Hono<{ Variables: TrelloIntegrationVariables }>()

integrationScoped.use('*', requireTrelloIntegration())
registerBindingAccessRoutes(integrationScoped, 'trelloIntegrations', (c) => c.get('trelloBinding'))
integrationScoped.get('/', (c) => c.json(publicView(c.get('trelloBinding'))))
integrationScoped.delete(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('trelloAccess'),
  async (c) => {
    const binding = c.get('trelloBinding')

    const pulled = await disconnectBinding(
      c,
      parseObjectId(c.get('teamId'), 'teamId'),
      'trelloIntegrations',
      { id: binding.id, composioAccountId: binding.composioAccountId },
    )

    // A reconnect that landed after the binding was read swapped its account: the pull matched
    // nothing, and the binding it left is the new one, whose account must stay.
    if (pulled.matchedCount === 0) {
      throw new AppError(
        409,
        'trello_reconnect_conflict',
        'Trello connection changed while you were disconnecting it. Reload and try again.',
      )
    }
    // After the guarded pull, so a disconnect that loses to an access change never deletes the
    // connection the binding still uses. Best effort, like the Asana and Plaud revokes: the
    // binding is already gone, and a failure only leaves an unreferenced Composio account.
    await deleteComposioAccount(binding.composioAccountId).catch((cause: unknown) => {
      logEvent('warn', 'trello.disconnect_cleanup_failed', errorTelemetryProperties(cause))
    })

    return c.body(null, 204)
  },
)
trelloIntegrationsRoutes.route('/:integrationId', integrationScoped)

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
