import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { bindingShareSchema, newBindingAccess } from '@/lib/byos/initial-access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { verifyUptimeKumaCredentials } from '@/lib/byos/uptime-kuma'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole, requireUptimeKumaInstance } from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'
import { registerUptimeKumaInstanceRoutes } from '@/routes/uptime-kuma-instances/instance-scoped'
import { registerUptimeKumaMonitorRoutes } from '@/routes/uptime-kuma-instances/monitors'
import {
  baseUrlSchema,
  encryptUptimeKumaSecretOrUnavailable,
  publicView,
  uptimeKumaError,
  uptimeKumaInstancesView,
} from '@/routes/uptime-kuma-instances/shared'

import type { TeamAuthVariables, UptimeKumaInstanceVariables } from '@/middleware/auth'
import type { UptimeKumaInstanceBinding } from '@/models'

export { uptimeKumaInstancesView } from '@/routes/uptime-kuma-instances/shared'

const router = createRouter(
  '/teams/:teamId/uptime-kuma-instances',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

const bindSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    baseUrl: baseUrlSchema,
    username: z.string().trim().min(1).max(255).optional(),
    password: z.string().min(1).optional(),
    authToken: z.string().trim().min(1).optional(),
    share: bindingShareSchema.optional(),
  })
  .strict()
  .refine((value) => value.authToken || (value.username && value.password), {
    message: 'Provide either an Uptime Kuma auth token or username/password',
  })

router.handle('teams.uptimeKumaInstances.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { uptimeKumaInstances: 1 } },
  )

  return c.json({
    instances: uptimeKumaInstancesView(doc?.uptimeKumaInstances, c),
  })
})

router.handle(
  'teams.uptimeKumaInstances.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const { label, baseUrl, username, password, authToken } = c.req.valid('json')

    await verifyUptimeKumaCredentials({
      baseUrl,
      ...(authToken ? { authToken } : { username, password }),
    }).catch((err: unknown) => {
      throw uptimeKumaError(err, 'Uptime Kuma credentials could not be verified')
    })

    const now = new Date()
    const binding: UptimeKumaInstanceBinding = {
      id: new ObjectId(),
      label,
      baseUrl,
      ...(authToken
        ? { encryptedAuthToken: encryptUptimeKumaSecretOrUnavailable(authToken) }
        : {
            username,
            encryptedPassword: encryptUptimeKumaSecretOrUnavailable(password!),
          }),
      createdAt: now,
      access: await newBindingAccess(c, { now: now }),
    }

    await teamByosBindings().updateOne(
      { _id: teamId },
      {
        $push: { uptimeKumaInstances: binding },
        $set: { updatedAt: now },
        $setOnInsert: {
          awsRoles: [],
          gcpServiceAccounts: [],
          grafanaInstances: [],
          githubInstallations: [],
          cloudflareAccounts: [],
          linodeAccounts: [],
          hetznerAccounts: [],
          betterStackIntegrations: [],
          tailscaleClients: [],
          zeaburProviders: [],
        },
      },
      { upsert: true },
    )

    return c.json(publicView(binding), 201)
  },
)

const instanceRouter = createRouter(
  '/teams/:teamId/uptime-kuma-instances/:instanceId',
  new Hono<{ Variables: UptimeKumaInstanceVariables }>(),
)

instanceRouter.use(requireUptimeKumaInstance())
handleBindingAccess(
  instanceRouter,
  { get: 'teams.uptimeKumaInstances.access.list', put: 'teams.uptimeKumaInstances.access.put' },
  'uptimeKumaInstances',
  (c) => c.get('uptimeKumaBinding'),
)

registerUptimeKumaInstanceRoutes(instanceRouter)
registerUptimeKumaMonitorRoutes(instanceRouter)

router.include(instanceRouter)

export const uptimeKumaInstancesRoutes = router.mount()
