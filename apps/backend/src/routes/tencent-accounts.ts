import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { accessView, canUseBinding, visibleBindings } from '@/lib/byos/access'
import { tencentConnectorSchema } from '@/lib/byos/connector-schemas'
import { appendCheckedBinding } from '@/lib/byos/environment-bindings'
import { newBindingAccess } from '@/lib/byos/initial-access'
import { verifyTencentRole, tencentOidcInfo } from '@/lib/byos/tencent'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { assertMayBindRole, canRequestUseBinding, requireTeamRole } from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'
import { tencentAccountRouter } from '@/routes/tencent-accounts-scoped'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { TencentAccountBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/tencent-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// OIDC federation details the customer needs to register Nuphos as a CAM OIDC
// identity provider and pin their role's trust policy: issuer URL, audience
// (client id), and this team's subject claim. Team-scoped; safe to expose.
router.handle('teams.tencentAccounts.oidcInfo.list', (c) => {
  return c.json(tencentOidcInfo(c.get('teamId')))
})

// Shared by the list GET below and the aggregated /connectors endpoint.
export function tencentAccountsView(
  bindings: TencentAccountBinding[] | undefined,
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
    // Admins pass the member-access gate regardless of the allow-list, so
    // report canUse accordingly (matches the scoped route's gate).
    canUse: canUseBinding(b.access, userId, teamRole),
    createdAt: b.createdAt,
  }))
}

router.handle('teams.tencentAccounts.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { tencentAccounts: 1 } },
  )

  return c.json({
    accounts: tencentAccountsView(doc?.tencentAccounts, c.get('userId'), c.get('teamRole')),
  })
})

router.handle(
  'teams.tencentAccounts.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', tencentConnectorSchema),
  async (c) => {
    const { label, site, roleArn, providerId } = c.req.valid('json')
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const bound = await teamByosBindings().findOne(
      { _id: teamId },
      { projection: { tencentAccounts: 1 } },
    )

    // A binding saved in the older role/<id> form names its role by an id we
    // cannot match to a name, so while someone else holds one privately in
    // this account, no other role in it can be bound past them.
    const uin = /uin\/(\d+)/.exec(roleArn)?.[1]
    const check = (bindings: TencentAccountBinding[]) => {
      assertMayBindRole(c, bindings, (b: { roleArn: string }) => b.roleArn, roleArn)
      const heldById = bindings.some(
        (binding) =>
          /uin\/(\d+):role\//.exec(binding.roleArn)?.[1] === uin &&
          !canRequestUseBinding(c, binding.access),
      )

      if (heldById) {
        throw new AppError(
          403,
          'identity_bound_privately',
          `Another member has a private connection to Tencent account ${uin ?? ''} saved by role id. Ask them to share it, or to connect it again by role name.`,
        )
      }
    }

    check(bound?.tencentAccounts ?? [])

    // Refuse before the credential round trips below: a workspace at its
    // plan's environment limit shouldn't finish a bind it can't keep.

    // Fail fast on a missing/incorrect trust policy before storing a dead binding.
    await verifyTencentRole(roleArn, providerId, c.get('teamId'), site)

    const id = new ObjectId()
    const createdAt = new Date()
    const access = await newBindingAccess(c, { now: createdAt })

    const inserted = await appendCheckedBinding(
      teamId,
      'tencentAccounts',
      check,
      { 'tencentAccounts.roleArn': { $ne: roleArn } },
      {
        $push: { tencentAccounts: { id, label, site, roleArn, providerId, createdAt, access } },
        $set: { updatedAt: createdAt },
      },
    )

    if (!inserted) {
      throw new AppError(409, 'account_already_bound', `Tencent role ${roleArn} is already bound`)
    }

    return c.json({ accountId: id.toHexString(), label, site, roleArn, createdAt }, 201)
  },
)

router.include(tencentAccountRouter)

export const tencentAccountsRoutes = router.mount()
