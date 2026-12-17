import { isManagedConnectorId } from '@/lib/managed-connector-types'
import { PERSONAL_CREDENTIAL_PROVIDERS } from '@/models'

import type { PersonalCredentialProvider } from '@/models'
import type { allCredentialAccessFromOptions } from '@/routes/agent/credential-access'

/** A stored list that is not an array of ids (null, a scalar) reaches nothing. */
function credentialIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
}

/** As `credentialIds`, but absent stays absent: for these connectors it means team-wide reach. */
function optionalCredentialIds(value: unknown): string[] | undefined {
  return value === undefined ? undefined : credentialIds(value)
}

/** The one boundary stored selections pass through: a malformed list fails closed, never wider. */
export function normalizeCredentialAccess(
  access:
    Partial<Record<keyof ReturnType<typeof allCredentialAccessFromOptions>, unknown>> | undefined,
) {
  return {
    awsRoleIds: credentialIds(access?.awsRoleIds),
    gcpServiceAccountIds: credentialIds(access?.gcpServiceAccountIds),
    linodeAccountIds: credentialIds(access?.linodeAccountIds),
    hetznerAccountIds: credentialIds(access?.hetznerAccountIds),
    tencentAccountIds: credentialIds(access?.tencentAccountIds),
    aliyunAccountIds: credentialIds(access?.aliyunAccountIds),
    volcengineAccountIds: credentialIds(access?.volcengineAccountIds),
    azureAccountIds: credentialIds(access?.azureAccountIds),
    huaweiAccountIds: credentialIds(access?.huaweiAccountIds),
    onpremClusterIds: credentialIds(access?.onpremClusterIds),
    betterStackIntegrationIds: credentialIds(access?.betterStackIntegrationIds),
    uptimeKumaInstanceIds: credentialIds(access?.uptimeKumaInstanceIds),
    linearWorkspaceIds: credentialIds(access?.linearWorkspaceIds),
    jiraSiteIds: credentialIds(access?.jiraSiteIds),
    asanaAccountIds: credentialIds(access?.asanaAccountIds),
    sentryAccountIds: credentialIds(access?.sentryAccountIds),
    tailscaleClientIds: credentialIds(access?.tailscaleClientIds),
    zeaburIds: credentialIds(access?.zeaburIds),
    vantaIntegrationIds: credentialIds(access?.vantaIntegrationIds),
    secureframeIntegrationIds: credentialIds(access?.secureframeIntegrationIds),
    resendIntegrationIds: credentialIds(access?.resendIntegrationIds),
    monidIntegrationIds: credentialIds(access?.monidIntegrationIds),
    trelloIntegrationIds: credentialIds(access?.trelloIntegrationIds),
    posthogIntegrationIds: credentialIds(access?.posthogIntegrationIds),
    figmaIntegrationIds: credentialIds(access?.figmaIntegrationIds),
    supabaseIntegrationIds: credentialIds(access?.supabaseIntegrationIds),
    vercelIntegrationIds: credentialIds(access?.vercelIntegrationIds),
    canvaIntegrationIds: credentialIds(access?.canvaIntegrationIds),
    plaudAccountIds: credentialIds(access?.plaudAccountIds),
    // Left undefined when unset rather than defaulted to []: for these
    // connectors an absent selection still means team-wide reach.
    githubInstallationIds: optionalCredentialIds(access?.githubInstallationIds),
    gitlabBindingIds: optionalCredentialIds(access?.gitlabBindingIds),
    grafanaInstanceIds: optionalCredentialIds(access?.grafanaInstanceIds),
    sonarqubeIntegrationIds: optionalCredentialIds(access?.sonarqubeIntegrationIds),
    notionIntegrationIds: optionalCredentialIds(access?.notionIntegrationIds),
    upstashAccountIds: optionalCredentialIds(access?.upstashAccountIds),
    cloudflareAccountIds: optionalCredentialIds(access?.cloudflareAccountIds),
    instaboxAccountIds: optionalCredentialIds(access?.instaboxAccountIds),
    managedConnectorIds: optionalCredentialIds(access?.managedConnectorIds)?.filter(
      isManagedConnectorId,
    ),
    personalCredentialIds: optionalCredentialIds(access?.personalCredentialIds)?.filter(
      (id): id is PersonalCredentialProvider =>
        (PERSONAL_CREDENTIAL_PROVIDERS as readonly string[]).includes(id),
    ),
    deviceIds: credentialIds(access?.deviceIds),
    mcpServerIds: credentialIds(access?.mcpServerIds),
  }
}
