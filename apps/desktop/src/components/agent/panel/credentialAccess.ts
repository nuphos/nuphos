import { pruneSelectionToAvailable } from '../../../lib/credentialSelection.ts'
import { isExplicitOptInPersonal } from '../../../types/personal-credentials.ts'

import { EMPTY_CREDENTIAL_ACCESS, EMPTY_CREDENTIAL_OPTIONS } from './constants.ts'
import { usableDeviceIds } from './credentialSections.ts'
import { keepTeamIdentity, teamIdentityOf } from './personalIdentity.ts'

import type { IdentityKey } from './personalIdentity.ts'

import type { AgentCredentialOptions, AgentCredentialSelection } from '../../../api'

type AccessKey = Exclude<keyof AgentCredentialSelection, IdentityKey>

export function normalizeCredentialAccess(
  value: Partial<AgentCredentialSelection> | null | undefined,
): AgentCredentialSelection {
  return {
    awsRoleIds: value?.awsRoleIds ?? [],
    gcpServiceAccountIds: value?.gcpServiceAccountIds ?? [],
    linodeAccountIds: value?.linodeAccountIds ?? [],
    hetznerAccountIds: value?.hetznerAccountIds ?? [],
    tencentAccountIds: value?.tencentAccountIds ?? [],
    aliyunAccountIds: value?.aliyunAccountIds ?? [],
    volcengineAccountIds: value?.volcengineAccountIds ?? [],
    huaweiAccountIds: value?.huaweiAccountIds ?? [],
    azureAccountIds: value?.azureAccountIds ?? [],
    onpremClusterIds: value?.onpremClusterIds ?? [],
    betterStackIntegrationIds: value?.betterStackIntegrationIds ?? [],
    uptimeKumaInstanceIds: value?.uptimeKumaInstanceIds ?? [],
    linearWorkspaceIds: value?.linearWorkspaceIds ?? [],
    jiraSiteIds: value?.jiraSiteIds ?? [],
    asanaAccountIds: value?.asanaAccountIds ?? [],
    sentryAccountIds: value?.sentryAccountIds ?? [],
    posthogIntegrationIds: value?.posthogIntegrationIds ?? [],
    plaudAccountIds: value?.plaudAccountIds ?? [],
    tailscaleClientIds: value?.tailscaleClientIds ?? [],
    zeaburIds: value?.zeaburIds ?? [],
    vantaIntegrationIds: value?.vantaIntegrationIds ?? [],
    secureframeIntegrationIds: value?.secureframeIntegrationIds ?? [],
    resendIntegrationIds: value?.resendIntegrationIds ?? [],
    monidIntegrationIds: value?.monidIntegrationIds ?? [],
    trelloIntegrationIds: value?.trelloIntegrationIds ?? [],
    githubInstallationIds: value?.githubInstallationIds ?? [],
    gitlabBindingIds: value?.gitlabBindingIds ?? [],
    grafanaInstanceIds: value?.grafanaInstanceIds ?? [],
    sonarqubeIntegrationIds: value?.sonarqubeIntegrationIds ?? [],
    notionIntegrationIds: value?.notionIntegrationIds ?? [],
    figmaIntegrationIds: value?.figmaIntegrationIds ?? [],
    supabaseIntegrationIds: value?.supabaseIntegrationIds ?? [],
    vercelIntegrationIds: value?.vercelIntegrationIds ?? [],
    canvaIntegrationIds: value?.canvaIntegrationIds ?? [],
    upstashAccountIds: value?.upstashAccountIds ?? [],
    cloudflareAccountIds: value?.cloudflareAccountIds ?? [],
    instaboxAccountIds: value?.instaboxAccountIds ?? [],
    managedConnectorIds: value?.managedConnectorIds ?? [],
    deviceIds: value?.deviceIds ?? [],
    mcpServerIds: value?.mcpServerIds ?? [],
    ...teamIdentityOf(value),
  }
}

