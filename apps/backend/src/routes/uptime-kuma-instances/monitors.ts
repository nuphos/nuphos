import { z } from 'zod'

import {
  createUptimeKumaMonitor,
  deleteUptimeKumaMonitor,
  getUptimeKumaMonitor,
  listUptimeKumaMonitors,
  pauseUptimeKumaMonitor,
  resumeUptimeKumaMonitor,
  updateUptimeKumaMonitor,
} from '@/lib/byos/uptime-kuma'
import { zv } from '@/lib/validate'
import { requireUptimeKumaMemberAccess, requireTeamRole } from '@/middleware/auth'
import {
  handleFromBinding,
  monitorIdParam,
  uptimeKumaError,
} from '@/routes/uptime-kuma-instances/shared'

import type { UptimeKumaInstanceRouter } from '@/routes/uptime-kuma-instances/router'

const monitorCreateSchema = z
  .object({
    name: z.string().trim().min(1),
    type: z.string().trim().min(1).optional(),
    url: z.string().trim().min(1).optional(),
    acceptedStatusCodes: z.array(z.string()).optional(),
    accepted_statuscodes: z.array(z.string()).optional(),
  })
  .passthrough()

const monitorPatchSchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    type: z.string().trim().min(1).optional(),
    url: z.string().trim().min(1).optional(),
    acceptedStatusCodes: z.array(z.string()).optional(),
    accepted_statuscodes: z.array(z.string()).optional(),
  })
  .passthrough()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one monitor setting to update',
  })

export function registerUptimeKumaMonitorRoutes(router: UptimeKumaInstanceRouter): void {
  router.handle(
    'teams.uptimeKumaInstances.monitors.list',
    requireUptimeKumaMemberAccess(),
    async (c) => {
      const monitors = await listUptimeKumaMonitors(
        handleFromBinding(c.get('uptimeKumaBinding')),
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not list Uptime Kuma monitors')
      })

      return c.json({ monitors })
    },
  )

  router.handle(
    'teams.uptimeKumaInstances.monitors.create',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireUptimeKumaMemberAccess(),
    zv('json', monitorCreateSchema),
    async (c) => {
      const result = await createUptimeKumaMonitor(
        handleFromBinding(c.get('uptimeKumaBinding')),
        c.req.valid('json') as Record<string, unknown>,
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not create Uptime Kuma monitor')
      })

      return c.json(result, 201)
    },
  )

  router.handle(
    'teams.uptimeKumaInstances.monitors.get',
    requireUptimeKumaMemberAccess(),
    async (c) => {
      const monitor = await getUptimeKumaMonitor(
        handleFromBinding(c.get('uptimeKumaBinding')),
        monitorIdParam(c.req.param('monitorId')),
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not get Uptime Kuma monitor')
      })

      return c.json({ monitor })
    },
  )

  router.handle(
    'teams.uptimeKumaInstances.monitors.update',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireUptimeKumaMemberAccess(),
    zv('json', monitorPatchSchema),
    async (c) => {
      const monitor = await updateUptimeKumaMonitor(
        handleFromBinding(c.get('uptimeKumaBinding')),
        monitorIdParam(c.req.param('monitorId')),
        c.req.valid('json') as Record<string, unknown>,
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not update Uptime Kuma monitor')
      })

      return c.json({ monitor })
    },
  )

  router.handle(
    'teams.uptimeKumaInstances.monitors.pause.create',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireUptimeKumaMemberAccess(),
    async (c) => {
      await pauseUptimeKumaMonitor(
        handleFromBinding(c.get('uptimeKumaBinding')),
        monitorIdParam(c.req.param('monitorId')),
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not pause Uptime Kuma monitor')
      })

      return c.body(null, 204)
    },
  )

  router.handle(
    'teams.uptimeKumaInstances.monitors.resume.create',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireUptimeKumaMemberAccess(),
    async (c) => {
      await resumeUptimeKumaMonitor(
        handleFromBinding(c.get('uptimeKumaBinding')),
        monitorIdParam(c.req.param('monitorId')),
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not resume Uptime Kuma monitor')
      })

      return c.body(null, 204)
    },
  )

  router.handle(
    'teams.uptimeKumaInstances.monitors.delete',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireUptimeKumaMemberAccess(),
    async (c) => {
      await deleteUptimeKumaMonitor(
        handleFromBinding(c.get('uptimeKumaBinding')),
        monitorIdParam(c.req.param('monitorId')),
        c.req.query('deleteChildren') === 'true',
      ).catch((err: unknown) => {
        throw uptimeKumaError(err, 'Could not delete Uptime Kuma monitor')
      })

      return c.body(null, 204)
    },
  )
}
