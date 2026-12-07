import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { registerBindingAccessRoutes } from '@/lib/byos/access-routes'
import { bindingShareSchema, newBindingAccess } from '@/lib/byos/initial-access'
import { encryptTeableSecret } from '@/lib/byos/secrets'
import {
  credentialsFromBinding,
  listTeableBases,
  resolveTeableBaseUrl,
  TeableApiError,
} from '@/lib/byos/teable'
import { AppError } from '@/lib/errors'
import { OutboundBlockedError } from '@/lib/net/safe-outbound'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireTeamRole,
  requireTeableAccount,
  requireTeableMemberAccess,
} from '@/middleware/auth'
import { emptyTeamByosBindings, teamByosBindings } from '@/models'

import type { TeableAccountVariables, TeamAuthVariables } from '@/middleware/auth'
import type { TeableAccountBinding } from '@/models'

export const teableAccountsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

// Teable binds with a personal access token (Settings → Developer tools →
// Personal access tokens). No OAuth. Teable tokens have no named scopes; the
// member picks a permission preset, so the bind form asks for a Read-only one.
// `baseUrl` is blank for Teable Cloud, or a self-hosted instance's `/api` URL.
const bindSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    token: z.string().trim().min(1).max(400),
    baseUrl: z.string().trim().max(300).optional(),
    share: bindingShareSchema.optional(),
  })
  .strict()

export function publicView(binding: TeableAccountBinding) {
  return {
    id: binding.id.toHexString(),
    label: binding.label,
    baseUrl: binding.baseUrl,
    createdAt: binding.createdAt,
  }
}

teableAccountsRoutes.get('/', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { teableAccounts: 1 } },
  )

  return c.json({ accounts: (doc?.teableAccounts ?? []).map(publicView) })
})

teableAccountsRoutes.post(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const { label, token, baseUrl: rawBaseUrl } = c.req.valid('json')
    let baseUrl: string

    try {
      baseUrl = resolveTeableBaseUrl(rawBaseUrl)
    } catch (err) {
      throw new AppError(400, 'invalid_teable_base_url', (err as Error).message)
    }

    await listTeableBases({ baseUrl, token }).catch((err: unknown) => {
      if (err instanceof TeableApiError && (err.status === 401 || err.status === 403)) {
        throw new AppError(
          400,
          'invalid_teable_credentials',
          'The Teable token is invalid, expired or lacks the base|read_all permission.',
        )
      }
      if (err instanceof OutboundBlockedError) {
        throw new AppError(400, 'invalid_teable_base_url', err.message)
      }
      const message = err instanceof Error ? err.message : 'unknown error'

      throw new AppError(
        502,
        'teable_api_unavailable',
        `Could not reach the Teable API: ${message}`,
      )
    })

    const now = new Date()
    const binding: TeableAccountBinding = {
      id: new ObjectId(),
      label,
      baseUrl,
      encryptedToken: encryptTeableSecret(token),
      createdAt: now,
      // Starts closed (binder only): a Teable token reaches every base its
      // owner can see, so a new binding must not silently expose the CRM to the
      // whole team. Team admins are granted at the gate, not stored here.
      access: await newBindingAccess(c, { now, highPrivilege: true }),
    }

    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { teableAccounts: binding },
        $set: { updatedAt: now },
        $setOnInsert: emptyTeamByosBindings(),
      },
      { upsert: true },
    )

    return c.json(publicView(binding), 201)
  },
)

const accountScoped = new Hono<{ Variables: TeableAccountVariables }>()

accountScoped.use('*', requireTeableAccount())

accountScoped.get('/', (c) => {
  return c.json({
    id: c.get('teableAccountId'),
    label: c.get('teableAccountLabel'),
    baseUrl: c.get('teableBinding').baseUrl,
  })
})

accountScoped.delete(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('teableAccess'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const accountId = new ObjectId(c.get('teableAccountId'))
    const result = await disconnectBinding(c, teamId, 'teableAccounts', { id: accountId })

    if (result.modifiedCount === 0) {
      throw new AppError(404, 'teable_account_not_bound', 'Teable account not found')
    }

    return c.body(null, 204)
  },
)

registerBindingAccessRoutes(accountScoped, 'teableAccounts', (c) => c.get('teableBinding'))

// Server-side proxy so desktop can list bases without ever holding the token.
// The agent uses /credentials below and calls Teable directly instead.
accountScoped.get('/bases', requireTeableMemberAccess(), async (c) => {
  const bases = await listTeableBases(credentialsFromBinding(c.get('teableBinding'))).catch(
    (err: unknown) => {
      if (err instanceof TeableApiError && (err.status === 401 || err.status === 403)) {
        throw new AppError(
          400,
          'invalid_teable_credentials',
          'The stored Teable token is no longer valid. Re-bind the account.',
        )
      }
      if (err instanceof OutboundBlockedError) {
        throw new AppError(400, 'invalid_teable_base_url', err.message)
      }
      throw new AppError(502, 'teable_api_error', (err as Error).message)
    },
  )

  return c.json({ bases })
})

// Agent credential handout, mirroring upstash-accounts /credentials: the sandbox
// exchanges its NUPHOS_TOKEN for the binding's Teable token and calls the Teable
// API directly. Gated by the per-binding member allow-list.
accountScoped.use('/credentials', requireTeamRole('ADMINISTRATOR', 'EDITOR'))
accountScoped.get('/credentials', requireTeableMemberAccess(), (c) => {
  const binding = c.get('teableBinding')
  const creds = credentialsFromBinding(binding)

  // A reusable credential over GET must never be cached by intermediaries.
  c.header('Cache-Control', 'no-store, private')
  c.header('Pragma', 'no-cache')

  return c.json({
    bindingId: binding.id.toHexString(),
    label: binding.label,
    baseUrl: creds.baseUrl,
    token: creds.token,
    authType: 'teable_bearer',
  })
})

teableAccountsRoutes.route('/:accountId', accountScoped)
