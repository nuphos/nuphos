import * as atlas from '../atlas'

export const monitoringChannels = {
  'atlas:listBetterStackIntegrations': (_e: unknown, teamId: string) =>
    atlas.listBetterStackIntegrations(teamId),
  'atlas:bindBetterStackIntegration': (
    _e: unknown,
    teamId: string,
    label: string,
    uptimeApiToken: string | null,
    telemetryApiToken: string | null,
    share?: atlas.BindingShare,
  ) => atlas.bindBetterStackIntegration(teamId, label, uptimeApiToken, telemetryApiToken, share),
  'atlas:updateBetterStackIntegration': (
    _e: unknown,
    teamId: string,
    integrationId: string,
    patch: {
      label?: string
      uptimeApiToken?: string | null
      telemetryApiToken?: string | null
    },
  ) => atlas.updateBetterStackIntegration(teamId, integrationId, patch),
  'atlas:unbindBetterStackIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindBetterStackIntegration(teamId, integrationId),
  'atlas:listBetterStackMonitors': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.listBetterStackMonitors(teamId, integrationId),
  'atlas:listBetterStackHeartbeats': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.listBetterStackHeartbeats(teamId, integrationId),
  'atlas:listBetterStackIncidents': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.listBetterStackIncidents(teamId, integrationId),
  'atlas:listBetterStackDashboards': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.listBetterStackDashboards(teamId, integrationId),
  'atlas:listBetterStackSources': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.listBetterStackSources(teamId, integrationId),
  'atlas:listBetterStackCollectors': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.listBetterStackCollectors(teamId, integrationId),
  'atlas:listUptimeKumaInstances': (_e: unknown, teamId: string) =>
    atlas.listUptimeKumaInstances(teamId),
  'atlas:bindUptimeKumaInstance': (
    _e: unknown,
    teamId: string,
    input: {
      label: string
      baseUrl: string
      username?: string | null
      password?: string | null
      authToken?: string | null
    },
    share?: atlas.BindingShare,
  ) => atlas.bindUptimeKumaInstance(teamId, input, share),
  'atlas:updateUptimeKumaInstance': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    patch: {
      label?: string
      baseUrl?: string
      username?: string | null
      password?: string | null
      authToken?: string | null
    },
  ) => atlas.updateUptimeKumaInstance(teamId, instanceId, patch),
  'atlas:unbindUptimeKumaInstance': (_e: unknown, teamId: string, instanceId: string) =>
    atlas.unbindUptimeKumaInstance(teamId, instanceId),
  'atlas:listUptimeKumaMonitors': (_e: unknown, teamId: string, instanceId: string) =>
    atlas.listUptimeKumaMonitors(teamId, instanceId),
  'atlas:getUptimeKumaMonitor': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    monitorId: number,
  ) => atlas.getUptimeKumaMonitor(teamId, instanceId, monitorId),
  'atlas:createUptimeKumaMonitor': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    input: Record<string, unknown>,
  ) => atlas.createUptimeKumaMonitor(teamId, instanceId, input),
  'atlas:updateUptimeKumaMonitor': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    monitorId: number,
    patch: Record<string, unknown>,
  ) => atlas.updateUptimeKumaMonitor(teamId, instanceId, monitorId, patch),
  'atlas:pauseUptimeKumaMonitor': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    monitorId: number,
  ) => atlas.pauseUptimeKumaMonitor(teamId, instanceId, monitorId),
  'atlas:resumeUptimeKumaMonitor': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    monitorId: number,
  ) => atlas.resumeUptimeKumaMonitor(teamId, instanceId, monitorId),
  'atlas:getMonitoringOverview': (_e: unknown, teamId: string) =>
    atlas.getMonitoringOverview(teamId),
  'atlas:deleteBetterStackMonitor': (
    _e: unknown,
    teamId: string,
    integrationId: string,
    monitorId: string,
  ) => atlas.deleteBetterStackMonitorById(teamId, integrationId, monitorId),
  'atlas:deleteBetterStackHeartbeat': (
    _e: unknown,
    teamId: string,
    integrationId: string,
    heartbeatId: string,
  ) => atlas.deleteBetterStackHeartbeatById(teamId, integrationId, heartbeatId),
  'atlas:deleteUptimeKumaMonitor': (
    _e: unknown,
    teamId: string,
    instanceId: string,
    monitorId: number,
    deleteChildren?: boolean,
  ) => atlas.deleteUptimeKumaMonitorById(teamId, instanceId, monitorId, deleteChildren),
} as const
