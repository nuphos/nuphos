import {
  createBetterStackMonitor,
  deleteBetterStackHeartbeat,
  deleteBetterStackMonitor,
  listBetterStackCollectors,
  listBetterStackDashboards,
  listBetterStackHeartbeats,
  listBetterStackIncidents,
  listBetterStackMonitors,
  listBetterStackSourceMetrics,
  listBetterStackSources,
  updateBetterStackMonitor,
} from '@/lib/byos/betterstack'
import { zv } from '@/lib/validate'
import { requireBetterStackMemberAccess, requireTeamRole } from '@/middleware/auth'
import {
  betterStackError,
  betterStackTelemetryToken,
  betterStackUptimeToken,
  createMonitorSchema,
  monitorInputSchema,
  requireTelemetryToken,
  requireUptimeToken,
} from '@/routes/betterstack-integrations/shared'

import type { BetterStackMonitorInput } from '@/lib/byos/betterstack'
import type { BetterStackIntegrationRouter } from '@/routes/betterstack-integrations/router'

export function registerBetterStackMonitoringRoutes(router: BetterStackIntegrationRouter): void {
  router.handle(
    'teams.betterstackIntegrations.uptime.monitors.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)
      const monitors = await listBetterStackMonitors({
        uptimeApiToken: requireUptimeToken(uptimeApiToken),
      }).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack monitors')
      })

      return c.json({ monitors })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.uptime.monitors.create',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireBetterStackMemberAccess(),
    zv('json', createMonitorSchema),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)
      const monitor = await createBetterStackMonitor(
        { uptimeApiToken: requireUptimeToken(uptimeApiToken) },
        c.req.valid('json') as BetterStackMonitorInput,
      ).catch((err: unknown) => {
        throw betterStackError(err, 'Could not create Better Stack monitor')
      })

      return c.json({ monitor }, 201)
    },
  )

  router.handle(
    'teams.betterstackIntegrations.uptime.monitors.update',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireBetterStackMemberAccess(),
    zv('json', monitorInputSchema),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)
      const monitor = await updateBetterStackMonitor(
        { uptimeApiToken: requireUptimeToken(uptimeApiToken) },
        c.req.param('monitorId'),
        c.req.valid('json') as BetterStackMonitorInput,
      ).catch((err: unknown) => {
        throw betterStackError(err, 'Could not update Better Stack monitor')
      })

      return c.json({ monitor })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.uptime.monitors.delete',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireBetterStackMemberAccess(),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)

      await deleteBetterStackMonitor(
        { uptimeApiToken: requireUptimeToken(uptimeApiToken) },
        c.req.param('monitorId'),
      ).catch((err: unknown) => {
        throw betterStackError(err, 'Could not delete Better Stack monitor')
      })

      return c.body(null, 204)
    },
  )

  router.handle(
    'teams.betterstackIntegrations.uptime.heartbeats.delete',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    requireBetterStackMemberAccess(),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)

      await deleteBetterStackHeartbeat(
        { uptimeApiToken: requireUptimeToken(uptimeApiToken) },
        c.req.param('heartbeatId'),
      ).catch((err: unknown) => {
        throw betterStackError(err, 'Could not delete Better Stack heartbeat')
      })

      return c.body(null, 204)
    },
  )

  router.handle(
    'teams.betterstackIntegrations.uptime.heartbeats.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)
      const heartbeats = await listBetterStackHeartbeats({
        uptimeApiToken: requireUptimeToken(uptimeApiToken),
      }).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack heartbeats')
      })

      return c.json({ heartbeats })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.uptime.incidents.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const uptimeApiToken = betterStackUptimeToken(c)
      const incidents = await listBetterStackIncidents({
        uptimeApiToken: requireUptimeToken(uptimeApiToken),
      }).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack incidents')
      })

      return c.json({ incidents })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.telemetry.dashboards.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const telemetryApiToken = betterStackTelemetryToken(c)
      const dashboards = await listBetterStackDashboards({
        telemetryApiToken: requireTelemetryToken(telemetryApiToken),
      }).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack dashboards')
      })

      return c.json({ dashboards })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.telemetry.sources.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const telemetryApiToken = betterStackTelemetryToken(c)
      const sources = await listBetterStackSources({
        telemetryApiToken: requireTelemetryToken(telemetryApiToken),
      }).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack sources')
      })

      return c.json({ sources })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.telemetry.collectors.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const telemetryApiToken = betterStackTelemetryToken(c)
      const collectors = await listBetterStackCollectors({
        telemetryApiToken: requireTelemetryToken(telemetryApiToken),
      }).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack collectors')
      })

      return c.json({ collectors })
    },
  )

  router.handle(
    'teams.betterstackIntegrations.telemetry.sources.metrics.list',
    requireBetterStackMemberAccess(),
    async (c) => {
      const telemetryApiToken = betterStackTelemetryToken(c)
      const metrics = await listBetterStackSourceMetrics(
        { telemetryApiToken: requireTelemetryToken(telemetryApiToken) },
        c.req.param('sourceId'),
      ).catch((err: unknown) => {
        throw betterStackError(err, 'Could not list Better Stack source metrics')
      })

      return c.json({ metrics })
    },
  )
}
