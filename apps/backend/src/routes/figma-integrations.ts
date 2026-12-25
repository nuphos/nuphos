import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { figmaConnectLink } from '@/lib/byos/figma'
import { requestedBindingShare } from '@/lib/byos/initial-access'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import {
  disconnectComposioBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireFigmaIntegration,
} from '@/middleware/auth'
import {
  connectorOAuthReady,
  emptyTeamByosBindings,
  figmaPendingOAuth,
  teamByosBindings,
} from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { FigmaIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { BindingAccess, FigmaIntegrationBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/figma-integrations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// Figma connects through a Composio-managed OAuth app, like Trello: Composio
// holds the grant and the agent reaches Figma only through the allow-listed
// tool proxy in routes/agent-sessions/figma.ts. No token is ever handed out.

export function publicView(binding: FigmaIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    handle: binding.handle,
    email: binding.email,
    authorizedBy: binding.authorizedBy,
    createdAt: binding.createdAt,
  }
}

router.handle('teams.figmaIntegrations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { figmaIntegrations: 1 } },
  )

  return c.json({
    integrations: visibleBindings(doc?.figmaIntegrations, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.figmaIntegrations.startOauth.create',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const requesterUserId = c.get('userId')
    const state = randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + 10 * 60_000)
    const base = publicBackendUrl()

    if (!base?.startsWith('https://'))
      throw new AppError(503, 'figma_not_configured', 'A public HTTPS backend URL is required')
    const callback = new URL('/figma-app/setup', base)

    callback.searchParams.set('state', state)
    const link = await figmaConnectLink(
      composioUserId(teamId.toHexString(), requesterUserId),
      callback.href,
    )

    await figmaPendingOAuth().insertOne({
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
  'teams.figmaIntegrations.startOauth.delete',
  requireTeamRole('ADMINISTRATOR'),
  async (c) => {
    const owner = {
      _id: c.req.param('state'),
      teamId: parseObjectId(c.get('teamId'), 'teamId'),
      requesterUserId: c.get('userId'),
    }
    const pending = await figmaPendingOAuth().findOneAndDelete(owner)
    // Once the browser step ran, the grant waits as a staged record instead. A
    // cancel or timeout must discard that too, or its Composio connection stays
    // behind holding a live Figma grant that no binding lists or disconnects.
    const staged = pending
      ? null
      : await connectorOAuthReady().findOneAndDelete({ ...owner, provider: 'figma' })
    const accountId = pending?.composioAccountId ?? staged?.binding.composioAccountId

    if (typeof accountId === 'string') await deleteComposioAccount(accountId)

    return c.body(null, 204)
  },
)

const integrationRouter = createRouter(
  '/teams/:teamId/figma-integrations/:integrationId',
  new Hono<{ Variables: FigmaIntegrationVariables }>(),
)

integrationRouter.use(requireFigmaIntegration())
handleBindingAccess(
  integrationRouter,
  { get: 'teams.figmaIntegrations.access.list', put: 'teams.figmaIntegrations.access.put' },
  'figmaIntegrations',
  (c) => c.get('figmaBinding'),
)
integrationRouter.handle('teams.figmaIntegrations.get', (c) =>
  c.json(publicView(c.get('figmaBinding'))),
)
integrationRouter.handle(
  'teams.figmaIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('figmaAccess'),
  async (c) => {
    await disconnectComposioBinding(
      c,
      parseObjectId(c.get('teamId'), 'teamId'),
      'figmaIntegrations',
      c.get('figmaBinding'),
      { key: 'figma', name: 'Figma' },
    )

    return c.body(null, 204)
  },
)
router.include(integrationRouter)

export const figmaIntegrationsRoutes = router.mount()

type Draft = Pick<
  FigmaIntegrationBinding,
  'figmaUserId' | 'handle' | 'email' | 'composioAccountId' | 'composioUserId' | 'authorizedBy'
>

export async function persistFigmaBinding(
  teamId: ObjectId,
  draft: Draft,
  access: BindingAccess,
): Promise<Record<string, string>> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { figmaIntegrations: 1 } },
  )
  const existing = doc?.figmaIntegrations?.find(
    (binding) =>
      binding.figmaUserId === draft.figmaUserId && binding.authorizedBy === draft.authorizedBy,
  )
  const binding: FigmaIntegrationBinding = {
    ...draft,
    id: existing?.id ?? new ObjectId(),
    label: existing?.label ?? draft.handle,
    createdAt: existing?.createdAt ?? new Date(),
    access: existing?.access ?? access,
  }

  if (existing) {
    const result = await teamByosBindings().updateOne(
      { _id: teamId, 'figmaIntegrations.id': existing.id },
      { $set: { 'figmaIntegrations.$': binding, updatedAt: new Date() } },
    )

    if (!result.matchedCount)
      throw new AppError(
        409,
        'figma_reconnect_conflict',
        'Figma connection changed during authorization. Try again.',
      )
    if (existing.composioAccountId !== binding.composioAccountId) {
      await deleteComposioAccount(existing.composioAccountId).catch((error: unknown) => {
        logError('figma.previous_connection_cleanup_failed', error)
      })
    }
  } else {
    // `$push` owns figmaIntegrations here, so the insert defaults must not set it too.
    const { figmaIntegrations: _pushed, ...insertDefaults } = emptyTeamByosBindings()

    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { figmaIntegrations: binding },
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
