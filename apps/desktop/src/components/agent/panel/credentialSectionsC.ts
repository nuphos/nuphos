import { t } from '../../../i18n/index.ts'
import { mcpOAuthStatusLabel } from '../../../views/connector-info/mcpServerStatus.ts'

import type { CredentialSection } from './credentialSections'
import { managedPickerSublabel } from '../../../lib/managedConnectorFormat.ts'

import type { AgentCredentialOptions } from '../../../api'

export function buildGithubCredentialSections(
  installations: AgentCredentialOptions['githubInstallations'],
): CredentialSection[] {
  if (installations.length === 0) return []

  return [
    {
      id: 'github',
      provider: 'github' as const,
      title: 'GitHub',
      items: installations.map((installation) => ({
        id: installation.installationId,
        label: installation.accountLogin,
        sublabel: installation.accountType === 'Organization' ? t('Organization') : t('User'),
      })),
    },
  ]
}

export function buildGitlabCredentialSections(
  bindings: AgentCredentialOptions['gitlabBindings'],
): CredentialSection[] {
  if (bindings.length === 0) return []

  return [
    {
      id: 'gitlab',
      provider: 'gitlab' as const,
      title: 'GitLab',
      items: bindings.map((binding) => ({
        id: binding.bindingId,
        label: binding.username,
        sublabel: binding.hostUrl.replace(/^https?:\/\//, ''),
      })),
    },
  ]
}

export function buildGrafanaCredentialSections(
  instances: AgentCredentialOptions['grafanaInstances'],
): CredentialSection[] {
  if (instances.length === 0) return []

  return [
    {
      id: 'grafana',
      provider: 'grafana' as const,
      title: 'Grafana',
      items: instances.map((instance) => ({
        id: instance.instanceId,
        label: instance.name,
        sublabel: instance.grafanaUrl.replace(/^https?:\/\//, ''),
      })),
    },
  ]
}

export function buildSonarqubeCredentialSections(
  integrations: AgentCredentialOptions['sonarqubeIntegrations'],
): CredentialSection[] {
  if (integrations.length === 0) return []

  return [
    {
      id: 'sonarqube',
      provider: 'sonarqube' as const,
      title: 'SonarQube',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: integration.label,
        sublabel: integration.baseUrl.replace(/^https?:\/\//, ''),
      })),
    },
  ]
}

export function buildNotionCredentialSections(
  integrations: AgentCredentialOptions['notionIntegrations'],
): CredentialSection[] {
  if (integrations.length === 0) return []

  return [
    {
      id: 'notion',
      provider: 'notion' as const,
      title: 'Notion',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: integration.label,
        sublabel: integration.workspaceName ?? '',
      })),
    },
  ]
}

export function buildFigmaCredentialSections(
  integrations: AgentCredentialOptions['figmaIntegrations'],
): CredentialSection[] {
  if (integrations.length === 0) return []

  return [
    {
      id: 'figma',
      provider: 'figma' as const,
      title: 'Figma',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: integration.label,
        sublabel: integration.handle,
      })),
    },
  ]
}

export function buildSupabaseCredentialSections(
  integrations: AgentCredentialOptions['supabaseIntegrations'],
): CredentialSection[] {
  if (integrations.length === 0) return []

  return [
    {
      id: 'supabase',
      provider: 'supabase' as const,
      title: 'Supabase',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: integration.label,
        sublabel: integration.handle,
      })),
    },
  ]
}

export function buildVercelCredentialSections(
  integrations: AgentCredentialOptions['vercelIntegrations'],
): CredentialSection[] {
  if (integrations.length === 0) return []

  return [
    {
      id: 'vercel',
      provider: 'vercel' as const,
      title: 'Vercel',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: integration.label,
        sublabel: integration.handle,
      })),
    },
  ]
}

export function buildCanvaCredentialSections(
  integrations: AgentCredentialOptions['canvaIntegrations'],
): CredentialSection[] {
  if (integrations.length === 0) return []

  return [
    {
      id: 'canva',
      provider: 'canva' as const,
      title: 'Canva',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: integration.label,
        sublabel: integration.handle,
      })),
    },
  ]
}

export function buildUpstashCredentialSections(
  accounts: AgentCredentialOptions['upstashAccounts'],
): CredentialSection[] {
  if (accounts.length === 0) return []

  return [
    {
      id: 'upstash',
      provider: 'upstash' as const,
      title: 'Upstash',
      items: accounts.map((account) => ({
        id: account.accountId,
        label: account.label,
        sublabel: account.email ?? '',
      })),
    },
  ]
}

export function buildCloudflareCredentialSections(
  accounts: AgentCredentialOptions['cloudflareAccounts'],
): CredentialSection[] {
  if (accounts.length === 0) return []

  return [
    {
      id: 'cloudflare',
      provider: 'cloudflare' as const,
      title: 'Cloudflare',
      items: accounts.map((account) => ({
        id: account.accountId,
        label: account.accountName ?? account.accountId,
        sublabel: account.accountId,
      })),
    },
  ]
}

export function buildInstaboxCredentialSections(
  accounts: AgentCredentialOptions['instaboxAccounts'],
): CredentialSection[] {
  if (accounts.length === 0) return []

  return [
    {
      id: 'instabox',
      provider: 'instabox' as const,
      title: 'instabox',
      items: accounts.map((account) => ({
        id: account.accountId,
        label: account.label,
        sublabel: account.accountId,
      })),
    },
  ]
}

export function buildMcpServerCredentialSections(
  servers: AgentCredentialOptions['mcpServers'],
): CredentialSection[] {
  if (!servers || servers.length === 0) return []

  return [
    {
      id: 'mcp',
      provider: 'mcp' as const,
      title: t('MCP servers'),
      items: servers.map((server) => {
        const host = server.url ? server.url.replace(/^https?:\/\//, '') : ''
        const sublabel =
          server.authType === 'oauth'
            ? host
              ? `${mcpOAuthStatusLabel(server.oauthStatus)} · ${host}`
              : mcpOAuthStatusLabel(server.oauthStatus)
            : (server.url ?? '')

        return {
          id: server.id,
          label: server.name,
          sublabel,
        }
      }),
    },
  ]
}

export function buildManagedConnectorCredentialSections(
  connectors: AgentCredentialOptions['managedConnectors'] = [],
): CredentialSection[] {
  return connectors.map((connector) => {
    const label = managedPickerSublabel(connector)

    return {
      id: connector.id,
      provider: connector.id,
      title: connector.label,
      items: [{ id: connector.id, label, sublabel: '' }],
    }
  })
}

export function buildMonidIntegrationCredentialSections(
  integrations: AgentCredentialOptions['monidIntegrations'] = [],
): CredentialSection[] {
  if (integrations.length === 0) return []
  const single = integrations.length === 1

  return [
    {
      id: 'monid-vault',
      provider: 'monid' as const,
      title: 'Monid',
      items: integrations.map((integration) => ({
        id: integration.integrationId,
        label: single ? t('{label} · Vault', { label: integration.label }) : integration.label,
        sublabel: t('Vault · {name}', { name: integration.vaultItemName }),
      })),
    },
  ]
}
