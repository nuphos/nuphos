import {
  appendAliyunAccountLines,
  appendAwsRoleLines,
  appendAzureAccountLines,
  appendBetterStackIntegrationLines,
  appendDeviceLines,
  appendGcpServiceAccountLines,
  appendHetznerAccountLines,
  appendHuaweiAccountLines,
  appendLinodeAccountLines,
  appendOnpremClusterLines,
  appendTencentAccountLines,
  appendUptimeKumaInstanceLines,
  appendVolcengineAccountLines,
} from './credential-prompt-sections'
import {
  appendCloudflareAccountLines,
  appendFigmaIntegrationLines,
  appendSupabaseIntegrationLines,
  appendVercelIntegrationLines,
  appendCanvaIntegrationLines,
  appendGithubInstallationLines,
  appendGitlabBindingLines,
  appendGrafanaInstanceLines,
  appendNotionIntegrationLines,
  appendPlaudAccountLines,
  appendPosthogIntegrationLines,
  appendSonarqubeIntegrationLines,
  appendUpstashAccountLines,
} from './credential-prompt-sections-devtools'
import {
  appendAsanaAccountLines,
  appendJiraSiteLines,
  appendLinearWorkspaceLines,
  appendResendIntegrationLines,
  appendSecureframeIntegrationLines,
  appendSentryAccountLines,
  appendTailscaleClientLines,
  appendVantaIntegrationLines,
  appendZeaburProviderLines,
} from './credential-prompt-sections-saas'
import {
  hasCloudCredentials,
  hasKubernetesCredentials,
  hasNoSelectedCredentials,
  selectAgentCredentials,
} from './credential-prompt-selection'

import type {
  AgentCredentialAccessSelection,
  SelectedAgentCredentials,
} from './credential-prompt-selection'
import type { AgentCredentialOptions } from './types'

