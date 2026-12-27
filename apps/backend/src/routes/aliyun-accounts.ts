import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { accessView, canUseBinding, visibleBindings } from '@/lib/byos/access'
import { verifyAliyunRole, aliyunOidcInfo } from '@/lib/byos/aliyun'
import { aliyunConnectorSchema } from '@/lib/byos/connector-schemas'
import { appendCheckedBinding } from '@/lib/byos/environment-bindings'
import { newBindingAccess } from '@/lib/byos/initial-access'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { assertMayBindRole, requireTeamRole } from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { aliyunAccountRouter } from '@/routes/aliyun-accounts-scoped'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { AliyunAccountBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/aliyun-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// OIDC federation details the customer needs to register Nuphos as a RAM OIDC
// identity provider and pin their role's trust policy: issuer URL, audience
// (client id), and this team's subject claim. Team-scoped; safe to expose.
router.handle('teams.aliyunAccounts.oidcInfo.list', (c) => {
  return c.json(aliyunOidcInfo(c.get('teamId')))
})

// Shared by the list GET below and the aggregated /connectors endpoint.
export function aliyunAccountsView(
  bindings: AliyunAccountBinding[] | undefined,
  userId: string,
  teamRole: string,
) {
  const all = bindings ?? []
  const seen = visibleBindings(all, userId)

  return seen.map((b) => ({
    accountId: b.id.toHexString(),
    label: b.label,
    site: b.site ?? 'china',
    roleArn: b.roleArn,
    access: accessView(b.access),
    canUse: canUseBinding(b.access, userId, teamRole),
    createdAt: b.createdAt,
  }))
}

router.handle('teams.aliyunAccounts.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { aliyunAccounts: 1 } },
  )

  return c.json({
    accounts: aliyunAccountsView(doc?.aliyunAccounts, c.get('userId'), c.get('teamRole')),
  })
})

router.handle(
  'teams.aliyunAccounts.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', aliyunConnectorSchema),
  async (c) => {
    const { label, site, roleArn, oidcProviderArn } = c.req.valid('json')
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const bound = await teamByosBindings().findOne(
      { _id: teamId },
      { projection: { aliyunAccounts: 1 } },
    )

    const check = (bindings: AliyunAccountBinding[]) => {
      assertMayBindRole(c, bindings, (b: { roleArn: string }) => b.roleArn, roleArn)
    }

    check(bound?.aliyunAccounts ?? [])

    // Refuse before the credential round trips below: a workspace at its
    // plan's environment limit shouldn't finish a bind it can't keep.

    // Fail fast on a missing/incorrect trust policy before storing a dead binding.
    await verifyAliyunRole(roleArn, oidcProviderArn, c.get('teamId'), site)

    const id = new ObjectId()
    const createdAt = new Date()
    const access = await newBindingAccess(c, { now: createdAt })

    const inserted = await appendCheckedBinding(
      teamId,
      'aliyunAccounts',
      check,
      { 'aliyunAccounts.roleArn': { $ne: roleArn } },
      {
        $push: { aliyunAccounts: { id, label, site, roleArn, oidcProviderArn, createdAt, access } },
        $set: { updatedAt: createdAt },
      },
    )

    if (!inserted) {
      throw new AppError(
        409,
        'account_already_bound',
        `Alibaba Cloud role ${roleArn} is already bound`,
      )
    }

    return c.json({ accountId: id.toHexString(), label, site, roleArn, createdAt }, 201)
  },
)

router.include(aliyunAccountRouter)

export const aliyunAccountsRoutes = router.mount()
