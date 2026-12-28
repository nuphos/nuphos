import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { handleBindingAccess } from '@/lib/byos/access-routes'
import { listZeaburProviderBindings, syncZeaburProviderBindings } from '@/lib/byos/account'
import { appendEnvironmentBinding } from '@/lib/byos/environment-bindings'
import { bindingShareSchema, newBindingAccess } from '@/lib/byos/initial-access'
import { decryptZeaburToken, encryptZeaburToken } from '@/lib/byos/secrets'
import { discoverZeaburIdentities, listZeaburProjects, listZeaburServers } from '@/lib/byos/zeabur'
import {
  publicZeaburProviders,
  visibleZeaburBindings,
  zeaburProvidersFor,
} from '@/lib/byos/zeabur-provider-view'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { allowDisconnect, canRequestUseBinding, requireTeamRole } from '@/middleware/auth'
import { disconnectBinding } from '@/middleware/auth/binding-disconnect'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { ZeaburProviderBinding } from '@/models'
import type { Context } from 'hono'

const router = createRouter(
  '/teams/:teamId/zeabur-providers',
  new Hono<{ Variables: TeamAuthVariables }>(),
)
const ZEABUR_IDENTITY_SYNC_INTERVAL_MS = 5 * 60 * 1000

const bindSchema = z
  .object({
    token: z.string().trim().min(1),
    share: bindingShareSchema.optional(),
  })
  .strict()

export function publicView(binding: ZeaburProviderBinding) {
  return publicZeaburProviders([binding])
}

router.handle('teams.zeaburProviders.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const bindings = await syncZeaburProviderBindings(teamId, {
    minIntervalMs: ZEABUR_IDENTITY_SYNC_INTERVAL_MS,
    fallbackOnError: true,
  })

  return c.json({ providers: zeaburProvidersFor(bindings, c.get('userId')) })
})

router.handle(
  'teams.zeaburProviders.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const atlasTeamId = parseObjectId(c.get('teamId'), 'teamId')
    const { token } = c.req.valid('json')

    // Refuse before the credential round trips below: a workspace at its
    // plan's environment limit shouldn't finish a bind it can't keep.
    const identities = await discoverZeaburIdentities(token)

    const now = new Date()
    const binding: ZeaburProviderBinding = {
      id: new ObjectId(),
      access: await newBindingAccess(c, { now }),
      encryptedToken: encryptZeaburToken(token),
      identities,
      createdAt: now,
      lastSyncedAt: now,
    }

    await appendEnvironmentBinding(
      atlasTeamId,
      {},
      {
        $push: { zeaburProviders: binding },
        $set: { updatedAt: now },
      },
    )

    return c.json({ providers: publicView(binding) }, 201)
  },
)

function getZeaburIdParam(c: Context<{ Variables: TeamAuthVariables }>) {
  const zeaburId = c.req.param('zeaburId')?.trim()

  if (!zeaburId) {
    throw new AppError(400, 'invalid_zeabur_id', 'zeaburId is required')
  }

  return zeaburId
}

async function findZeaburBinding(c: Context<{ Variables: TeamAuthVariables }>) {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const zeaburId = getZeaburIdParam(c)
  const bindings = visibleZeaburBindings(
    await listZeaburProviderBindings(teamId),
    zeaburId,
    c.get('userId'),
  )
  const [first] = bindings

  if (!first) {
    throw new AppError(404, 'zeabur_identity_not_bound', 'Zeabur identity not found')
  }

  return { teamId, zeaburId, first, bindings }
}

async function getZeaburHandle(c: Context<{ Variables: TeamAuthVariables }>) {
  const { zeaburId, bindings } = await findZeaburBinding(c)
  const binding = bindings.find((item) => canRequestUseBinding(c, item.access))
  const identity = binding?.identities.find((item) => item.zeaburId === zeaburId)

  if (!binding || !identity) {
    throw new AppError(
      403,
      'zeabur_provider_access_denied',
      'You are not allowed to use this Zeabur connection',
    )
  }

  return {
    token: decryptZeaburToken(binding.encryptedToken),
    zeaburId,
    kind: identity.kind,
  }
}

router.handle(
  'teams.zeaburProviders.credentials.list',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  async (c) => {
    const handle = await getZeaburHandle(c)

    return c.json({
      zeaburId: handle.zeaburId,
      token: handle.token,
    })
  },
)

router.handle(
  'teams.zeaburProjects.list',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  async (c) => {
    const projects = await listZeaburProjects(await getZeaburHandle(c))

    return c.json({ projects })
  },
)

router.handle('teams.zeaburServers.list', requireTeamRole('ADMINISTRATOR', 'EDITOR'), async (c) => {
  const servers = await listZeaburServers(await getZeaburHandle(c))

  return c.json({ servers })
})

// The whole connection goes, with every identity its token reaches: an identity
// left behind would be found again by the next sync.
router.handle('teams.zeaburProviders.delete', requireTeamRole('ADMINISTRATOR'), async (c) => {
  const { teamId, first } = await findZeaburBinding(c)

  allowDisconnect(c, first.access)
  const result = await disconnectBinding(c, teamId, 'zeaburProviders', { id: first.id })

  if (result.matchedCount === 0) {
    throw new AppError(404, 'zeabur_identity_not_bound', 'Zeabur identity not found')
  }

  return c.body(null, 204)
})

const connection = createRouter(
  '/teams/:teamId/zeabur-providers/:zeaburId',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

handleBindingAccess(
  connection,
  { get: 'teams.zeaburProviders.access.list', put: 'teams.zeaburProviders.access.put' },
  'zeaburProviders',
  async (c) => (await findZeaburBinding(c)).first,
)

router.include(connection)

export const zeaburProvidersRoutes = router.mount()
