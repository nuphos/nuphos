import { ipcRenderer } from 'electron'

export const cloudAccountsApi = {
  atlasGetFirebaseProject: (teamId: string, projectId: string, serviceAccountId: string) =>
    ipcRenderer.invoke('atlas:getFirebaseProject', teamId, projectId, serviceAccountId),

  atlasWriteCloudflareKvValue: (
    teamId: string,
    accountId: string,
    namespaceId: string,
    input: unknown,
  ) => ipcRenderer.invoke('atlas:writeCloudflareKvValue', teamId, accountId, namespaceId, input),
  atlasDeleteCloudflareKvValue: (
    teamId: string,
    accountId: string,
    namespaceId: string,
    key: string,
  ) => ipcRenderer.invoke('atlas:deleteCloudflareKvValue', teamId, accountId, namespaceId, key),
  atlasBindAwsAccount: (teamId: string, roleArn: string) =>
    ipcRenderer.invoke('atlas:bindAwsAccount', teamId, roleArn),
  atlasUnbindAwsAccount: (teamId: string, accountId: string, roleId?: string) =>
    ipcRenderer.invoke('atlas:unbindAwsAccount', teamId, accountId, roleId),
  atlasGetAwsAccountAccess: (teamId: string, accountId: string, roleId?: string) =>
    ipcRenderer.invoke('atlas:getAwsAccountAccess', teamId, accountId, roleId),
  atlasUpdateAwsAccountAccess: (
    teamId: string,
    accountId: string,
    access: unknown,
    roleId?: string,
  ) => ipcRenderer.invoke('atlas:updateAwsAccountAccess', teamId, accountId, access, roleId),
  atlasBindGcpProject: (teamId: string, serviceAccountEmail: string, projectId: string) =>
    ipcRenderer.invoke('atlas:bindGcpProject', teamId, serviceAccountEmail, projectId),
  atlasUnbindGcpProject: (teamId: string, projectId: string, serviceAccountId?: string) =>
    ipcRenderer.invoke('atlas:unbindGcpProject', teamId, projectId, serviceAccountId),
  atlasGetGcpProjectAccess: (teamId: string, projectId: string, serviceAccountId?: string) =>
    ipcRenderer.invoke('atlas:getGcpProjectAccess', teamId, projectId, serviceAccountId),
  atlasUpdateGcpProjectAccess: (
    teamId: string,
    projectId: string,
    access: unknown,
    serviceAccountId?: string,
  ) =>
    ipcRenderer.invoke('atlas:updateGcpProjectAccess', teamId, projectId, access, serviceAccountId),
  atlasBindCloudflareAccount: (teamId: string, accountId: string, apiKey: string) =>
    ipcRenderer.invoke('atlas:bindCloudflareAccount', teamId, accountId, apiKey),
  atlasUnbindCloudflareAccount: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:unbindCloudflareAccount', teamId, accountId),
  atlasListBetterStackIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackIntegrations', teamId),
  atlasBindBetterStackIntegration: (
    teamId: string,
    label: string,
    uptimeApiToken: string | null,
    telemetryApiToken: string | null,
    share?: unknown,
  ) =>
    ipcRenderer.invoke(
      'atlas:bindBetterStackIntegration',
      teamId,
      label,
      uptimeApiToken,
      telemetryApiToken,
      share,
    ),
  atlasUpdateBetterStackIntegration: (
    teamId: string,
    integrationId: string,
    patch: {
      label?: string
      uptimeApiToken?: string | null
      telemetryApiToken?: string | null
    },
  ) => ipcRenderer.invoke('atlas:updateBetterStackIntegration', teamId, integrationId, patch),
  atlasUnbindBetterStackIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindBetterStackIntegration', teamId, integrationId),
  atlasListBetterStackMonitors: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackMonitors', teamId, integrationId),
  atlasListBetterStackHeartbeats: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackHeartbeats', teamId, integrationId),
  atlasListBetterStackIncidents: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackIncidents', teamId, integrationId),
  atlasListBetterStackDashboards: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackDashboards', teamId, integrationId),
  atlasListBetterStackSources: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackSources', teamId, integrationId),
  atlasListBetterStackCollectors: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:listBetterStackCollectors', teamId, integrationId),
  atlasListUptimeKumaInstances: (teamId: string) =>
    ipcRenderer.invoke('atlas:listUptimeKumaInstances', teamId),
}
