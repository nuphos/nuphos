import { Hono } from 'hono'

import { canSeeBinding } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { tencentHandleFor } from '@/lib/byos/handles'
import { listTkeClusters, generateTkeKubeconfig, tencentBootstrapRegion } from '@/lib/byos/tencent'
import { listCvmInstances } from '@/lib/byos/tencent-cvm'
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
import type { TencentAccountBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

type TencentAccountVariables = TeamAuthVariables & {
  tencentBinding: TencentAccountBinding
}

/**
 * Resolve the `:accountId` binding and pin it on ctx. Deliberately does NOT
 * assume the role: admin repair routes (DELETE, access) must keep working even
 * when the OIDC connector is unconfigured. Routes that actually call TKE assume
 * the role lazily via `tencentHandleFor`.
 */
function requireTencentAccount(): MiddlewareHandler<{ Variables: TencentAccountVariables }> {
  return async (c, next) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const accountIdParam = c.req.param('accountId')

    if (!accountIdParam) throw new AppError(400, 'invalid_request', 'Missing accountId param')
    const accountId = parseObjectId(accountIdParam, 'accountId')
    const doc = await teamByosBindings().findOne(
      { _id: teamId },
      { projection: { tencentAccounts: 1 } },
    )
    const binding = (doc?.tencentAccounts ?? []).find((b) => b.id.equals(accountId))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(404, 'tencent_account_not_found', 'Tencent account binding not found')
    }
    c.set('tencentBinding', binding)
    await next()
  }
}

export const tencentAccountRouter = createRouter(
  '/teams/:teamId/tencent-accounts/:accountId',
  new Hono<{ Variables: TencentAccountVariables }>(),
)

tencentAccountRouter.use(requireTencentAccount())

handleBindingAccess(
  tencentAccountRouter,
  { get: 'teams.tencentAccounts.access.list', put: 'teams.tencentAccounts.access.put' },
  'tencentAccounts',
  (c) => c.get('tencentBinding'),
)

tencentAccountRouter.handle(
  'teams.tencentAccounts.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('tencentBinding'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const accountId = c.get('tencentBinding').id

    await disconnectBinding(c, teamId, 'tencentAccounts', { id: accountId })

    return c.body(null, 204)
  },
)

// Below: any team member with allow-list access to this binding.
tencentAccountRouter.use(async (c, next) => {
  if (!canRequestUseBinding(c, c.get('tencentBinding').access)) {
    throw new AppError(403, 'forbidden', 'You do not have access to this Tencent binding')
  }
  await next()
})

tencentAccountRouter.handle('teams.tencentAccounts.get', (c) => {
  const b = c.get('tencentBinding')

  return c.json({
    accountId: b.id.toHexString(),
    label: b.label,
    site: b.site ?? 'china',
    roleArn: b.roleArn,
  })
})

// The team's own short-lived STS credentials for the sandbox/agent (tccli) —
// gated by the binding's member allow-list above. Assumes the role fresh; the
// token accompanies the temporary secretId/secretKey. `defaultRegion` lets the
// CLI setup pick a region the credentials authenticate against.
tencentAccountRouter.use('/credentials', requireTeamRole('ADMINISTRATOR', 'EDITOR'))
tencentAccountRouter.handle('teams.tencentCredentials.get', async (c) => {
  const handle = await tencentHandleFor(c.get('tencentBinding'), c.get('teamId'))

  // Reusable secret — never cache in clients or intermediaries.
  c.header('Cache-Control', 'no-store')

  return c.json({
    secretId: handle.secretId,
    secretKey: handle.secretKey,
    token: handle.token,
    site: handle.site,
    defaultRegion: tencentBootstrapRegion(handle.site),
  })
})

tencentAccountRouter.handle('teams.tencentClusters.list', async (c) => {
  const result = await listTkeClusters(
    await tencentHandleFor(c.get('tencentBinding'), c.get('teamId')),
  )

  return c.json(result)
})

// CVM (Cloud Virtual Machine) servers — read-only list, mirroring AWS EC2.
tencentAccountRouter.handle('teams.tencentAccounts.cvmInstances.list', async (c) => {
  const result = await listCvmInstances(
    await tencentHandleFor(c.get('tencentBinding'), c.get('teamId')),
  )

  return c.json(result)
})

// `:clusterId` is the TKE cluster id (cls-xxxx).
tencentAccountRouter.use(
  '/clusters/:clusterId/kubeconfig',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
)
tencentAccountRouter.handle('teams.tencentAccounts.clusters.kubeconfig.list', async (c) => {
  const clusterId = c.req.param('clusterId')
  const handle = await tencentHandleFor(c.get('tencentBinding'), c.get('teamId'))
  let region = c.req.query('region') || undefined

  if (!region) {
    const list = await listTkeClusters(handle)
    const found = list.clusters.find((cl) => cl.tencentClusterId === clusterId)

    if (!found) {
      throw new AppError(404, 'cluster_not_found', `Cluster ${clusterId} not found in this account`)
    }
    region = found.region
  }

  const result = await generateTkeKubeconfig(handle, region, clusterId)

  if (!result) {
    throw new AppError(404, 'cluster_not_found', `Cluster ${clusterId} not found in ${region}`)
  }

  // Kubeconfig embeds credentials — never cache.
  c.header('Cache-Control', 'no-store')
  c.header('Content-Type', 'application/yaml; charset=utf-8')
  c.header('X-Kubeconfig-Expires-At', result.expiresAt.toISOString())

  return c.body(result.kubeconfig)
})
