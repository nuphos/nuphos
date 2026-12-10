import { Fragment } from 'react'

import { CloudLogo } from '../../CloudLogo'
import { MenuCheckboxItem } from '../../ui/menu'

import { CredentialSectionGroup } from './CredentialSectionGroup'
import { TEAM_SCOPED_PROVIDERS } from '../../../types'

import { OwnAccountLabel } from './OwnAccountLabel'
import { OwnAccountReconnectItems } from './OwnAccountReconnectItems'
import { PersonalIdentityItem } from './PersonalIdentityItem'
import { setPersonalOnly } from './personalIdentity'

import type { CredentialSection, CredentialSelectorControl } from './credentialSections'
import type { useCredentialSections } from './credentialSelectorButtonHooks'
import type { PersonalCredential, PersonalCredentialProvider } from '../../../types'

export function CredentialSelectorSectionList({
  sections,
  value,
  unseen,
  personal,
  ownCredentials,
  onChange,
}: {
  sections: ReturnType<typeof useCredentialSections>
  value: CredentialSelectorControl['value']
  unseen: CredentialSelectorControl['unseen']
  /** The member's Personal Credentials; null hides the identity rows. */
  personal: PersonalCredential[] | null
  /** The member's own Personal Credentials, offered whether or not the team has a binding. */
  ownCredentials: {
    provider: PersonalCredentialProvider
    login: string
    status?: 'connected' | 'reconnect_required'
  }[]
  onChange: CredentialSelectorControl['onChange']
}) {
  // The member's own credential is what the agent may use as itself, binding or not.
  const ownRow = (provider: PersonalCredentialProvider) => {
    const own = personal ? ownCredentials.filter((c) => c.provider === provider) : []

    if (own.length === 0) return null

    return (
      <Fragment key={provider}>
        <MenuCheckboxItem
          checked={(value.personalCredentialIds ?? []).includes(provider)}
          onCheckedChange={(checked) => onChange(setPersonalOnly(value, provider, checked))}
        >
          <span className="flex min-w-0 items-center gap-2">
            <CloudLogo provider={provider} size={14} />
            <OwnAccountLabel provider={provider} accounts={own} />
          </span>
        </MenuCheckboxItem>
        <OwnAccountReconnectItems provider={provider} own={own} personal={personal ?? []} />
      </Fragment>
    )
  }
  const identityRow = (provider: 'github' | 'linear', providerSections: CredentialSection[]) => {
    if (!personal) return null

    if (providerSections.length === 0) return ownRow(provider)

    return (
      <>
        {ownRow(provider)}
        <PersonalIdentityItem
          provider={provider}
          personal={personal}
          value={value}
          onChange={onChange}
        />
      </>
    )
  }

  return (
    <>
      <CredentialSectionGroup
        sections={sections.awsSections}
        selectedIds={value.awsRoleIds}
        newIds={unseen?.awsRoleIds}
        onChangeIds={(ids) => onChange({ ...value, awsRoleIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.gcpSections}
        selectedIds={value.gcpServiceAccountIds}
        newIds={unseen?.gcpServiceAccountIds}
        onChangeIds={(ids) => onChange({ ...value, gcpServiceAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.linodeSections}
        selectedIds={value.linodeAccountIds}
        newIds={unseen?.linodeAccountIds}
        onChangeIds={(ids) => onChange({ ...value, linodeAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.hetznerSections}
        selectedIds={value.hetznerAccountIds}
        newIds={unseen?.hetznerAccountIds}
        onChangeIds={(ids) => onChange({ ...value, hetznerAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.tencentSections}
        selectedIds={value.tencentAccountIds}
        newIds={unseen?.tencentAccountIds}
        onChangeIds={(ids) => onChange({ ...value, tencentAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.aliyunSections}
        selectedIds={value.aliyunAccountIds}
        newIds={unseen?.aliyunAccountIds}
        onChangeIds={(ids) => onChange({ ...value, aliyunAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.volcengineSections}
        selectedIds={value.volcengineAccountIds}
        newIds={unseen?.volcengineAccountIds}
        onChangeIds={(ids) => onChange({ ...value, volcengineAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.huaweiSections}
        selectedIds={value.huaweiAccountIds}
        newIds={unseen?.huaweiAccountIds}
        onChangeIds={(ids) => onChange({ ...value, huaweiAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.azureSections}
        selectedIds={value.azureAccountIds}
        newIds={unseen?.azureAccountIds}
        onChangeIds={(ids) => onChange({ ...value, azureAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.onpremSections}
        selectedIds={value.onpremClusterIds}
        newIds={unseen?.onpremClusterIds}
        onChangeIds={(ids) => onChange({ ...value, onpremClusterIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.vantaSections}
        selectedIds={value.vantaIntegrationIds}
        newIds={unseen?.vantaIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, vantaIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.secureframeSections}
        selectedIds={value.secureframeIntegrationIds}
        newIds={unseen?.secureframeIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, secureframeIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.resendSections}
        selectedIds={value.resendIntegrationIds}
        newIds={unseen?.resendIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, resendIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.trelloSections}
        selectedIds={value.trelloIntegrationIds}
        newIds={unseen?.trelloIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, trelloIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.betterStackSections}
        selectedIds={value.betterStackIntegrationIds}
        newIds={unseen?.betterStackIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, betterStackIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.uptimeKumaSections}
        selectedIds={value.uptimeKumaInstanceIds}
        newIds={unseen?.uptimeKumaInstanceIds}
        onChangeIds={(ids) => onChange({ ...value, uptimeKumaInstanceIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.linearSections}
        selectedIds={value.linearWorkspaceIds}
        newIds={unseen?.linearWorkspaceIds}
        onChangeIds={(ids) => onChange({ ...value, linearWorkspaceIds: ids })}
      />
      {identityRow('linear', sections.linearSections)}
      <CredentialSectionGroup
        sections={sections.jiraSections}
        selectedIds={value.jiraSiteIds}
        newIds={unseen?.jiraSiteIds}
        onChangeIds={(ids) => onChange({ ...value, jiraSiteIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.asanaSections}
        selectedIds={value.asanaAccountIds}
        newIds={unseen?.asanaAccountIds}
        onChangeIds={(ids) => onChange({ ...value, asanaAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.sentrySections}
        selectedIds={value.sentryAccountIds}
        newIds={unseen?.sentryAccountIds}
        onChangeIds={(ids) => onChange({ ...value, sentryAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.posthogSections}
        selectedIds={value.posthogIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, posthogIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.plaudSections}
        selectedIds={value.plaudAccountIds}
        onChangeIds={(ids) => onChange({ ...value, plaudAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.tailscaleSections}
        selectedIds={value.tailscaleClientIds}
        newIds={unseen?.tailscaleClientIds}
        onChangeIds={(ids) => onChange({ ...value, tailscaleClientIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.zeaburSections}
        selectedIds={value.zeaburIds}
        newIds={unseen?.zeaburIds}
        onChangeIds={(ids) => onChange({ ...value, zeaburIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.githubSections}
        selectedIds={value.githubInstallationIds}
        newIds={unseen?.githubInstallationIds}
        onChangeIds={(ids) => onChange({ ...value, githubInstallationIds: ids })}
      />
      {identityRow('github', sections.githubSections)}
      <CredentialSectionGroup
        sections={sections.gitlabSections}
        selectedIds={value.gitlabBindingIds}
        newIds={unseen?.gitlabBindingIds}
        onChangeIds={(ids) => onChange({ ...value, gitlabBindingIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.grafanaSections}
        selectedIds={value.grafanaInstanceIds}
        newIds={unseen?.grafanaInstanceIds}
        onChangeIds={(ids) => onChange({ ...value, grafanaInstanceIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.sonarqubeSections}
        selectedIds={value.sonarqubeIntegrationIds}
        newIds={unseen?.sonarqubeIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, sonarqubeIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.notionSections}
        selectedIds={value.notionIntegrationIds}
        newIds={unseen?.notionIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, notionIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.figmaSections}
        selectedIds={value.figmaIntegrationIds}
        newIds={unseen?.figmaIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, figmaIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.supabaseSections}
        selectedIds={value.supabaseIntegrationIds}
        newIds={unseen?.supabaseIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, supabaseIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.vercelSections}
        selectedIds={value.vercelIntegrationIds}
        newIds={unseen?.vercelIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, vercelIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.canvaSections}
        selectedIds={value.canvaIntegrationIds}
        newIds={unseen?.canvaIntegrationIds}
        onChangeIds={(ids) => onChange({ ...value, canvaIntegrationIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.upstashSections}
        selectedIds={value.upstashAccountIds}
        newIds={unseen?.upstashAccountIds}
        onChangeIds={(ids) => onChange({ ...value, upstashAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.cloudflareSections}
        selectedIds={value.cloudflareAccountIds}
        newIds={unseen?.cloudflareAccountIds}
        onChangeIds={(ids) => onChange({ ...value, cloudflareAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.instaboxSections}
        selectedIds={value.instaboxAccountIds}
        newIds={unseen?.instaboxAccountIds}
        onChangeIds={(ids) => onChange({ ...value, instaboxAccountIds: ids })}
      />
      <CredentialSectionGroup
        sections={sections.mcpServerSections}
        selectedIds={value.mcpServerIds}
        newIds={unseen?.mcpServerIds}
        onChangeIds={(ids) => onChange({ ...value, mcpServerIds: ids })}
      />
      {TEAM_SCOPED_PROVIDERS.map(ownRow)}
    </>
  )
}
