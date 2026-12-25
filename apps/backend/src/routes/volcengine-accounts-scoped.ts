import { Hono } from 'hono'

import { canSeeBinding } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { volcengineHandleFor } from '@/lib/byos/handles'
import { listVkeClusters, generateVkeKubeconfig, BOOTSTRAP_REGION } from '@/lib/byos/volcengine'
import { listVolcEcsInstances, getVolcRegions } from '@/lib/byos/volcengine-ecs'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import {
  canRequestUseBinding,
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
} from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { VolcengineAccountBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

type VolcengineAccountVariables = TeamAuthVariables & {
  volcengineBinding: VolcengineAccountBinding
}

/**
 * Resolve the `:accountId` binding and pin it on ctx. Deliberately does NOT
 * assume the role: admin repair routes (DELETE, access) must keep working even
 * when the OIDC connector is unconfigured. Routes that call VKE/ECS assume the
 * role lazily via `volcengineHandleFor`.
 */
function requireVolcengineAccount(): MiddlewareHandler<{ Variables: VolcengineAccountVariables }> {
  return async (c, next) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const accountIdParam = c.req.param('accountId')

    if (!accountIdParam) throw new AppError(400, 'invalid_request', 'Missing accountId param')
    const accountId = parseObjectId(accountIdParam, 'accountId')
    const doc = await teamByosBindings().findOne(
      { _id: teamId },
      { projection: { volcengineAccounts: 1 } },
    )
    const binding = (doc?.volcengineAccounts ?? []).find((b) => b.id.equals(accountId))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'volcengine_account_not_found',
        'Volcengine account binding not found',
      )
    }
    c.set('volcengineBinding', binding)
    await next()
  }
}

export const volcengineAccountRouter = createRouter(
  '/teams/:teamId/volcengine-accounts/:accountId',
  new Hono<{ Variables: VolcengineAccountVariables }>(),
)

volcengineAccountRouter.use(requireVolcengineAccount())

handleBindingAccess(
  volcengineAccountRouter,
  { get: 'teams.volcengineAccounts.access.list', put: 'teams.volcengineAccounts.access.put' },
  'volcengineAccounts',
  (c) => c.get('volcengineBinding'),
)

volcengineAccountRouter.handle(
  'teams.volcengineAccounts.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('volcengineBinding'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const accountId = c.get('volcengineBinding').id

    await disconnectBinding(c, teamId, 'volcengineAccounts', { id: accountId })

    return c.body(null, 204)
  },
)

// Below: any team member with allow-list access to this binding.
volcengineAccountRouter.use(async (c, next) => {
  if (!canRequestUseBinding(c, c.get('volcengineBinding').access)) {
    throw new AppError(403, 'forbidden', 'You do not have access to this Volcengine binding')
  }
  await next()
})

volcengineAccountRouter.handle('teams.volcengineAccounts.get', (c) => {
  const b = c.get('volcengineBinding')

  return c.json({ accountId: b.id.toHexString(), label: b.label, roleTrn: b.roleTrn })
})

// The team's own short-lived credentials for the sandbox/agent (ve CLI) —
// gated by the binding's member allow-list above. Assumes the role fresh; the
// SessionToken accompanies the temporary AK/SK. `defaultRegion` lets the CLI
// setup pick a region the credentials can authenticate against.
volcengineAccountRouter.use('/credentials', requireTeamRole('ADMINISTRATOR', 'EDITOR'))
volcengineAccountRouter.handle('teams.volcengineCredentials.get', async (c) => {
  const handle = await volcengineHandleFor(c.get('volcengineBinding'), c.get('teamId'))

  // Reusable secret — never cache in clients or intermediaries.
  c.header('Cache-Control', 'no-store')

  return c.json({
    accessKeyId: handle.accessKeyId,
    secretAccessKey: handle.secretAccessKey,
    sessionToken: handle.sessionToken,
    defaultRegion: BOOTSTRAP_REGION,
  })
})

// VKE's ListClusters is region-scoped — sweep the account's ECS region list.
volcengineAccountRouter.handle('teams.volcengineClusters.list', async (c) => {
  const handle = await volcengineHandleFor(c.get('volcengineBinding'), c.get('teamId'))
  const regions = await getVolcRegions(handle)
  const result = await listVkeClusters(handle, regions)

  return c.json(result)
})

// ECS (Elastic Compute Service) servers — read-only list, mirroring AWS EC2.
volcengineAccountRouter.handle('teams.volcengineEcsInstances.list', async (c) => {
  const result = await listVolcEcsInstances(
    await volcengineHandleFor(c.get('volcengineBinding'), c.get('teamId')),
  )

  return c.json(result)
})

// `:clusterId` is the VKE cluster id.
volcengineAccountRouter.use(
  '/clusters/:clusterId/kubeconfig',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
)
volcengineAccountRouter.handle('teams.volcengineAccounts.clusters.kubeconfig.list', async (c) => {
  const clusterId = c.req.param('clusterId')
  const handle = await volcengineHandleFor(c.get('volcengineBinding'), c.get('teamId'))
  let region = c.req.query('region') || undefined

  if (!region) {
    const regions = await getVolcRegions(handle)
    const list = await listVkeClusters(handle, regions)
    const found = list.clusters.find((cl) => cl.volcengineClusterId === clusterId)

    if (!found) {
      throw new AppError(404, 'cluster_not_found', `Cluster ${clusterId} not found in this account`)
    }
    region = found.region
  }

  // fresh=1 issues a NEW credential instead of reusing an existing one — used
  // by the desktop's RBAC re-check, because VKE grants only apply to
  // kubeconfigs issued after the grant.
  const fresh = c.req.query('fresh') === '1' || c.req.query('fresh') === 'true'
  const result = await generateVkeKubeconfig(handle, region, clusterId, { fresh })

  if (!result) {
    throw new AppError(404, 'cluster_not_found', `Cluster ${clusterId} not found in ${region}`)
  }

  // Kubeconfig embeds credentials — never cache.
  c.header('Cache-Control', 'no-store')
  c.header('Content-Type', 'application/yaml; charset=utf-8')
  c.header('X-Kubeconfig-Expires-At', result.expiresAt.toISOString())

  return c.body(result.kubeconfig)
})