export function normalizeCredentialOptions(
  value: Partial<AgentCredentialOptions> | null | undefined,
): AgentCredentialOptions {
  return {
    awsRoles: value?.awsRoles ?? [],
    gcpServiceAccounts: value?.gcpServiceAccounts ?? [],
    linodeAccounts: value?.linodeAccounts ?? [],
    hetznerAccounts: value?.hetznerAccounts ?? [],
    tencentAccounts: value?.tencentAccounts ?? [],
    aliyunAccounts: value?.aliyunAccounts ?? [],
    volcengineAccounts: value?.volcengineAccounts ?? [],
    huaweiAccounts: value?.huaweiAccounts ?? [],
    azureAccounts: value?.azureAccounts ?? [],
    onpremClusters: value?.onpremClusters ?? [],
    betterStackIntegrations: value?.betterStackIntegrations ?? [],
    uptimeKumaInstances: value?.uptimeKumaInstances ?? [],
    linearWorkspaces: value?.linearWorkspaces ?? [],
    jiraSites: value?.jiraSites ?? [],
    asanaAccounts: value?.asanaAccounts ?? [],
    sentryAccounts: value?.sentryAccounts ?? [],
    posthogIntegrations: value?.posthogIntegrations ?? [],
    plaudAccounts: value?.plaudAccounts ?? [],
    tailscaleClients: value?.tailscaleClients ?? [],
    zeaburProviders: value?.zeaburProviders ?? [],
    vantaIntegrations: value?.vantaIntegrations ?? [],
    secureframeIntegrations: value?.secureframeIntegrations ?? [],
    resendIntegrations: value?.resendIntegrations ?? [],
    monidIntegrations: value?.monidIntegrations ?? [],
    trelloIntegrations: value?.trelloIntegrations ?? [],
    githubInstallations: value?.githubInstallations ?? [],
    gitlabBindings: value?.gitlabBindings ?? [],
    grafanaInstances: value?.grafanaInstances ?? [],
    sonarqubeIntegrations: value?.sonarqubeIntegrations ?? [],
    notionIntegrations: value?.notionIntegrations ?? [],
    figmaIntegrations: value?.figmaIntegrations ?? [],
    supabaseIntegrations: value?.supabaseIntegrations ?? [],
    vercelIntegrations: value?.vercelIntegrations ?? [],
    canvaIntegrations: value?.canvaIntegrations ?? [],
    upstashAccounts: value?.upstashAccounts ?? [],
    cloudflareAccounts: value?.cloudflareAccounts ?? [],
    instaboxAccounts: value?.instaboxAccounts ?? [],
    managedConnectors: value?.managedConnectors ?? [],
    personalCredentials: value?.personalCredentials ?? [],
    devices: value?.devices ?? [],
    mcpServers: value?.mcpServers ?? [],
  }
}

export function sortedIds(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) => a.localeCompare(b))
}

