import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { registerBindingAccessRoutes } from '@/lib/byos/access-routes'
import { bindingShareSchema, newBindingAccess } from '@/lib/byos/initial-access'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { items as vaultItems } from '@/lib/vault'
import {
  canRequestUseBinding,
  disconnectBinding,
  requireCanDisconnect,
  requireMonidIntegration,
  requireMonidMemberAccess,
  requireTeamRole,
} from '@/middleware/auth'
import { emptyTeamByosBindings, teamByosBindings } from '@/models'

import type { MonidIntegrationVariables, TeamAuthVariables } from '@/middleware/auth'
import type { MonidIntegrationBinding } from '@/models'

// Matches the item name rules enforced by /vault/items/:name.
const VAULT_ITEM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const bindSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    vaultItemName: z
      .string()
      .trim()
      .regex(VAULT_ITEM_NAME, 'vaultItemName must be a valid Nuphos Vault item name'),
    share: bindingShareSchema.optional(),
  })
  .strict()

export function publicView(binding: MonidIntegrationBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    vaultOwnerUserId: binding.vaultOwnerUserId,
    vaultItemName: binding.vaultItemName,
    createdAt: binding.createdAt,
  }
}

/**
 * Own Monid API key connections backed by Nuphos Vault.
 *
 * The API key itself is saved end-to-end encrypted in the caller's Nuphos Vault
 * on their device and never reaches this server. This router only binds the
 * Vault reference (`vaultOwnerUserId`, `vaultItemName`) to the team with
 * standard private/team connector access controls.
 */
export const monidIntegrationsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

monidIntegrationsRoutes.get('/', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { monidIntegrations: 1 } },
  )

  return c.json({
    integrations: (doc?.monidIntegrations ?? [])
      .filter((binding) => canRequestUseBinding(c, binding.access))
      .map(publicView),
  })
})

monidIntegrationsRoutes.post(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const userId = c.get('userId')
    const { label, vaultItemName } = c.req.valid('json')

    const existingItem = await vaultItems().findOne(
      { userId, name: vaultItemName },
      { projection: { _id: 1 } },
    )

    if (!existingItem) {
      throw new AppError(
        400,
        'vault_item_not_found',
        'Save the Monid API key in your Nuphos Vault before connecting it.',
      )
    }

    const now = new Date()
    const binding: MonidIntegrationBinding = {
      id: new ObjectId(),
      label,
      vaultOwnerUserId: userId,
      vaultItemName,
      createdAt: now,
      access: await newBindingAccess(c, { now }),
    }
    const { monidIntegrations: _omit, ...defaults } = emptyTeamByosBindings()

    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { monidIntegrations: binding },
        $set: { updatedAt: now },
        $setOnInsert: defaults,
      },
      { upsert: true },
    )

    return c.json(publicView(binding), 201)
  },
)

const integrationScoped = new Hono<{ Variables: MonidIntegrationVariables }>()

integrationScoped.use('*', requireMonidIntegration())
registerBindingAccessRoutes(integrationScoped, 'monidIntegrations', (c) => c.get('monidBinding'))

integrationScoped.get('/', requireMonidMemberAccess(), (c) =>
  c.json(publicView(c.get('monidBinding'))),
)

integrationScoped.delete(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('monidAccess'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const integrationId = new ObjectId(c.get('monidIntegrationId'))
    const result = await disconnectBinding(c, teamId, 'monidIntegrations', { id: integrationId })

    if (result.modifiedCount === 0) {
      throw new AppError(404, 'monid_integration_not_bound', 'Monid integration not found')
    }

    return c.body(null, 204)
  },
)

monidIntegrationsRoutes.route('/:integrationId', integrationScoped)
