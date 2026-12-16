import { credentialSource } from '@/lib/agent/db'
import { isExplicitOptInPersonalProvider } from '@/models'

import { getAgentCredentialOptions } from './credential-options'

import type { AgentCredentialOptions } from './types'
import type { AgentConversation, AgentCredentialAccess } from '@/lib/agent/db'

export function allCredentialAccessFromOptions(
  options: AgentCredentialOptions,
  userId: string,
  selectAll = false,
): AgentCredentialAccess {
  return {
    awsRoleIds: options.awsRoles.map((role) => role.roleId),
    gcpServiceAccountIds: options.gcpServiceAccounts.map((account) => account.serviceAccountId),
    linodeAccountIds: options.linodeAccounts.map((account) => account.accountId),
    hetznerAccountIds: options.hetznerAccounts.map((account) => account.accountId),
    tencentAccountIds: options.tencentAccounts.map((account) => account.accountId),
    aliyunAccountIds: options.aliyunAccounts.map((account) => account.accountId),
    volcengineAccountIds: options.volcengineAccounts.map((account) => account.accountId),
    azureAccountIds: options.azureAccounts.map((account) => account.accountId),
    huaweiAccountIds: options.huaweiAccounts.map((account) => account.accountId),
    onpremClusterIds: options.onpremClusters.map((cluster) => cluster.clusterId),
    betterStackIntegrationIds: options.betterStackIntegrations.map(
      (integration) => integration.integrationId,
    ),
    uptimeKumaInstanceIds: options.uptimeKumaInstances.map((instance) => instance.instanceId),
    linearWorkspaceIds: options.linearWorkspaces.map((workspace) => workspace.workspaceId),
    jiraSiteIds: options.jiraSites.map((site) => site.siteId),
    asanaAccountIds: options.asanaAccounts.map((account) => account.accountId),
    sentryAccountIds: options.sentryAccounts.map((account) => account.accountId),
    posthogIntegrationIds: options.posthogIntegrations.map((entry) => entry.integrationId),
    plaudAccountIds: options.plaudAccounts.map((account) => account.bindingId),
    tailscaleClientIds: options.tailscaleClients.map((client) => client.clientId),
    zeaburIds: options.zeaburProviders.map((provider) => provider.zeaburId),
    vantaIntegrationIds: options.vantaIntegrations.map((integration) => integration.integrationId),
    secureframeIntegrationIds: options.secureframeIntegrations.map(
      (integration) => integration.integrationId,
    ),
    trelloIntegrationIds: (options.trelloIntegrations ?? []).map((entry) => entry.integrationId),
    figmaIntegrationIds: (options.figmaIntegrations ?? []).map((entry) => entry.integrationId),
    supabaseIntegrationIds: (options.supabaseIntegrations ?? []).map(
      (entry) => entry.integrationId,
    ),
    vercelIntegrationIds: (options.vercelIntegrations ?? []).map((entry) => entry.integrationId),
    canvaIntegrationIds: (options.canvaIntegrations ?? []).map((entry) => entry.integrationId),
    resendIntegrationIds: options.resendIntegrations.map((entry) => entry.integrationId),
    monidIntegrationIds: (options.monidIntegrations ?? []).map((entry) => entry.integrationId),
    // Offline and long-gone registrations are listed too; a default takes only usable ones.
    deviceIds: options.devices
      .filter((device) => device.available)
      .map((device) => device.deviceId),
    ...(selectAll
      ? {
          githubInstallationIds: options.githubInstallations.map((entry) => entry.installationId),
          gitlabBindingIds: options.gitlabBindings.map((entry) => entry.bindingId),
          grafanaInstanceIds: options.grafanaInstances.map((entry) => entry.instanceId),
          sonarqubeIntegrationIds: options.sonarqubeIntegrations.map(
            (entry) => entry.integrationId,
          ),
          notionIntegrationIds: options.notionIntegrations.map((entry) => entry.integrationId),
          upstashAccountIds: options.upstashAccounts.map((entry) => entry.accountId),
          cloudflareAccountIds: options.cloudflareAccounts.map((entry) => entry.accountId),
          instaboxAccountIds: options.instaboxAccounts.map((entry) => entry.accountId),
          managedConnectorIds: (options.managedConnectors ?? []).map((entry) => entry.id),
          personalCredentialIds: options.personalCredentials
            .filter((entry) => !isExplicitOptInPersonalProvider(entry.provider))
            .map((entry) => entry.provider),
          // Include admin static-header servers plus OAuth servers the caller already signed in to.
          mcpServerIds: (options.mcpServers ?? [])
            .filter((server) => server.authType !== 'oauth' || server.oauthStatus === 'connected')
            .map((server) => server.id),
        }
      : {}),
    updatedAt: new Date(),
    updatedBy: userId,
  }
}

