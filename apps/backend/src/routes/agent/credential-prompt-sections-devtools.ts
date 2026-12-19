import { withoutUrlSecrets } from '@/lib/byos/redact-url'

import { safePromptField } from './credential-prompt-sections'

import type { AgentCredentialOptions } from './types'

type Options = AgentCredentialOptions

function optionalField(key: string, value: string | null): string {
  return value ? `${key}=${safePromptField(value)}; ` : ''
}

export function appendGithubInstallationLines(
  lines: string[],
  githubInstallations: Options['githubInstallations'],
  teamId: string,
) {
  if (githubInstallations.length === 0) return
  lines.push('', 'GitHub App installations:')
  for (const installation of githubInstallations) {
    const accountLogin = safePromptField(installation.accountLogin)

    lines.push(
      `- installationId=${installation.installationId}; accountLogin=${accountLogin}; accountType=${installation.accountType}; setupCommand="bash skills/github/scripts/setup-credentials.sh ${teamId} ${installation.installationId}"`,
    )
  }
}

export function appendGitlabBindingLines(
  lines: string[],
  gitlabBindings: Options['gitlabBindings'],
  teamId: string,
) {
  if (gitlabBindings.length === 0) return
  lines.push('', 'GitLab bindings:')
  for (const binding of gitlabBindings) {
    const hostUrl = safePromptField(binding.hostUrl)
    const username = safePromptField(binding.username)

    lines.push(
      `- bindingId=${binding.bindingId}; hostUrl=${hostUrl}; username=${username}; setupCommand="bash skills/gitlab/scripts/setup-credentials.sh ${teamId} ${binding.bindingId}"`,
    )
  }
}

export function appendNotionIntegrationLines(
  lines: string[],
  notionIntegrations: Options['notionIntegrations'],
  teamId: string,
) {
  if (notionIntegrations.length === 0) return
  lines.push('', 'Notion integrations:')
  for (const integration of notionIntegrations) {
    const label = safePromptField(integration.label)

    lines.push(
      `- integrationId=${integration.integrationId}; label=${label}; ${optionalField('workspaceName', integration.workspaceName)}setupCommand="bash skills/notion/scripts/setup-credentials.sh ${teamId} ${integration.integrationId}"`,
    )
  }
}

export function appendUpstashAccountLines(
  lines: string[],
  upstashAccounts: Options['upstashAccounts'],
  teamId: string,
) {
  if (upstashAccounts.length === 0) return
  lines.push('', 'Upstash accounts:')
  for (const account of upstashAccounts) {
    const label = safePromptField(account.label)

    lines.push(
      `- accountId=${account.accountId}; label=${label}; ${optionalField('email', account.email)}setupCommand="bash skills/upstash/scripts/setup-credentials.sh ${teamId} ${account.accountId}"`,
    )
  }
}

export function appendCloudflareAccountLines(
  lines: string[],
  cloudflareAccounts: Options['cloudflareAccounts'],
  teamId: string,
) {
  if (cloudflareAccounts.length === 0) return
  lines.push('', 'Cloudflare accounts:')
  for (const account of cloudflareAccounts) {
    lines.push(
      `- accountId=${account.accountId}; ${optionalField('accountName', account.accountName)}setupCommand="bash skills/cloudflare/scripts/setup-credentials.sh ${teamId} ${account.accountId}"`,
    )
  }
}

export function appendGrafanaInstanceLines(
  lines: string[],
  grafanaInstances: Options['grafanaInstances'],
  teamId: string,
) {
  if (grafanaInstances.length === 0) return
  lines.push('', 'Grafana instances (append any Grafana API path to proxyBase):')
  for (const instance of grafanaInstances) {
    const name = safePromptField(instance.name)
    const grafanaUrl = safePromptField(withoutUrlSecrets(instance.grafanaUrl))

    lines.push(
      `- instanceId=${instance.instanceId}; name=${name}; grafanaUrl=${grafanaUrl}; proxyBase="/teams/${teamId}/grafana-instances/${instance.instanceId}/proxy"`,
    )
  }
}

export function appendSonarqubeIntegrationLines(
  lines: string[],
  sonarqubeIntegrations: Options['sonarqubeIntegrations'],
  teamId?: string,
) {
  if (sonarqubeIntegrations.length === 0) return
  lines.push('', 'SonarQube integrations:')
  for (const integration of sonarqubeIntegrations) {
    const label = safePromptField(integration.label)
    const baseUrl = safePromptField(withoutUrlSecrets(integration.baseUrl))
    const proxySuffix = teamId
      ? `; proxyBase="/teams/${teamId}/sonarqube-integrations/${integration.integrationId}/proxy"`
      : ''

    lines.push(
      `- integrationId=${integration.integrationId}; label=${label}; baseUrl=${baseUrl}${proxySuffix}`,
    )
  }
}

