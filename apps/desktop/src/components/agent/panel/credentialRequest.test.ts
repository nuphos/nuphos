import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { allCredentialAccess, normalizeCredentialAccess } from './credentialAccess.ts'
import {
  includeBoundOnpremCredential,
  newConversationCredentialAccessForRequest,
} from './credentialRequest.ts'

import type { AgentCredentialOptions, AgentCredentialSelection } from '../../../api'

const emptyAccess: AgentCredentialSelection = {
  awsRoleIds: [],
  gcpServiceAccountIds: [],
  linodeAccountIds: [],
  hetznerAccountIds: [],
  tencentAccountIds: [],
  aliyunAccountIds: [],
  volcengineAccountIds: [],
  huaweiAccountIds: [],
  azureAccountIds: [],
  onpremClusterIds: [],
  betterStackIntegrationIds: [],
  uptimeKumaInstanceIds: [],
  linearWorkspaceIds: [],
  jiraSiteIds: [],
  asanaAccountIds: [],
  sentryAccountIds: [],
  posthogIntegrationIds: [],
  tailscaleClientIds: [],
  zeaburIds: [],
  vantaIntegrationIds: [],
  secureframeIntegrationIds: [],
  resendIntegrationIds: [],
  trelloIntegrationIds: [],
  githubInstallationIds: [],
  gitlabBindingIds: [],
  grafanaInstanceIds: [],
  sonarqubeIntegrationIds: [],
  notionIntegrationIds: [],
  figmaIntegrationIds: [],
  supabaseIntegrationIds: [],
  vercelIntegrationIds: [],
  upstashAccountIds: [],
  teableAccountIds: [],
  cloudflareAccountIds: [],
}

const cluster = {
  clusterId: '66b11a4bd267393baaa11111',
  label: 'acme-dc1',
  contextName: 'onprem/acme-dc1/cluster',
}

const options: AgentCredentialOptions = {
  awsRoles: [],
  gcpServiceAccounts: [],
  linodeAccounts: [],
  hetznerAccounts: [],
  tencentAccounts: [],
  aliyunAccounts: [],
  volcengineAccounts: [],
  huaweiAccounts: [],
  azureAccounts: [],
  onpremClusters: [cluster],
  betterStackIntegrations: [],
  uptimeKumaInstances: [],
  linearWorkspaces: [],
  jiraSites: [],
  asanaAccounts: [],
  sentryAccounts: [],
  posthogIntegrations: [],
  tailscaleClients: [],
  zeaburProviders: [],
  vantaIntegrations: [],
  secureframeIntegrations: [],
  resendIntegrations: [],
  trelloIntegrations: [],
  githubInstallations: [],
  gitlabBindings: [],
  grafanaInstances: [],
  sonarqubeIntegrations: [],
  notionIntegrations: [],
  figmaIntegrations: [],
  supabaseIntegrations: [],
  vercelIntegrations: [],
  upstashAccounts: [],
  teableAccounts: [],
  cloudflareAccounts: [],
}

describe('newConversationCredentialAccessForRequest', () => {
  test('keeps an unresolved empty selection explicit instead of granting every option', () => {
    assert.equal(newConversationCredentialAccessForRequest(emptyAccess), emptyAccess)
  })
})

describe('Teable credential access', () => {
  test('all-access selects every bound Teable account', () => {
    const withTeable = {
      ...options,
      teableAccounts: [{ accountId: 'tb1', label: 'Acme', baseUrl: null }],
    }

    assert.deepEqual(allCredentialAccess(withTeable).teableAccountIds, ['tb1'])
  })

  test('normalizing an older selection defaults Teable ids to empty', () => {
    assert.deepEqual(normalizeCredentialAccess(undefined).teableAccountIds, [])
  })
})

describe('includeBoundOnpremCredential', () => {
  test('selects the on-prem cluster bound to the Kubernetes workspace', () => {
    assert.deepEqual(
      includeBoundOnpremCredential(emptyAccess, options, cluster.contextName).onpremClusterIds,
      [cluster.clusterId],
    )
  })

  test('does not grant a context absent from permission-filtered options', () => {
    assert.equal(
      includeBoundOnpremCredential(emptyAccess, options, 'onprem/other/cluster'),
      emptyAccess,
    )
  })
})