/**
 * `access` with its "All" choices filled in from what the owner can use now, so
 * a credential connected or a computer registered later is included, and a
 * revoked one is gone.
 */
export function expandAllCredentialAccess<T extends Partial<AgentCredentialAccess>>(
  access: T,
  options: AgentCredentialOptions,
): T {
  if (!access.allCredentials && !access.allDevices) return access
  const {
    updatedAt: _updatedAt,
    updatedBy: _updatedBy,
    deviceIds: _deviceIds,
    ...credentials
  } = allCredentialAccessFromOptions(options, '', true)

  const explicitPersonalIds = (access.personalCredentialIds ?? []).filter((provider) =>
    isExplicitOptInPersonalProvider(provider),
  )
  const expandedCredentials = access.allCredentials
    ? {
        ...credentials,
        personalCredentialIds: [
          ...new Set([...(credentials.personalCredentialIds ?? []), ...explicitPersonalIds]),
        ],
      }
    : {}

  return {
    ...access,
    ...expandedCredentials,
    ...(access.allDevices
      ? {
          // A sleeping Box counts: it is woken when used.
          deviceIds: options.devices
            .filter((device) => device.available || device.box?.ready)
            .map((device) => device.deviceId),
        }
      : {}),
  }
}

/** As expandAllCredentialAccess, reading the owner's options only when "All" is chosen. */
export async function withAllExpanded(
  access: AgentCredentialAccess | undefined,
  teamId: string | undefined,
  userId: string,
): Promise<AgentCredentialAccess | undefined> {
  if (!access?.allCredentials && !access?.allDevices) return access

  return expandAllCredentialAccess(access, await getAgentCredentialOptions(teamId, userId))
}

/**
 * The selection `conversation` runs with now: the one it stores (a Task under a
 * Bot uses the Bot's), with "All" filled in as list_credentials shows it.
 * Read this, not the stored selection, wherever a credential is checked.
 */
export async function effectiveCredentialAccess(
  conversation: Pick<
    AgentConversation,
    'sessionId' | 'userId' | 'teamId' | 'parentSessionId' | 'credentialAccess'
  >,
) {
  const { credentialAccess } = await credentialSource(conversation)

  return withAllExpanded(credentialAccess, conversation.teamId ?? undefined, conversation.userId)
}

/**
 * The principal's full allow-listed bindings as they stand right now, for a
 * headless Trigger run: the same all-credential scope a channel session gets. Recomputing them every run is what makes a revoked
 * connector take effect immediately.
 *
 * This is what a Trigger bound to `credentialMode: 'all'` runs with. A
 * Trigger the user narrowed is intersected with its stored selection instead
 * (see trigger-credential-access.ts), so it can only shrink from there.
 */
export async function resolveTriggerCredentialAccess(
  teamId: string | undefined,
  userId: string,
): Promise<AgentCredentialAccess> {
  const options = await getAgentCredentialOptions(teamId, userId)

  return allCredentialAccessFromOptions(options, userId, true)
}

/** What a new Bot may use: All, as Desktop's new chat selects it, ones added later included. */
export async function defaultCredentialAccess(
  teamId: string,
  userId: string,
): Promise<AgentCredentialAccess> {
  const options = await getAgentCredentialOptions(teamId, userId)

  return defaultCredentialAccessFromOptions(options, userId)
}

export function defaultCredentialAccessFromOptions(
  options: AgentCredentialOptions,
  userId: string,
): AgentCredentialAccess {
  return {
    ...allCredentialAccessFromOptions(options, userId, true),
    allCredentials: true,
    allDevices: true,
  }
}

