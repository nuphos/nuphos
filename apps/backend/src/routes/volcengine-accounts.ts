import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { accessView, canUseBinding, visibleBindings } from '@/lib/byos/access'
import { volcengineConnectorSchema } from '@/lib/byos/connector-schemas'
import { appendCheckedBinding } from '@/lib/byos/environment-bindings'
import { newBindingAccess } from '@/lib/byos/initial-access'
import { verifyVolcengineRole, volcengineOidcInfo } from '@/lib/byos/volcengine'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { assertMayBindRole, requireTeamRole } from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'
import { volcengineAccountRouter } from '@/routes/volcengine-accounts-scoped'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { VolcengineAccountBinding } from '@/models'

const router = createRouter(
  '/teams/:teamId/volcengine-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// OIDC federation details the customer needs to register Nuphos as an IAM OIDC
// identity provider and pin their role's trust policy: issuer URL, audience
// (client id), and this team's subject claim. Team-scoped; safe to expose (all
// values are meant to be shared with the customer).
router.handle('teams.volcengineAccounts.oidcInfo.list', (c) => {
  return c.json(volcengineOidcInfo(c.get('teamId')))
})

// Shared by the list GET below and the aggregated /connectors endpoint.
export function volcengineAccountsView(
  bindings: VolcengineAccountBinding[] | undefined,
  userId: string,
  teamRole: string,
) {
  const all = bindings ?? []
  const seen = visibleBindings(all, userId)

  return seen.map((b) => ({
    accountId: b.id.toHexString(),
    label: b.label,
    roleTrn: b.roleTrn,
    access: accessView(b.access),
    canUse: canUseBinding(b.access, userId, teamRole),
    createdAt: b.createdAt,
  }))
}

router.handle('teams.volcengineAccounts.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { volcengineAccounts: 1 } },
  )

  return c.json({
    accounts: volcengineAccountsView(doc?.volcengineAccounts, c.get('userId'), c.get('teamRole')),
  })
})

router.handle(
  'teams.volcengineAccounts.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', volcengineConnectorSchema),
  async (c) => {
    const { label, roleTrn } = c.req.valid('json')
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const bound = await teamByosBindings().findOne(
      { _id: teamId },
      { projection: { volcengineAccounts: 1 } },
    )

    const check = (bindings: VolcengineAccountBinding[]) => {
      assertMayBindRole(c, bindings, (b: { roleTrn: string }) => b.roleTrn, roleTrn)
    }

    check(bound?.volcengineAccounts ?? [])

    // Refuse before the credential round trips below: a workspace at its
    // plan's environment limit shouldn't finish a bind it can't keep.

    // Fail fast on a missing/incorrect trust policy before storing a dead binding.
    await verifyVolcengineRole(roleTrn, c.get('teamId'))

    const id = new ObjectId()
    const createdAt = new Date()
    const access = await newBindingAccess(c, { now: createdAt })

    const inserted = await appendCheckedBinding(
      teamId,
      'volcengineAccounts',
      check,
      { 'volcengineAccounts.roleTrn': { $ne: roleTrn } },
      {
        $push: { volcengineAccounts: { id, label, roleTrn, createdAt, access } },
        $set: { updatedAt: createdAt },
      },
    )

    if (!inserted) {
      throw new AppError(
        409,
        'account_already_bound',
        `Volcengine role ${roleTrn} is already bound`,
      )
    }

    return c.json({ accountId: id.toHexString(), label, roleTrn, createdAt }, 201)
  },
)

router.include(volcengineAccountRouter)

export const volcengineAccountsRoutes = router.mount()
