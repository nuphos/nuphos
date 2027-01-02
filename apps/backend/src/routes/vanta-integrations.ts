import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { bindingShareSchema, newBindingAccess } from '@/lib/byos/initial-access'
import { encryptVantaSecret } from '@/lib/byos/secrets'
import {
  getVantaAccessToken,
  listVantaTests,
  verifyVantaClientCredentials,
  invalidateVantaAccessToken,
  VantaApiError,
} from '@/lib/byos/vanta'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireVantaIntegration,
  requireVantaMemberAccess,
} from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { VantaIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { VantaIntegrationBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/vanta-integrations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// client_credentials bind: the team pastes its own "Manage Vanta" app's
// client_id (vci_…) and client_secret (vcs_…). Works without Vanta partner
// approval.
const bindSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    clientId: z.string().trim().min(1).max(200),
    clientSecret: z.string().trim().min(1).max(400),
    share: bindingShareSchema.optional(),
  })
  .strict()

export function publicView(binding: VantaIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    orgDisplayName: binding.orgDisplayName,
    authType: binding.authType,
    createdAt: binding.createdAt,
  }
}

router.handle('teams.vantaIntegrations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { vantaIntegrations: 1 } },
  )

  return c.json({
    integrations: visibleBindings(doc?.vantaIntegrations, c.get('userId')).map(publicView),
  })
})

router.handle(
  'teams.vantaIntegrations.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const { label, clientId, clientSecret } = c.req.valid('json')

    await verifyVantaClientCredentials(clientId, clientSecret).catch((err: unknown) => {
      if (err instanceof VantaApiError && (err.status === 400 || err.status === 401)) {
        throw new AppError(
          400,
          'invalid_vanta_credentials',
          'The Vanta client ID or secret is invalid or has been revoked.',
        )
      }
      throw new AppError(
        502,
        'vanta_api_unavailable',
        `Could not reach Vanta API: ${(err as Error).message}`,
      )
    })

    const now = new Date()
    const binding: VantaIntegrationBinding = {
      id: new ObjectId(),
      label,
      orgDisplayName: null,
      authType: 'client_credentials',
      clientCredentials: {
        clientId,
        encryptedClientSecret: encryptVantaSecret(clientSecret),
      },
      createdAt: now,
      access: await newBindingAccess(c, { now }),
    }

    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { vantaIntegrations: binding },
        $set: { updatedAt: now },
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

    return c.json(publicView(binding), 201)
  },
)

const integrationRouter = createRouter(
  '/teams/:teamId/vanta-integrations/:integrationId',
  new Hono<{ Variables: VantaIntegrationVariables }>(),
)

integrationRouter.use(requireVantaIntegration())
handleBindingAccess(
  integrationRouter,
  { get: 'teams.vantaIntegrations.access.list', put: 'teams.vantaIntegrations.access.put' },
  'vantaIntegrations',
  (c) => c.get('vantaBinding'),
)

integrationRouter.handle('teams.vantaIntegrations.get', (c) => {
  return c.json({
    id: c.get('vantaIntegrationId'),
    label: c.get('vantaIntegrationLabel'),
    orgDisplayName: c.get('vantaBinding').orgDisplayName,
    authType: c.get('vantaBinding').authType,
  })
})

integrationRouter.handle(
  'teams.vantaIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('vantaAccess'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const integrationId = new ObjectId(c.get('vantaIntegrationId'))
    const result = await disconnectBinding(c, teamId, 'vantaIntegrations', { id: integrationId })

    if (result.modifiedCount === 0) {
      throw new AppError(404, 'vanta_integration_not_bound', 'Vanta integration not found')
    }
    invalidateVantaAccessToken(teamId, integrationId)

    return c.body(null, 204)
  },
)

const testsQuerySchema = z
  .object({
    // Defaults to the failing/needs-work tests — the compliance issues to solve.
    status: z
      .enum(['OK', 'DEACTIVATED', 'NEEDS_ATTENTION', 'IN_PROGRESS', 'INVALID', 'NOT_APPLICABLE'])
      .optional(),
    // When 'true', restrict to infrastructure-facing categories.
    infraOnly: z.enum(['true', 'false']).optional(),
  })
  .strict()

// Server-side proxy: the agent (and desktop) read failing tests via this route
// so the raw Vanta token never leaves the backend. The agent's Vanta skill
// prefers this over the raw /credentials token.
integrationRouter.handle(
  'teams.vantaIntegrations.tests.list',
  requireVantaMemberAccess(),
  zv('query', testsQuerySchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const { status, infraOnly } = c.req.valid('query')
    const token = await getVantaAccessToken(teamId, c.get('vantaBinding')).catch((err: unknown) => {
      if (err instanceof VantaApiError && (err.status === 400 || err.status === 401)) {
        throw new AppError(
          400,
          'invalid_vanta_credentials',
          'The stored Vanta credentials are no longer valid. Re-bind the integration.',
        )
      }
      throw new AppError(502, 'vanta_api_unavailable', (err as Error).message)
    })
    const tests = await listVantaTests(token, {
      statusFilter: status ?? 'NEEDS_ATTENTION',
      infraOnly: infraOnly === 'true',
    }).catch((err: unknown) => {
      throw new AppError(502, 'vanta_api_error', (err as Error).message)
    })

    return c.json({ tests })
  },
)

// No raw-credential endpoint: Vanta is read-only and fully served by the
// server-side /tests proxy above, so the access token never leaves the backend.

router.include(integrationRouter)

export const vantaIntegrationsRoutes = router.mount()