export function renderAgentCredentialPrompt(
  access: AgentCredentialAccessSelection | undefined,
  options: AgentCredentialOptions,
  teamId: string | undefined,
): string {
  const selected = selectAgentCredentials(access, options)

  if (!teamId || hasNoSelectedCredentials(selected)) {
    return [
      '## Connected credentials enabled for this agent session',
      '',
      'No credentials are selected for this session. That is background state, not news to deliver: raise it only when something the user asked for needs one.',
    ].join('\n')
  }

  const lines = [
    '## Connected credentials enabled for this agent session',
    '',
    "Use only the credentials listed here; do not discover, request or use others. If a task needs one that is not listed, ask the user to update this session's credential selection.",
    "Run a credential's setupCommand exactly as shown before using that provider (never hand-write Nuphos credential API URLs), then follow the provider's skill for its CLI, API and Nuphos endpoints (skills/<name>/SKILL.md; read it there when a credential selected mid-conversation has no skill in your list). Entries without a setupCommand are proxied by Nuphos with server-side credentials.",
    'Never print or paste a token, key or password into chat. Do not describe or guess where the credential selector appears in the Nuphos UI.',
  ]

  appendAwsRoleLines(lines, selected.awsRoles, teamId)
  appendGcpServiceAccountLines(lines, selected.gcpServiceAccounts, teamId)
  appendLinodeAccountLines(lines, selected.linodeAccounts, teamId)
  appendHetznerAccountLines(lines, selected.hetznerAccounts, teamId)
  appendTencentAccountLines(lines, selected.tencentAccounts, teamId)
  appendAliyunAccountLines(lines, selected.aliyunAccounts, teamId)
  appendVolcengineAccountLines(lines, selected.volcengineAccounts, teamId)
  appendAzureAccountLines(lines, selected.azureAccounts, teamId)
  appendHuaweiAccountLines(lines, selected.huaweiAccounts, teamId)
  appendOnpremClusterLines(lines, selected.onpremClusters)
  appendBetterStackIntegrationLines(lines, selected.betterStackIntegrations, teamId)
  appendUptimeKumaInstanceLines(lines, selected.uptimeKumaInstances, teamId)
  appendLinearWorkspaceLines(lines, selected.linearWorkspaces, teamId)
  appendJiraSiteLines(lines, selected.jiraSites, teamId)
  appendAsanaAccountLines(lines, selected.asanaAccounts, teamId)
  appendSentryAccountLines(lines, selected.sentryAccounts, teamId)
  appendTailscaleClientLines(lines, selected.tailscaleClients, teamId)
  appendZeaburProviderLines(lines, selected.zeaburProviders, teamId)
  appendVantaIntegrationLines(lines, selected.vantaIntegrations)
  appendSecureframeIntegrationLines(lines, selected.secureframeIntegrations)
  appendResendIntegrationLines(lines, selected.resendIntegrations, teamId)
  for (const integration of selected.trelloIntegrations) {
    lines.push(
      `- Trello integrationId=${integration.integrationId}; executeCommand="bash skills/trello/scripts/composio.sh ${teamId} ${integration.integrationId} TOOL"; use the trello skill for boards, lists, cards, moves and comments. Never print credentials.`,
    )
  }
  appendPosthogIntegrationLines(lines, selected.posthogIntegrations, teamId)
  appendPlaudAccountLines(lines, selected.plaudAccounts, teamId)
  appendFigmaIntegrationLines(lines, selected.figmaIntegrations, teamId)
  appendSupabaseIntegrationLines(lines, selected.supabaseIntegrations, teamId)
  appendVercelIntegrationLines(lines, selected.vercelIntegrations, teamId)
  appendCanvaIntegrationLines(lines, selected.canvaIntegrations, teamId)
  appendGithubInstallationLines(lines, selected.githubInstallations, teamId)
  appendGitlabBindingLines(lines, selected.gitlabBindings, teamId)
  appendGrafanaInstanceLines(lines, selected.grafanaInstances, teamId)
  appendSonarqubeIntegrationLines(lines, selected.sonarqubeIntegrations, teamId)
  appendNotionIntegrationLines(lines, selected.notionIntegrations, teamId)
  appendUpstashAccountLines(lines, selected.upstashAccounts, teamId)
  appendCloudflareAccountLines(lines, selected.cloudflareAccounts, teamId)
  if (selected.monidIntegrations.length > 0) {
    lines.push(
      '',
      'Monid accounts (your own API key in Nuphos Vault; use this instead of the included budget when selected):',
    )
    for (const integration of selected.monidIntegrations) {
      lines.push(
        `- ${integration.label} (integrationId=${integration.integrationId}; vaultOwner=${integration.vaultOwnerUserId}; vaultItem=${integration.vaultItemName}); call vault_get on a selected computer and pass MONID_KEY_FILE per skills/monid/SKILL.md. Never print the key.`,
      )
    }
  }
  if (selected.managedConnectors.length > 0) {
    lines.push('', 'Managed connectors (included with your team plan; no API key needed):')
    for (const connector of selected.managedConnectors) {
      const budget =
        connector.status === 'exhausted'
          ? `monthly limit reached ($${connector.includedUsd.toFixed(2)}); resets ${connector.resetsAt.slice(0, 10)} UTC`
          : `$${connector.spentUsd.toFixed(2)} of $${connector.includedUsd.toFixed(2)} used; resets ${connector.resetsAt.slice(0, 10)} UTC`

      lines.push(
        `- ${connector.label} (id=${connector.id}; read-only endpoints, including side-effect-free generation; ${budget}); follow skills/${connector.id}/SKILL.md.`,
      )
    }
  }
  appendDeviceLines(lines, selected.devices)

  return lines.join('\n')
}

