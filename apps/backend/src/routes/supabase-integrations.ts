import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { requestedBindingShare, requestedWriteConsent } from '@/lib/byos/initial-access'
import { supabaseConnectLink } from '@/lib/byos/supabase'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import {
  disconnectComposioBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireSupabaseIntegration,
} from '@/middleware/auth'
import {
  connectorOAuthReady,
  emptyTeamByosBindings,
  supabasePendingOAuth,
  teamByosBindings,
} from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { SupabaseIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, SupabaseIntegrationBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/supabase-integrations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// Supabase connects through a Composio-managed OAuth app, like Trello: Composio
// holds the grant and the agent reaches Supabase only through the tool allow-list
// proxy in routes/agent-sessions/supabase.ts. No token is ever handed out.

export function publicView(binding: SupabaseIntegrationBinding) {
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

router.handle('teams.supabaseIntegrations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { supabaseIntegrations: 1 } },
  )

  return c.json({
    integrations: visibleBindings(doc?.supabaseIntegrations, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.supabaseIntegrations.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const requesterUserId = c.get('userId')
    const state = randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + 10 * 60_000)
    const base = publicBackendUrl()

    if (!base?.startsWith('https://'))
      throw new AppError(503, 'supabase_not_configured', 'A public HTTPS backend URL is required')
    const callback = new URL('/supabase-app/setup', base)

    callback.searchParams.set('state', state)
    const link = await supabaseConnectLink(
      composioUserId(teamId.toHexString(), requesterUserId),
      callback.href,
    )

    await supabasePendingOAuth().insertOne({
      ...(await requestedBindingShare(c)),
      ...((await requestedWriteConsent(c)) && { writeConsent: true }),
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
  'teams.supabaseIntegrations.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const owner = {
      _id: c.req.param('state'),
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
    }
    const pending = await supabasePendingOAuth().findOneAndDelete(owner)
    // Once the browser step ran, the grant waits as a staged record instead. A
    // cancel or timeout must discard that too, or its Composio connection stays
    // behind holding a live Supabase grant that no binding lists or disconnects.
    const staged = pending
      ? null
      : await connectorOAuthReady().findOneAndDelete({ ...owner, provider: 'supabase' })
    const accountId = pending?.composioAccountId ?? staged?.binding.composioAccountId

    if (typeof accountId === 'string') await deleteComposioAccount(accountId)

    return c.body(null, 204)
  },
)

const integrationRouter = createRouter(
  '/teams/:teamId/supabase-integrations/:integrationId',
  new Hono<{ Variables: SupabaseIntegrationVariables }>(),
)

integrationRouter.use(requireSupabaseIntegration())
handleBindingAccess(
  integrationRouter,
  { get: 'teams.supabaseIntegrations.access.list', put: 'teams.supabaseIntegrations.access.put' },
  'supabaseIntegrations',
  (c) => c.get('supabaseBinding'),
)
integrationRouter.handle('teams.supabaseIntegrations.get', (c) =>
  c.json(publicView(c.get('supabaseBinding'))),
)
integrationRouter.handle(
  'teams.supabaseIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('supabaseAccess'),
  async (c) => {
    await disconnectComposioBinding(
      c,
      parseObjectId(c.get('teamId'), 'teamId'),
      'supabaseIntegrations',
      c.get('supabaseBinding'),
      { key: 'supabase', name: 'Supabase' },
    )

    return c.body(null, 204)
  },
)
router.include(integrationRouter)

export const supabaseIntegrationsRoutes = router.mount()

type Draft = Pick<
  SupabaseIntegrationBinding,
  | 'supabaseOrgId'
  | 'handle'
  | 'email'
  | 'composioAccountId'
  | 'composioUserId'
  | 'authorizedBy'
  | 'writeEnabled'
>

export async function persistSupabaseBinding(
  teamId: ObjectId,
  draft: Draft,
  access: BindingAccess,
): Promise<Record<string, string>> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { supabaseIntegrations: 1 } },
  )
  const existing = doc?.supabaseIntegrations?.find(
    (binding) =>
      binding.supabaseOrgId === draft.supabaseOrgId && binding.authorizedBy === draft.authorizedBy,
  )
  const binding: SupabaseIntegrationBinding = {
    ...draft,
    id: existing?.id ?? new ObjectId(),
    label: existing?.label ?? draft.handle,
    createdAt: existing?.createdAt ?? new Date(),
    access: existing?.access ?? access,
    // Only an explicit consent changes the flag; a reconnect otherwise keeps what the binding had.
    writeEnabled: draft.writeEnabled === true || existing?.writeEnabled === true,
  }

  if (existing) {
    const result = await teamByosBindings().updateOne(
      { _id: teamId, 'supabaseIntegrations.id': existing.id },
      { $set: { 'supabaseIntegrations.$': binding, updatedAt: new Date() } },
    )

    if (!result.matchedCount)
      throw new AppError(
        409,
        'supabase_reconnect_conflict',
        'Supabase connection changed during authorization. Try again.',
      )
    if (existing.composioAccountId !== binding.composioAccountId) {
      await deleteComposioAccount(existing.composioAccountId).catch((error: unknown) => {
        logError('supabase.previous_connection_cleanup_failed', error)
      })
    }
  } else {
    // `$push` owns supabaseIntegrations here, so the insert defaults must not set it too.
    const { supabaseIntegrations: _pushed, ...insertDefaults } = emptyTeamByosBindings()

    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { supabaseIntegrations: binding },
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