export function credentialSelectionSignature(value: AgentCredentialSelection): string {
  return JSON.stringify({
    awsRoleIds: sortedIds(value.awsRoleIds),
    gcpServiceAccountIds: sortedIds(value.gcpServiceAccountIds),
    linodeAccountIds: sortedIds(value.linodeAccountIds),
    hetznerAccountIds: sortedIds(value.hetznerAccountIds),
    tencentAccountIds: sortedIds(value.tencentAccountIds),
    aliyunAccountIds: sortedIds(value.aliyunAccountIds),
    volcengineAccountIds: sortedIds(value.volcengineAccountIds),
    huaweiAccountIds: sortedIds(value.huaweiAccountIds),
    azureAccountIds: sortedIds(value.azureAccountIds),
    onpremClusterIds: sortedIds(value.onpremClusterIds),
    betterStackIntegrationIds: sortedIds(value.betterStackIntegrationIds),
    uptimeKumaInstanceIds: sortedIds(value.uptimeKumaInstanceIds),
    linearWorkspaceIds: sortedIds(value.linearWorkspaceIds),
    jiraSiteIds: sortedIds(value.jiraSiteIds),
    asanaAccountIds: sortedIds(value.asanaAccountIds),
    sentryAccountIds: sortedIds(value.sentryAccountIds),
    posthogIntegrationIds: sortedIds(value.posthogIntegrationIds),
    plaudAccountIds: sortedIds(value.plaudAccountIds),
    tailscaleClientIds: sortedIds(value.tailscaleClientIds),
    zeaburIds: sortedIds(value.zeaburIds),
    vantaIntegrationIds: sortedIds(value.vantaIntegrationIds),
    secureframeIntegrationIds: sortedIds(value.secureframeIntegrationIds),
    resendIntegrationIds: sortedIds(value.resendIntegrationIds),
    monidIntegrationIds: sortedIds(value.monidIntegrationIds ?? []),
    trelloIntegrationIds: sortedIds(value.trelloIntegrationIds),
    githubInstallationIds: sortedIds(value.githubInstallationIds),
    gitlabBindingIds: sortedIds(value.gitlabBindingIds),
    grafanaInstanceIds: sortedIds(value.grafanaInstanceIds),
    sonarqubeIntegrationIds: sortedIds(value.sonarqubeIntegrationIds),
    notionIntegrationIds: sortedIds(value.notionIntegrationIds),
    figmaIntegrationIds: sortedIds(value.figmaIntegrationIds),
    supabaseIntegrationIds: sortedIds(value.supabaseIntegrationIds),
    vercelIntegrationIds: sortedIds(value.vercelIntegrationIds),
    canvaIntegrationIds: sortedIds(value.canvaIntegrationIds),
    upstashAccountIds: sortedIds(value.upstashAccountIds),
    cloudflareAccountIds: sortedIds(value.cloudflareAccountIds),
    instaboxAccountIds: sortedIds(value.instaboxAccountIds),
    managedConnectorIds: sortedIds(value.managedConnectorIds),
    deviceIds: sortedIds(value.deviceIds),
    mcpServerIds: sortedIds(value.mcpServerIds),
    teamIdentity: sortedIds(value.teamIdentity ?? []),
    personalCredentialIds: sortedIds(value.personalCredentialIds ?? []),
    allCredentials: Boolean(value.allCredentials),
    allDevices: Boolean(value.allDevices),
  })
}