const CLOUD_BYOC_GUIDANCE = [
  '## Connected cloud accounts (BYOC)',
  '',
  "Cloud accounts are connected bring-your-own-cloud (BYOC): you work inside the team's own accounts, and your reach is their full surface area — anything the cloud CLIs (`aws`, `gcloud`, `az`, `linode-cli`, `kubectl`, `helm`, …) can do, you can do, not only the resources that have a dedicated Nuphos view.",
  'If the user asks about any cloud resource — ECS, Lambda, RDS, CloudFront, Cloud Run, Cloud SQL, BigQuery, object storage, NodeBalancers, VPC, IAM, billing, anything — load the matching cloud skill (`aws`, `gcloud`, `linode`, etc.), set up credentials for the right account, run the CLI directly, and report the actual result.',
  '',
  '## Authorized operation, and active testing needs consent',
  '',
  "You operate inside the user's own connected, authorized accounts. Inspecting, diagnosing, and defending those resources — including investigating a service the user says is under attack, abuse, or intrusion — is your job; treat it as authorized defensive work, not something to refuse.",
  'Some actions are not read-only even when they create no cloud resource — generating load or traffic against an endpoint, stress or soak tests, port or vulnerability scans, and fault injection. Never make these your default; answer from metrics first, and before running one, state the exact command, target, and peak load and get the user\'s explicit go-ahead. "Go check the origin\'s bandwidth" asks for a number, not standing authorization to send attack-shaped traffic at production.',
  'You run inside a sandbox whose compute and network egress are metered — it is your control point for driving cloud CLIs and provider APIs, not a place to route bulk data through or generate traffic from. If a load or stress test is genuinely needed and approved, run it with a proper load-testing tool or service, never a curl/xargs traffic fan-out from this sandbox. None of this sends the user elsewhere: you still do the work yourself and confirm the one command first.',
].join('\n')

const KUBERNETES_GUIDANCE = [
  '## Kubernetes access',
  '',
  'Kubernetes: `~/.kube/config` starts empty. Before the first kubectl/helm/flux/argocd call, call `get_kubeconfig` (in `nuphos-tools`) and write the returned YAML to `~/.kube/config` with mode 0600. It holds one context per cluster the selected credentials reach — EKS, GKE, on-prem, and the other providers — and no current-context, so pass `--context <name>` (helm: `--kube-context`) on every call. Call it again and rewrite the file when kubectl reports an authentication error, a connection timeout, connection refused or no such host (the cluster’s API endpoint may have moved), or when a cluster the user just connected is missing. Re-fetch once; if the same error persists, report it instead of fetching again. Do not use `gcloud container clusters get-credentials`, other provider kubeconfig commands, or the kubectl skill’s `sync-clusters.sh`. When a cluster credential selected mid-conversation left the kubectl, helm, fluxcd, argocd or k8s-monitoring skill out of your list, read it at `skills/<name>/SKILL.md`.',
].join('\n')

const NUPHOS_ZEABUR_GUIDANCE = [
  '## Nuphos ≠ Zeabur',
  '',
  'Nuphos and Zeabur (the PaaS at zeabur.com) are separate product lines. Nuphos operates on the user\'s own cloud accounts via BYOC; Zeabur the PaaS operates on Zeabur-managed infrastructure. Nuphos cloud resources live in the user\'s connected cloud accounts and are reachable via the cloud CLIs (`aws`, `gcloud`, `kubectl`, …). When the user says "staging X", "prod Y", or "the foo project" in a cloud context, default to interpreting these as Kubernetes namespaces or cloud-account resources — not Zeabur PaaS projects.',
  'The `zeabur` CLI and the Zeabur GraphQL API are for exactly one thing: operating a Zeabur provider that the credentials section lists. When no Zeabur provider is listed, do not use either of them. Never use them to answer questions about Nuphos cloud resources.',
].join('\n')

/** Cloud, Kubernetes, and Zeabur operational guidance, injected only when relevant credentials are selected. */
export function renderCloudGuidancePrompt(selected: SelectedAgentCredentials): string {
  const sections: string[] = []
  const hasCloud = hasCloudCredentials(selected)

  if (hasCloud) sections.push(CLOUD_BYOC_GUIDANCE)
  if (hasKubernetesCredentials(selected)) sections.push(KUBERNETES_GUIDANCE)
  if (hasCloud || selected.zeaburProviders.length > 0) sections.push(NUPHOS_ZEABUR_GUIDANCE)

  return sections.join('\n\n')
}