export function hasCredentialOptions(options: AgentCredentialOptions): boolean {
  return (
    options.awsRoles.length +
      options.gcpServiceAccounts.length +
      options.linodeAccounts.length +
      options.hetznerAccounts.length +
      options.tencentAccounts.length +
      options.aliyunAccounts.length +
      options.volcengineAccounts.length +
      options.azureAccounts.length +
      options.huaweiAccounts.length +
      options.onpremClusters.length +
      options.betterStackIntegrations.length +
      options.uptimeKumaInstances.length +
      options.linearWorkspaces.length +
      options.jiraSites.length +
      options.asanaAccounts.length +
      options.sentryAccounts.length +
      options.posthogIntegrations.length +
      options.plaudAccounts.length +
      options.tailscaleClients.length +
      options.zeaburProviders.length +
      options.vantaIntegrations.length +
      options.secureframeIntegrations.length +
      options.resendIntegrations.length +
      (options.monidIntegrations?.length ?? 0) +
      (options.trelloIntegrations?.length ?? 0) +
      (options.figmaIntegrations?.length ?? 0) +
      (options.supabaseIntegrations?.length ?? 0) +
      (options.vercelIntegrations?.length ?? 0) +
      (options.canvaIntegrations?.length ?? 0) +
      options.githubInstallations.length +
      options.gitlabBindings.length +
      options.grafanaInstances.length +
      options.sonarqubeIntegrations.length +
      options.notionIntegrations.length +
      options.upstashAccounts.length +
      options.cloudflareAccounts.length +
      options.instaboxAccounts.length +
      (options.managedConnectors?.length ?? 0) +
      options.devices.length +
      (options.mcpServers?.length ?? 0) >
    0
  )
}

export function isEmptyCredentialAccess(access: AgentCredentialAccess | undefined): boolean {
  if (!access) return true
  if (access.allCredentials || access.allDevices) return false

  return (
    (access.awsRoleIds?.length ?? 0) +
      (access.gcpServiceAccountIds?.length ?? 0) +
      (access.linodeAccountIds?.length ?? 0) +
      (access.hetznerAccountIds?.length ?? 0) +
      (access.tencentAccountIds?.length ?? 0) +
      (access.aliyunAccountIds?.length ?? 0) +
      (access.volcengineAccountIds?.length ?? 0) +
      (access.azureAccountIds?.length ?? 0) +
      (access.huaweiAccountIds?.length ?? 0) +
      (access.onpremClusterIds?.length ?? 0) +
      (access.betterStackIntegrationIds?.length ?? 0) +
      (access.uptimeKumaInstanceIds?.length ?? 0) +
      (access.linearWorkspaceIds?.length ?? 0) +
      (access.jiraSiteIds?.length ?? 0) +
      (access.asanaAccountIds?.length ?? 0) +
      (access.sentryAccountIds?.length ?? 0) +
      (access.posthogIntegrationIds?.length ?? 0) +
      (access.plaudAccountIds?.length ?? 0) +
      (access.tailscaleClientIds?.length ?? 0) +
      (access.zeaburIds?.length ?? 0) +
      (access.vantaIntegrationIds?.length ?? 0) +
      (access.secureframeIntegrationIds?.length ?? 0) +
      (access.resendIntegrationIds?.length ?? 0) +
      (access.monidIntegrationIds?.length ?? 0) +
      (access.trelloIntegrationIds?.length ?? 0) +
      (access.figmaIntegrationIds?.length ?? 0) +
      (access.supabaseIntegrationIds?.length ?? 0) +
      (access.vercelIntegrationIds?.length ?? 0) +
      (access.canvaIntegrationIds?.length ?? 0) +
      (access.githubInstallationIds?.length ?? 0) +
      (access.gitlabBindingIds?.length ?? 0) +
      (access.grafanaInstanceIds?.length ?? 0) +
      (access.sonarqubeIntegrationIds?.length ?? 0) +
      (access.notionIntegrationIds?.length ?? 0) +
      (access.upstashAccountIds?.length ?? 0) +
      (access.cloudflareAccountIds?.length ?? 0) +
      (access.instaboxAccountIds?.length ?? 0) +
      (access.managedConnectorIds?.length ?? 0) +
      (access.deviceIds?.length ?? 0) +
      (access.mcpServerIds?.length ?? 0) ===
    0
  )
}

export function credentialAccessResponse(access: AgentCredentialAccess) {
  return {
    ...access,
    onpremClusterIds: access.onpremClusterIds ?? [],
    linearWorkspaceIds: access.linearWorkspaceIds ?? [],
    resendIntegrationIds: access.resendIntegrationIds ?? [],
    monidIntegrationIds: access.monidIntegrationIds ?? [],
    trelloIntegrationIds: access.trelloIntegrationIds ?? [],
    posthogIntegrationIds: access.posthogIntegrationIds ?? [],
    figmaIntegrationIds: access.figmaIntegrationIds ?? [],
    supabaseIntegrationIds: access.supabaseIntegrationIds ?? [],
    vercelIntegrationIds: access.vercelIntegrationIds ?? [],
    canvaIntegrationIds: access.canvaIntegrationIds ?? [],
    plaudAccountIds: access.plaudAccountIds ?? [],
    deviceIds: access.deviceIds ?? [],
    mcpServerIds: access.mcpServerIds ?? [],
    updatedAt: access.updatedAt.toISOString(),
  }
}
