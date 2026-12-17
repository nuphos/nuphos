import type { AgentCredentialOptions } from './types'
import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { AgentK8sBindings } from '@/lib/byos/agent-kubeconfig/bindings'

export type AgentCredentialAccessSelection = Pick<
  AgentCredentialAccess,
  | 'awsRoleIds'
  | 'gcpServiceAccountIds'
  | 'linodeAccountIds'
  | 'hetznerAccountIds'
  | 'tencentAccountIds'
  | 'aliyunAccountIds'
  | 'volcengineAccountIds'
  | 'azureAccountIds'
  | 'huaweiAccountIds'
  | 'onpremClusterIds'
  | 'betterStackIntegrationIds'
  | 'uptimeKumaInstanceIds'
  | 'linearWorkspaceIds'
  | 'jiraSiteIds'
  | 'asanaAccountIds'
  | 'sentryAccountIds'
  | 'tailscaleClientIds'
  | 'zeaburIds'
  | 'vantaIntegrationIds'
  | 'secureframeIntegrationIds'
  | 'resendIntegrationIds'
  | 'monidIntegrationIds'
  | 'trelloIntegrationIds'
  | 'figmaIntegrationIds'
  | 'supabaseIntegrationIds'
  | 'vercelIntegrationIds'
  | 'canvaIntegrationIds'
  | 'posthogIntegrationIds'
  | 'plaudAccountIds'
  | 'githubInstallationIds'
  | 'gitlabBindingIds'
  | 'grafanaInstanceIds'
  | 'sonarqubeIntegrationIds'
  | 'notionIntegrationIds'
  | 'upstashAccountIds'
  | 'cloudflareAccountIds'
  | 'instaboxAccountIds'
  | 'managedConnectorIds'
  | 'deviceIds'
>

export type SelectedAgentCredentials = ReturnType<typeof selectAgentCredentials>

function pick<T>(
  items: T[] | undefined,
  ids: string[] | undefined,
  idOf: (item: T) => string,
): T[] {
  const selected = new Set(ids ?? [])

  return (items ?? []).filter((item) => selected.has(idOf(item)))
}

export function selectAgentCredentials(
  rawAccess: AgentCredentialAccessSelection | undefined,
  options: AgentCredentialOptions,
) {
  const access: Partial<AgentCredentialAccessSelection> = rawAccess ?? {}

  const byInt = (i: { integrationId: string }) => i.integrationId

  return {
    trelloIntegrations: pick(options.trelloIntegrations, access.trelloIntegrationIds, byInt),
    awsRoles: pick(options.awsRoles, access.awsRoleIds, (role) => role.roleId),
    gcpServiceAccounts: pick(
      options.gcpServiceAccounts,
      access.gcpServiceAccountIds,
      (account) => account.serviceAccountId,
    ),
    linodeAccounts: pick(
      options.linodeAccounts,
      access.linodeAccountIds,
      (account) => account.accountId,
    ),
    hetznerAccounts: pick(
      options.hetznerAccounts,
      access.hetznerAccountIds,
      (account) => account.accountId,
    ),
    tencentAccounts: pick(
      options.tencentAccounts,
      access.tencentAccountIds,
      (account) => account.accountId,
    ),
    aliyunAccounts: pick(
      options.aliyunAccounts,
      access.aliyunAccountIds,
      (account) => account.accountId,
    ),
    volcengineAccounts: pick(
      options.volcengineAccounts,
      access.volcengineAccountIds,
      (account) => account.accountId,
    ),
    azureAccounts: pick(
      options.azureAccounts,
      access.azureAccountIds,
      (account) => account.accountId,
    ),
    huaweiAccounts: pick(
      options.huaweiAccounts,
      access.huaweiAccountIds,
      (account) => account.accountId,
    ),
    onpremClusters: pick(
      options.onpremClusters,
      access.onpremClusterIds,
      (cluster) => cluster.clusterId,
    ),
    betterStackIntegrations: pick(
      options.betterStackIntegrations,
      access.betterStackIntegrationIds,
      (integration) => integration.integrationId,
    ),
    uptimeKumaInstances: pick(
      options.uptimeKumaInstances,
      access.uptimeKumaInstanceIds,
      (instance) => instance.instanceId,
    ),
    linearWorkspaces: pick(
      options.linearWorkspaces,
      access.linearWorkspaceIds,
      (workspace) => workspace.workspaceId,
    ),
    jiraSites: pick(options.jiraSites, access.jiraSiteIds, (site) => site.siteId),
    asanaAccounts: pick(
      options.asanaAccounts,
      access.asanaAccountIds,
      (account) => account.accountId,
    ),
    sentryAccounts: pick(
      options.sentryAccounts,
      access.sentryAccountIds,
      (account) => account.accountId,
    ),
    tailscaleClients: pick(
      options.tailscaleClients,
      access.tailscaleClientIds,
      (client) => client.clientId,
    ),
    zeaburProviders: pick(
      options.zeaburProviders,
      access.zeaburIds,
      (provider) => provider.zeaburId,
    ),
    vantaIntegrations: pick(
      options.vantaIntegrations,
      access.vantaIntegrationIds,
      (integration) => integration.integrationId,
    ),
    secureframeIntegrations: pick(
      options.secureframeIntegrations,
      access.secureframeIntegrationIds,
      (integration) => integration.integrationId,
    ),
    resendIntegrations: pick(options.resendIntegrations, access.resendIntegrationIds, byInt),
    monidIntegrations: pick(options.monidIntegrations, access.monidIntegrationIds, byInt),
    figmaIntegrations: pick(options.figmaIntegrations, access.figmaIntegrationIds, byInt),
    supabaseIntegrations: pick(options.supabaseIntegrations, access.supabaseIntegrationIds, byInt),
    vercelIntegrations: pick(options.vercelIntegrations, access.vercelIntegrationIds, byInt),
    canvaIntegrations: pick(
      options.canvaIntegrations,
      access.canvaIntegrationIds,
      (integration) => integration.integrationId,
    ),
    posthogIntegrations: pick(
      options.posthogIntegrations,
      access.posthogIntegrationIds,
      (integration) => integration.integrationId,
    ),
    plaudAccounts: pick(
      options.plaudAccounts,
      access.plaudAccountIds,
      (account) => account.bindingId,
    ),
    githubInstallations: pick(
      options.githubInstallations,
      access.githubInstallationIds,
      (installation) => installation.installationId,
    ),
    gitlabBindings: pick(
      options.gitlabBindings,
      access.gitlabBindingIds,
      (binding) => binding.bindingId,
    ),
    grafanaInstances: pick(
      options.grafanaInstances,
      access.grafanaInstanceIds,
      (instance) => instance.instanceId,
    ),
    sonarqubeIntegrations: pick(
      options.sonarqubeIntegrations,
      access.sonarqubeIntegrationIds,
      (integration) => integration.integrationId,
    ),
    notionIntegrations: pick(
      options.notionIntegrations,
      access.notionIntegrationIds,
      (integration) => integration.integrationId,
    ),
    upstashAccounts: pick(
      options.upstashAccounts,
      access.upstashAccountIds,
      (account) => account.accountId,
    ),
    cloudflareAccounts: pick(
      options.cloudflareAccounts,
      access.cloudflareAccountIds,
      (account) => account.accountId,
    ),
    instaboxAccounts: pick(
      options.instaboxAccounts,
      access.instaboxAccountIds,
      (account) => account.accountId,
    ),
    managedConnectors:
      access.managedConnectorIds === undefined
        ? (options.managedConnectors ?? [])
        : pick(options.managedConnectors, access.managedConnectorIds, (connector) => connector.id),
    // Only devices usable now are offered to the model; a selected offline one waits.
    devices: pick(options.devices, access.deviceIds, (device) => device.deviceId).filter(
      (device) => device.available,
    ),
  }
}

