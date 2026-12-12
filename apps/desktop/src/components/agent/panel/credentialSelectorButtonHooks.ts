import { useEffect, useMemo, useState } from 'react'

import { api } from '../../../api'
import { PERSONAL_CREDENTIALS_CHANGED } from '../../../views/settings/personalCredentials'

import {
  buildAliyunCredentialSections,
  buildAwsCredentialSections,
  buildGcpCredentialSections,
  buildHetznerCredentialSections,
  buildHuaweiCredentialSections,
  buildLinodeCredentialSections,
  buildOnpremCredentialSections,
  buildTencentCredentialSections,
  buildVolcengineCredentialSections,
  buildZeaburCredentialSections,
} from './credentialSections'
import {
  buildAsanaCredentialSections,
  buildAzureCredentialSections,
  buildBetterStackCredentialSections,
  buildJiraCredentialSections,
  buildLinearCredentialSections,
  buildResendCredentialSections,
  buildTrelloCredentialSections,
  buildSecureframeCredentialSections,
  buildPlaudCredentialSections,
  buildPosthogCredentialSections,
  buildSentryCredentialSections,
  buildTailscaleCredentialSections,
  buildUptimeKumaCredentialSections,
  buildVantaCredentialSections,
} from './credentialSectionsB'
import {
  buildCloudflareCredentialSections,
  buildInstaboxCredentialSections,
  buildMcpServerCredentialSections,
  buildGithubCredentialSections,
  buildGitlabCredentialSections,
  buildGrafanaCredentialSections,
  buildFigmaCredentialSections,
  buildSupabaseCredentialSections,
  buildVercelCredentialSections,
  buildCanvaCredentialSections,
  buildNotionCredentialSections,
  buildSonarqubeCredentialSections,
  buildUpstashCredentialSections,
} from './credentialSectionsC'

import type { CredentialSelectorControl } from './credentialSections'
import type { PersonalCredential } from '../../../types'

/** The member's Personal Credentials, fetched while `enabled` (the picker is open). */
export function usePersonalCredentials(enabled: boolean): PersonalCredential[] | null {
  const [credentials, setCredentials] = useState<PersonalCredential[] | null>(null)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const refresh = () => {
      api
        .atlasListPersonalCredentials()
        .then((list) => {
          if (alive) setCredentials(list)
        })
        .catch((err: unknown) => console.warn('[agent] failed to load personal credentials', err))
    }

    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener(PERSONAL_CREDENTIALS_CHANGED, refresh)

    return () => {
      alive = false
      window.removeEventListener('focus', refresh)
      window.removeEventListener(PERSONAL_CREDENTIALS_CHANGED, refresh)
    }
  }, [enabled])

  return credentials
}