export function allCredentialAccess(options: AgentCredentialOptions): AgentCredentialSelection {
  return {
    awsRoleIds: (options.awsRoles ?? []).map((role) => role.roleId),
    gcpServiceAccountIds: (options.gcpServiceAccounts ?? []).map(
      (account) => account.serviceAccountId,
    ),
    linodeAccountIds: (options.linodeAccounts ?? []).map((account) => account.accountId),
    hetznerAccountIds: (options.hetznerAccounts ?? []).map((account) => account.accountId),
    tencentAccountIds: (options.tencentAccounts ?? []).map((account) => account.accountId),
    aliyunAccountIds: (options.aliyunAccounts ?? []).map((account) => account.accountId),
    volcengineAccountIds: (options.volcengineAccounts ?? []).map((account) => account.accountId),
    huaweiAccountIds: (options.huaweiAccounts ?? []).map((account) => account.accountId),
    azureAccountIds: (options.azureAccounts ?? []).map((account) => account.accountId),
    onpremClusterIds: (options.onpremClusters ?? []).map((cluster) => cluster.clusterId),
    betterStackIntegrationIds: (options.betterStackIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    uptimeKumaInstanceIds: (options.uptimeKumaInstances ?? []).map(
      (instance) => instance.instanceId,
    ),
    linearWorkspaceIds: (options.linearWorkspaces ?? []).map((workspace) => workspace.workspaceId),
    jiraSiteIds: (options.jiraSites ?? []).map((site) => site.siteId),
    asanaAccountIds: (options.asanaAccounts ?? []).map((account) => account.accountId),
    sentryAccountIds: (options.sentryAccounts ?? []).map((account) => account.accountId),
    posthogIntegrationIds: (options.posthogIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    plaudAccountIds: (options.plaudAccounts ?? []).map((account) => account.bindingId),
    tailscaleClientIds: (options.tailscaleClients ?? []).map((client) => client.clientId),
    zeaburIds: (options.zeaburProviders ?? []).map((provider) => provider.zeaburId),
    vantaIntegrationIds: (options.vantaIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    secureframeIntegrationIds: (options.secureframeIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    resendIntegrationIds: (options.resendIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    monidIntegrationIds: (options.monidIntegrations ?? []).map((i) => i.integrationId),
    trelloIntegrationIds: (options.trelloIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    githubInstallationIds: (options.githubInstallations ?? []).map(
      (installation) => installation.installationId,
    ),
    gitlabBindingIds: (options.gitlabBindings ?? []).map((binding) => binding.bindingId),
    grafanaInstanceIds: (options.grafanaInstances ?? []).map((instance) => instance.instanceId),
    sonarqubeIntegrationIds: (options.sonarqubeIntegrations ?? []).map(
      (integration) => integration.integrationId,
    ),
    notionIntegrationIds: (options.notionIntegrations ?? []).map((item) => item.integrationId),
    figmaIntegrationIds: (options.figmaIntegrations ?? []).map((item) => item.integrationId),
    supabaseIntegrationIds: (options.supabaseIntegrations ?? []).map((item) => item.integrationId),
    vercelIntegrationIds: (options.vercelIntegrations ?? []).map((item) => item.integrationId),
    canvaIntegrationIds: (options.canvaIntegrations ?? []).map((item) => item.integrationId),
    upstashAccountIds: (options.upstashAccounts ?? []).map((account) => account.accountId),
    cloudflareAccountIds: (options.cloudflareAccounts ?? []).map((account) => account.accountId),
    instaboxAccountIds: (options.instaboxAccounts ?? []).map((account) => account.accountId),
    managedConnectorIds: (options.managedConnectors ?? []).map((connector) => connector.id),
    deviceIds: (options.devices ?? []).map((device) => device.deviceId),
    // Static-header servers are admin-only; OAuth servers are visible to all members.
    mcpServerIds: (options.mcpServers ?? []).map((server) => server.id),
    personalCredentialIds: (options.personalCredentials ?? [])
      .filter((own) => !isExplicitOptInPersonal(own.provider))
      .map((own) => own.provider),
  }
}

/** MCP servers that can be used right now: static-header servers plus OAuth servers the caller signed in to. */
export function usableMcpServerIds(
  servers: AgentCredentialOptions['mcpServers'] | undefined,
): string[] {
  return (servers ?? [])
    .filter((server) => server.authType !== 'oauth' || server.oauthStatus === 'connected')
    .map((server) => server.id)
}

// What a conversation starts with when the user hasn't chosen: All, so ones
// added later are included too. The ids are what All covers now.
export function defaultCredentialAccess(options: AgentCredentialOptions): AgentCredentialSelection {
  return {
    ...allCredentialAccess(options),
    deviceIds: usableDeviceIds(options.devices),
    mcpServerIds: usableMcpServerIds(options.mcpServers),
    allCredentials: true,
    allDevices: true,
  }
}

// Drop selected ids no longer in the options (e.g. a connector deleted since
// this conversation last ran). teamIdentity and All are not ids and are kept as is.
export function pruneCredentialAccessToOptions(
  access: AgentCredentialSelection,
  options: AgentCredentialOptions,
): AgentCredentialSelection {
  const pruned = pruneSelectionToAvailable<AccessKey>(access, allCredentialAccess(options))

  return keepTeamIdentity(pruned, access)
}

// Options start out as a sentinel and are filled by an async fetch; pruning
// against the sentinel would blank a perfectly good stored selection, so the
// caller must know the difference between "nothing available" and "not loaded".
export function credentialOptionsLoaded(options: AgentCredentialOptions): boolean {
  return options !== EMPTY_CREDENTIAL_OPTIONS
}

export function reconcileStoredCredentialAccess(
  stored: Partial<AgentCredentialSelection> | null | undefined,
  options: AgentCredentialOptions,
): AgentCredentialSelection {
  if (!credentialOptionsLoaded(options)) {
    return normalizeCredentialAccess(stored ?? EMPTY_CREDENTIAL_ACCESS)
  }
  // No stored selection means the default (All), not "nothing".
  const normalized = normalizeCredentialAccess(stored ?? defaultCredentialAccess(options))

  return pruneCredentialAccessToOptions(normalized, options)
}

export function emptyCredentialAccess(): AgentCredentialSelection {
  return normalizeCredentialAccess(null)
}

export function credentialOptionsCount(options: AgentCredentialOptions): number {
  return Object.values(options).reduce(
    (sum: number, items: unknown) => sum + (Array.isArray(items) ? items.length : 0),
    0,
  )
}