export function appendPosthogIntegrationLines(
  lines: string[],
  posthogIntegrations: Options['posthogIntegrations'],
  teamId: string,
) {
  if (posthogIntegrations.length === 0) return
  lines.push('', 'PostHog integrations:')
  for (const integration of posthogIntegrations) {
    const projects = integration.projects
      .map((project) => `${String(project.id)}:${safePromptField(project.name)}`)
      .join(', ')

    lines.push(
      `- integrationId=${integration.integrationId}; label=${safePromptField(integration.label)}; host=${safePromptField(integration.apiBaseUrl)}; projects=[${projects}]; setupCommand="bash skills/posthog/scripts/setup-credentials.sh ${teamId} ${integration.integrationId} && source ~/.posthog/nuphos.env"`,
    )
  }
}

export function appendFigmaIntegrationLines(
  lines: string[],
  figmaIntegrations: Options['figmaIntegrations'] = [],
  teamId: string,
) {
  if (figmaIntegrations.length === 0) return
  lines.push('', 'Figma integrations (reads, comments and Dev Resources, via Composio):')
  for (const integration of figmaIntegrations) {
    lines.push(
      `- integrationId=${integration.integrationId}; label=${safePromptField(integration.label)}; handle=${safePromptField(integration.handle)}; executeCommand="bash skills/figma/scripts/composio.sh ${teamId} ${integration.integrationId} TOOL"; use the figma skill to read projects, files, nodes, versions, components, styles, variables and rendered images, and to manage comments or Dev Resources as the authorizing member — write only what the user asked for, and nothing here can edit the design canvas itself. Never print credentials.`,
    )
  }
}

// Write consent is only granted from the Desktop app's connect flow.
const READ_ONLY_RECONNECT_FROM_DESKTOP = 'read-only (reconnect from the Desktop app for writes)'

export function appendSupabaseIntegrationLines(
  lines: string[],
  supabaseIntegrations: Options['supabaseIntegrations'] = [],
  teamId: string,
) {
  if (supabaseIntegrations.length === 0) return
  lines.push('', 'Supabase integrations (via Composio):')
  for (const integration of supabaseIntegrations) {
    const access = integration.writeEnabled ? 'read and write' : READ_ONLY_RECONNECT_FROM_DESKTOP
    const capability = integration.writeEnabled
      ? 'use the supabase skill to read and update projects, SQL migrations, Edge Functions, Storage and non-secret settings; confirm destructive SQL or deletions with the user first'
      : 'use the supabase skill for read-only inspection (tables, read-only SQL, logs, functions, migrations and advisors); reconnect Supabase from the Desktop app to enable writes'

    lines.push(
      `- integrationId=${integration.integrationId}; label=${safePromptField(integration.label)}; handle=${safePromptField(integration.handle)}; access=${access}; executeCommand="bash skills/supabase/scripts/composio.sh ${teamId} ${integration.integrationId} TOOL"; ${capability}. Never print credentials.`,
    )
  }
}

export function appendVercelIntegrationLines(
  lines: string[],
  vercelIntegrations: Options['vercelIntegrations'] = [],
  teamId: string,
) {
  if (vercelIntegrations.length === 0) return
  lines.push('', 'Vercel integrations:')
  for (const integration of vercelIntegrations) {
    const mode = integration.writeEnabled ? 'read and write' : READ_ONLY_RECONNECT_FROM_DESKTOP

    lines.push(
      `- integrationId=${integration.integrationId}; label=${safePromptField(integration.label)}; handle=${safePromptField(integration.handle)}; access=${mode}; executeCommand="bash skills/vercel/scripts/composio.sh ${teamId} ${integration.integrationId} TOOL"; use the vercel skill to inspect and manage projects, deployments, logs, domains and Blob stores. Confirm high-risk writes before making them. Never print credentials.`,
    )
  }
}

export function appendCanvaIntegrationLines(
  lines: string[],
  canvaIntegrations: Options['canvaIntegrations'] = [],
  teamId: string,
) {
  if (canvaIntegrations.length === 0) return
  lines.push('', 'Canva integrations (read and write, via Composio):')
  for (const integration of canvaIntegrations) {
    lines.push(
      `- integrationId=${integration.integrationId}; label=${safePromptField(integration.label)}; handle=${safePromptField(integration.handle)}; executeCommand="bash skills/canva/scripts/composio.sh ${teamId} ${integration.integrationId} TOOL"; use the canva skill to work with designs, folders, assets, comments, exports and imports. The grant includes write access: say what a call will change before making it. Never print credentials.`,
    )
  }
}

export function appendPlaudAccountLines(
  lines: string[],
  plaudAccounts: Options['plaudAccounts'],
  teamId: string,
) {
  if (plaudAccounts.length === 0) return
  lines.push('', 'Plaud accounts:')
  for (const account of plaudAccounts) {
    lines.push(
      `- bindingId=${account.bindingId}; label=${safePromptField(account.label)}; setupCommand="bash skills/plaud/scripts/setup-credentials.sh ${teamId} ${account.bindingId} && source ~/.plaud/nuphos.env"`,
    )
  }
}
