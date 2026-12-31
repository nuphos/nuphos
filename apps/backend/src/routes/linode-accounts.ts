import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { appendEnvironmentBinding } from '@/lib/byos/environment-bindings'
import { bindingShareSchema, newBindingAccess } from '@/lib/byos/initial-access'
import {
  listLinodeInstances,
  listLkeClusters,
  getLkeKubeconfig,
  verifyLinodeToken,
  LinodeApiError,
} from '@/lib/byos/linode'
import { encryptLinodeToken, decryptLinodeToken } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireLinodeAccount,
  requireLinodeMemberAccess,
  requireTeamRole,
} from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { LinodeAccountVariables, TeamAuthVariables } from '@/middleware/auth'
import type { LinodeAccountBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/linode-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

const bindSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    token: z.string().trim().min(1),
    share: bindingShareSchema.optional(),
  })
  .strict()

export function publicView(binding: LinodeAccountBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    createdAt: binding.createdAt,
  }
}

router.handle('teams.linodeAccounts.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { linodeAccounts: 1 } },
  )

  return c.json({ accounts: visibleBindings(doc?.linodeAccounts, c.get('userId')).map(publicView) })
})

router.handle(
  'teams.linodeAccounts.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const { label, token } = c.req.valid('json')

    // Refuse before the credential round trips below: a workspace at its
    // plan's environment limit shouldn't finish a bind it can't keep.

    await verifyLinodeToken({ token }).catch((err: unknown) => {
      if (err instanceof LinodeApiError && err.status === 401) {
        throw new AppError(
          400,
          'invalid_linode_token',
          'The Linode Personal Access Token is invalid or has been revoked.',
        )
      }
      throw new AppError(
        502,
        'linode_api_unavailable',
        `Could not reach Linode API: ${(err as Error).message}`,
      )
    })

    const encryptedToken = encryptLinodeToken(token)
    const now = new Date()
    const binding: LinodeAccountBinding = {
      id: new ObjectId(),
      label,
      encryptedToken,
      createdAt: now,
      access: await newBindingAccess(c, { now }),
    }

    await appendEnvironmentBinding(
      teamId,
      {},
      {
        $push: { linodeAccounts: binding },
        $set: { updatedAt: now },
      },
    )

    return c.json(publicView(binding), 201)
  },
)

const account = createRouter(
  '/teams/:teamId/linode-accounts/:accountId',
  new Hono<{ Variables: LinodeAccountVariables }>(),
)

account.use(requireLinodeAccount())
handleBindingAccess(
  account,
  { get: 'teams.linodeAccounts.access.list', put: 'teams.linodeAccounts.access.put' },
  'linodeAccounts',
  (c) => ({
    id: c.get('linodeAccountId'),
    access: c.get('linodeAccess'),
  }),
)

account.handle('teams.linodeAccounts.get', (c) => {
  return c.json({
    id: c.get('linodeAccountId'),
    label: c.get('linodeAccountLabel'),
  })
})

account.handle(
  'teams.linodeAccounts.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('linodeAccess'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const accountId = new ObjectId(c.get('linodeAccountId'))
    const result = await disconnectBinding(c, teamId, 'linodeAccounts', { id: accountId })

    if (result.modifiedCount === 0) {
      throw new AppError(404, 'linode_account_not_bound', 'Linode account not found')
    }

    return c.body(null, 204)
  },
)

account.use(requireLinodeMemberAccess())
account.use('/credentials', requireTeamRole('ADMINISTRATOR', 'EDITOR'))
account.handle('teams.linodeAccounts.credentials.list', async (c) => {
  const token = decryptLinodeToken(c.get('linodeEncryptedToken'))

  return c.json({ token })
})

account.handle('teams.linodeInstances.list', async (c) => {
  const token = decryptLinodeToken(c.get('linodeEncryptedToken'))
  const instances = await listLinodeInstances({ token }).catch((err: unknown) => {
    throw new AppError(502, 'linode_api_error', (err as Error).message)
  })

  return c.json({ instances })
})

account.handle('teams.linodeLkeClusters.list', async (c) => {
  const token = decryptLinodeToken(c.get('linodeEncryptedToken'))
  const clusters = await listLkeClusters({ token }).catch((err: unknown) => {
    throw new AppError(502, 'linode_api_error', (err as Error).message)
  })

  return c.json({ clusters })
})

account.use('/lke-clusters/:clusterId/kubeconfig', requireTeamRole('ADMINISTRATOR', 'EDITOR'))
account.handle('teams.linodeAccounts.lkeClusters.kubeconfig.list', async (c) => {
  const clusterIdParam = c.req.param('clusterId')
  const clusterId = Number(clusterIdParam)

  if (!Number.isInteger(clusterId) || clusterId <= 0) {
    throw new AppError(400, 'invalid_cluster_id', 'clusterId must be a positive integer')
  }
  const token = decryptLinodeToken(c.get('linodeEncryptedToken'))
  const yaml = await getLkeKubeconfig({ token }, clusterId).catch((err: unknown) => {
    throw new AppError(502, 'linode_api_error', (err as Error).message)
  })

  return new Response(yaml, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
})

router.include(account)

export const linodeAccountsRoutes = router.mount()