export function useCredentialSections(options: CredentialSelectorControl['options']) {
  const awsSections = useMemo(
    () => buildAwsCredentialSections(options.awsRoles),
    [options.awsRoles],
  )
  const gcpSections = useMemo(
    () => buildGcpCredentialSections(options.gcpServiceAccounts),
    [options.gcpServiceAccounts],
  )
  const zeaburSections = useMemo(
    () => buildZeaburCredentialSections(options.zeaburProviders),
    [options.zeaburProviders],
  )
  const linodeSections = useMemo(
    () => buildLinodeCredentialSections(options.linodeAccounts),
    [options.linodeAccounts],
  )
  const hetznerSections = useMemo(
    () => buildHetznerCredentialSections(options.hetznerAccounts),
    [options.hetznerAccounts],
  )
  const tencentSections = useMemo(
    () => buildTencentCredentialSections(options.tencentAccounts),
    [options.tencentAccounts],
  )
  const aliyunSections = useMemo(
    () => buildAliyunCredentialSections(options.aliyunAccounts),
    [options.aliyunAccounts],
  )
  const volcengineSections = useMemo(
    () => buildVolcengineCredentialSections(options.volcengineAccounts),
    [options.volcengineAccounts],
  )
  const huaweiSections = useMemo(
    () => buildHuaweiCredentialSections(options.huaweiAccounts),
    [options.huaweiAccounts],
  )
  const azureSections = useMemo(
    () => buildAzureCredentialSections(options.azureAccounts),
    [options.azureAccounts],
  )
  const onpremSections = useMemo(
    () => buildOnpremCredentialSections(options.onpremClusters),
    [options.onpremClusters],
  )
  const vantaSections = useMemo(
    () => buildVantaCredentialSections(options.vantaIntegrations),
    [options.vantaIntegrations],
  )
  const secureframeSections = useMemo(
    () => buildSecureframeCredentialSections(options.secureframeIntegrations),
    [options.secureframeIntegrations],
  )
  const trelloSections = useMemo(
    () => buildTrelloCredentialSections(options.trelloIntegrations),
    [options.trelloIntegrations],
  )
  const resendSections = useMemo(
    () => buildResendCredentialSections(options.resendIntegrations),
    [options.resendIntegrations],
  )
  const betterStackSections = useMemo(
    () => buildBetterStackCredentialSections(options.betterStackIntegrations),
    [options.betterStackIntegrations],
  )
  const uptimeKumaSections = useMemo(
    () => buildUptimeKumaCredentialSections(options.uptimeKumaInstances),
    [options.uptimeKumaInstances],
  )
  const linearSections = useMemo(
    () => buildLinearCredentialSections(options.linearWorkspaces),
    [options.linearWorkspaces],
  )
  const jiraSections = useMemo(
    () => buildJiraCredentialSections(options.jiraSites),
    [options.jiraSites],
  )
  const asanaSections = useMemo(
    () => buildAsanaCredentialSections(options.asanaAccounts),
    [options.asanaAccounts],
  )
  const sentrySections = useMemo(
    () => buildSentryCredentialSections(options.sentryAccounts),
    [options.sentryAccounts],
  )
  const posthogSections = useMemo(
    () => buildPosthogCredentialSections(options.posthogIntegrations),
    [options.posthogIntegrations],
  )
  const plaudSections = useMemo(
    () => buildPlaudCredentialSections(options.plaudAccounts),
    [options.plaudAccounts],
  )
  const tailscaleSections = useMemo(
    () => buildTailscaleCredentialSections(options.tailscaleClients),
    [options.tailscaleClients],
  )
  const githubSections = useMemo(
    () => buildGithubCredentialSections(options.githubInstallations),
    [options.githubInstallations],
  )
  const gitlabSections = useMemo(
    () => buildGitlabCredentialSections(options.gitlabBindings),
    [options.gitlabBindings],
  )
  const grafanaSections = useMemo(
    () => buildGrafanaCredentialSections(options.grafanaInstances),
    [options.grafanaInstances],
  )
  const sonarqubeSections = useMemo(
    () => buildSonarqubeCredentialSections(options.sonarqubeIntegrations),
    [options.sonarqubeIntegrations],
  )
  const notionSections = useMemo(
    () => buildNotionCredentialSections(options.notionIntegrations),
    [options.notionIntegrations],
  )
  const figmaSections = useMemo(
    () => buildFigmaCredentialSections(options.figmaIntegrations),
    [options.figmaIntegrations],
  )
  const supabaseSections = useMemo(
    () => buildSupabaseCredentialSections(options.supabaseIntegrations),
    [options.supabaseIntegrations],
  )
  const vercelSections = useMemo(
    () => buildVercelCredentialSections(options.vercelIntegrations),
    [options.vercelIntegrations],
  )
  const canvaSections = useMemo(
    () => buildCanvaCredentialSections(options.canvaIntegrations),
    [options.canvaIntegrations],
  )
  const upstashSections = useMemo(
    () => buildUpstashCredentialSections(options.upstashAccounts),
    [options.upstashAccounts],
  )
  const cloudflareSections = useMemo(
    () => buildCloudflareCredentialSections(options.cloudflareAccounts),
    [options.cloudflareAccounts],
  )
  const instaboxSections = useMemo(
    () => buildInstaboxCredentialSections(options.instaboxAccounts),
    [options.instaboxAccounts],
  )
  const mcpServerSections = useMemo(
    () => buildMcpServerCredentialSections(options.mcpServers),
    [options.mcpServers],
  )

  return {
    awsSections,
    gcpSections,
    zeaburSections,
    linodeSections,
    hetznerSections,
    tencentSections,
    aliyunSections,
    volcengineSections,
    huaweiSections,
    azureSections,
    onpremSections,
    vantaSections,
    secureframeSections,
    resendSections,
    trelloSections,
    betterStackSections,
    uptimeKumaSections,
    linearSections,
    jiraSections,
    asanaSections,
    sentrySections,
    posthogSections,
    plaudSections,
    tailscaleSections,
    githubSections,
    gitlabSections,
    grafanaSections,
    sonarqubeSections,
    notionSections,
    figmaSections,
    supabaseSections,
    vercelSections,
    canvaSections,
    upstashSections,
    cloudflareSections,
    instaboxSections,
    mcpServerSections,
  }
}
