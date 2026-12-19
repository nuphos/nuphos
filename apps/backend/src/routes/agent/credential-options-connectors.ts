import { canUseAllowList } from '@/lib/byos/access'

import type { AgentCredentialOptions } from './types'
import type { TeamByosBindings } from '@/models'

type ConnectorKeys =
  | 'githubInstallations'
  | 'gitlabAccounts'
  | 'grafanaInstances'
  | 'sonarqubeIntegrations'
  | 'notionIntegrations'
  | 'upstashAccounts'
  | 'posthogIntegrations'
  | 'plaudAccounts'
  | 'trelloIntegrations'
  | 'figmaIntegrations'
  | 'supabaseIntegrations'
  | 'vercelIntegrations'
  | 'canvaIntegrations'
  | 'cloudflareAccounts'
  | 'instaboxAccounts'

export type ConnectorBindingsDoc = Pick<TeamByosBindings, ConnectorKeys>

export type ConnectorCredentialOptions = Pick<
  AgentCredentialOptions,
  | 'githubInstallations'
  | 'gitlabBindings'
  | 'grafanaInstances'
  | 'sonarqubeIntegrations'
  | 'notionIntegrations'
  | 'upstashAccounts'
  | 'posthogIntegrations'
  | 'plaudAccounts'
  | 'trelloIntegrations'
  | 'figmaIntegrations'
  | 'supabaseIntegrations'
  | 'vercelIntegrations'
  | 'canvaIntegrations'
  | 'cloudflareAccounts'
  | 'instaboxAccounts'
>

export const emptyConnectorCredentialOptions = (): ConnectorCredentialOptions => ({
  githubInstallations: [],
  gitlabBindings: [],
  grafanaInstances: [],
  sonarqubeIntegrations: [],
  notionIntegrations: [],
  upstashAccounts: [],
  posthogIntegrations: [],
  plaudAccounts: [],
  trelloIntegrations: [],
  figmaIntegrations: [],
  supabaseIntegrations: [],
  vercelIntegrations: [],
  canvaIntegrations: [],
  cloudflareAccounts: [],
  instaboxAccounts: [],
})

export const connectorCredentialOptionsProjection = {
  githubInstallations: 1,
  gitlabAccounts: 1,
  grafanaInstances: 1,
  sonarqubeIntegrations: 1,
  notionIntegrations: 1,
  upstashAccounts: 1,
  posthogIntegrations: 1,
  plaudAccounts: 1,
  trelloIntegrations: 1,
  figmaIntegrations: 1,
  supabaseIntegrations: 1,
  vercelIntegrations: 1,
  canvaIntegrations: 1,
  cloudflareAccounts: 1,
  instaboxAccounts: 1,
} as const

export function connectorCredentialOptions(
  doc: ConnectorBindingsDoc | null,
  userId: string,
): ConnectorCredentialOptions {
  const githubInstallations = (doc?.githubInstallations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      // The GitHub App installation id, not the binding's ObjectId: it is the route key.
      installationId: String(binding.installationId),
      accountLogin: binding.accountLogin,
      accountType: binding.accountType,
    }))
  // GitLab bindings live under `gitlabAccounts` on the team document.
  const gitlabBindings = (doc?.gitlabAccounts ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      bindingId: binding.id.toHexString(),
      hostUrl: binding.hostUrl,
      username: binding.username,
    }))
  const grafanaInstances = (doc?.grafanaInstances ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      instanceId: binding.id.toHexString(),
      name: binding.name,
      grafanaUrl: binding.grafanaUrl,
    }))
  const sonarqubeIntegrations = (doc?.sonarqubeIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      baseUrl: binding.baseUrl,
    }))
  const notionIntegrations = (doc?.notionIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      workspaceName: binding.workspaceName,
    }))
  const upstashAccounts = (doc?.upstashAccounts ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      accountId: binding.id.toHexString(),
      label: binding.label,
      email: binding.email,
    }))
  const posthogIntegrations = (doc?.posthogIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      apiBaseUrl: binding.apiBaseUrl,
      projects: binding.projects.map((project) => ({ id: project.id, name: project.name })),
    }))
  const trelloIntegrations = (doc?.trelloIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList ?? [], userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      username: binding.username,
    }))
  const figmaIntegrations = (doc?.figmaIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      handle: binding.handle,
    }))
  const supabaseIntegrations = (doc?.supabaseIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      handle: binding.handle,
      writeEnabled: Boolean(binding.writeEnabled),
    }))
  const vercelIntegrations = (doc?.vercelIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      handle: binding.handle,
      writeEnabled: Boolean(binding.writeEnabled),
    }))
  const canvaIntegrations = (doc?.canvaIntegrations ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      integrationId: binding.id.toHexString(),
      label: binding.label,
      handle: binding.handle,
    }))
  const plaudAccounts = (doc?.plaudAccounts ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({ bindingId: binding.id.toHexString(), label: binding.label }))
  const cloudflareAccounts = (doc?.cloudflareAccounts ?? [])
    .filter((binding) => canUseAllowList(binding.access?.memberAllowList, userId))
    .map((binding) => ({
      // Cloudflare's own account id, not the binding's ObjectId: it is the route key.
      accountId: binding.accountId,
      accountName: binding.accountName,
    }))

  // No member allow-list: the key never leaves the backend, and creating a Box needs an admin.
  const instaboxAccounts = (doc?.instaboxAccounts ?? []).map((binding) => ({
    accountId: binding.id.toHexString(),
    label: binding.label,
  }))

  return {
    githubInstallations,
    gitlabBindings,
    grafanaInstances,
    sonarqubeIntegrations,
    notionIntegrations,
    upstashAccounts,
    posthogIntegrations,
    plaudAccounts,
    trelloIntegrations,
    figmaIntegrations,
    supabaseIntegrations,
    vercelIntegrations,
    canvaIntegrations,
    cloudflareAccounts,
    instaboxAccounts,
  }
}
