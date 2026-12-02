import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { registerBindingAccessRoutes } from '@/lib/byos/access-routes'
import { vercelConnectLink } from '@/lib/byos/vercel'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { errorTelemetryProperties, logError, logEvent } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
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

import type { VercelIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, VercelIntegrationBinding } from '@/models'

export const vercelIntegrationsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

// Vercel connects through Composio with the deployment's own Vercel OAuth app
// (Composio has no managed one): Composio holds the grant and the agent reaches
// Vercel only through the read-only tool proxy in routes/agent-sessions/vercel.ts.
// No token is ever handed out.

export function publicView(binding: VercelIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    handle: binding.handle,
    email: binding.email,
    authorizedBy: binding.authorizedBy,
    createdAt: binding.createdAt,
  }
}

vercelIntegrationsRoutes.get('/', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { vercelIntegrations: 1 } },
  )

  return c.json({ integrations: (doc?.vercelIntegrations ?? []).map(publicView) })
})

vercelIntegrationsRoutes.post('/start-oauth', requireTeamRole('ADMINISTRATOR'), async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const requesterUserId = c.get('userId')
  const state = randomBytes(24).toString('hex')
  const expiresAt = new Date(Date.now() + 10 * 60_000)
  const base = publicBackendUrl()

  if (!base?.startsWith('https://'))
    throw new AppError(503, 'vercel_not_configured', 'A public HTTPS backend URL is required')
  const callback = new URL('/vercel-app/setup', base)

  callback.searchParams.set('state', state)
  const link = await vercelConnectLink(
    composioUserId(teamId.toHexString(), requesterUserId),
    callback.href,
  )

  await vercelPendingOAuth().insertOne({
    ...(await requestedBindingShare(c)),
    _id: state,
    teamId,
    requesterUserId,
    composioAccountId: link.accountId,
    expiresAt,
  })

  return c.json({ state, authorizeUrl: link.authorizeUrl, expiresAt: expiresAt.toISOString() })
})

vercelIntegrationsRoutes.delete(
  '/start-oauth/:state',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const owner = {
      _id: c.req.param('state'),
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
    }
    const pending = await vercelPendingOAuth().findOneAndDelete(owner)
    // Once the browser step ran, the grant waits as a staged record instead. A
    // cancel or timeout must discard that too, or its Composio connection stays
    // behind holding a live Vercel grant that no binding lists or disconnects.
    const staged = pending
      ? null
      : await connectorOAuthReady().findOneAndDelete({ ...owner, provider: 'vercel' })
    const accountId = pending?.composioAccountId ?? staged?.binding.composioAccountId

    if (typeof accountId === 'string') await deleteComposioAccount(accountId)

    return c.body(null, 204)
  },
)

const integrationScoped = new Hono<{ Variables: VercelIntegrationVariables }>()

integrationScoped.use('*', requireVercelIntegration())
registerBindingAccessRoutes(integrationScoped, 'vercelIntegrations', (c) => c.get('vercelBinding'))
integrationScoped.get('/', (c) => c.json(publicView(c.get('vercelBinding'))))
integrationScoped.delete(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('vercelAccess'),
  async (c) => {
    const binding = c.get('vercelBinding')

    await disconnectBinding(c, parseObjectId(c.get('teamId'), 'teamId'), 'vercelIntegrations', {
      id: binding.id,
    })
    // After the guarded pull, so a disconnect that loses to an access change never deletes the
    // connection the binding still uses. Best effort, like the Asana and Plaud revokes: the
    // binding is already gone, and a failure only leaves an unreferenced Composio account.
    await deleteComposioAccount(binding.composioAccountId).catch((cause: unknown) => {
      logEvent('warn', 'vercel.disconnect_cleanup_failed', errorTelemetryProperties(cause))
    })

    return c.body(null, 204)
  },
)
vercelIntegrationsRoutes.route('/:integrationId', integrationScoped)

type Draft = Pick<
  VercelIntegrationBinding,
  'vercelUserId' | 'handle' | 'email' | 'composioAccountId' | 'composioUserId' | 'authorizedBy'
>

export async function persistVercelBinding(
  teamId: ObjectId,
  draft: Draft,
  access: BindingAccess,
): Promise<Record<string, string>> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { vercelIntegrations: 1 } },
  )
  const existing = doc?.vercelIntegrations?.find(
    (binding) =>
      binding.vercelUserId === draft.vercelUserId && binding.authorizedBy === draft.authorizedBy,
  )
  const binding: VercelIntegrationBinding = {
    ...draft,
    id: existing?.id ?? new ObjectId(),
    label: existing?.label ?? draft.handle,
    createdAt: existing?.createdAt ?? new Date(),
    access: existing?.access ?? access,
  }

  if (existing) {
    const result = await teamByosBindings().updateOne(
      { _id: teamId, 'vercelIntegrations.id': existing.id },
      { $set: { 'vercelIntegrations.$': binding, updatedAt: new Date() } },
    )

    if (!result.matchedCount)
      throw new AppError(
        409,
        'vercel_reconnect_conflict',
        'Vercel connection changed during authorization. Try again.',
      )
    if (existing.composioAccountId !== binding.composioAccountId) {
      await deleteComposioAccount(existing.composioAccountId).catch((error: unknown) => {
        logError('vercel.previous_connection_cleanup_failed', error)
      })
    }
  } else {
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
  }

  return {
    binding_id: binding.id.toHexString(),
    team_id: teamId.toHexString(),
    account_name: binding.label,
  }
}