export function hasNoSelectedCredentials(selected: SelectedAgentCredentials): boolean {
  return Object.values(selected).every((items) => items.length === 0)
}

const CLOUD_IAM_CREDENTIAL_KEYS = [
  'awsRoles',
  'gcpServiceAccounts',
  'azureAccounts',
] as const satisfies (keyof SelectedAgentCredentials)[]

const KUBERNETES_KEY_BY_PROVIDER: Record<keyof AgentK8sBindings, keyof SelectedAgentCredentials> = {
  aws: 'awsRoles',
  gcp: 'gcpServiceAccounts',
  tencent: 'tencentAccounts',
  aliyun: 'aliyunAccounts',
  linode: 'linodeAccounts',
  volcengine: 'volcengineAccounts',
  azure: 'azureAccounts',
  onprem: 'onpremClusters',
}

const KUBERNETES_CREDENTIAL_KEYS = Object.values(KUBERNETES_KEY_BY_PROVIDER)

/** The credential providers whose selection reaches a Kubernetes cluster. */
export const CLUSTER_PROVIDERS = Object.keys(KUBERNETES_KEY_BY_PROVIDER)

const CLOUD_CREDENTIAL_KEYS: readonly (keyof SelectedAgentCredentials)[] = [
  ...KUBERNETES_CREDENTIAL_KEYS,
  'huaweiAccounts',
  'hetznerAccounts',
  'cloudflareAccounts',
]

function hasAnySelected(
  selected: SelectedAgentCredentials,
  keys: readonly (keyof SelectedAgentCredentials)[],
): boolean {
  return keys.some((key) => selected[key].length > 0)
}

export function hasCloudCredentials(selected: SelectedAgentCredentials): boolean {
  return hasAnySelected(selected, CLOUD_CREDENTIAL_KEYS)
}

export function hasKubernetesCredentials(selected: SelectedAgentCredentials): boolean {
  return hasAnySelected(selected, KUBERNETES_CREDENTIAL_KEYS)
}

export function hasCloudIamCredentials(selected: SelectedAgentCredentials): boolean {
  return hasAnySelected(selected, CLOUD_IAM_CREDENTIAL_KEYS)
}
