import assert from 'node:assert/strict'
import { test } from 'node:test'

import { personalCredentialProviderOf } from '../../../../electron/personal-credential-deeplink.ts'

import { expandAll } from './allSelection.ts'
import { allCredentialAccess } from './credentialAccess.ts'
import { personalRows, setAllPersonal } from './personalIdentity.ts'

import type { AgentCredentialOptions } from '../../../api'

const optionsWithRobinhood = {
  awsRoles: [],
  gcpServiceAccounts: [],
  linodeAccounts: [],
  hetznerAccounts: [],
  tencentAccounts: [],
  aliyunAccounts: [],
  volcengineAccounts: [],
  huaweiAccounts: [],
  azureAccounts: [],
  onpremClusters: [],
  betterStackIntegrations: [],
  uptimeKumaInstances: [],
  linearWorkspaces: [],
  jiraSites: [],
  asanaAccounts: [],
  sentryAccounts: [],
  posthogIntegrations: [],
  plaudAccounts: [],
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
  canvaIntegrations: [],
  upstashAccounts: [],
  cloudflareAccounts: [],
  instaboxAccounts: [],
  devices: [],
  mcpServers: [],
  personalCredentials: [
    { id: 'c1', provider: 'github', login: 'alice', status: 'connected' },
    { id: 'c2', provider: 'robinhood', login: 'trader-demo', status: 'connected' },
  ],
} as unknown as AgentCredentialOptions

test('Robinhood is excluded from All / Select all and preserved when explicitly opted in', () => {
  const all = allCredentialAccess(optionsWithRobinhood)

  assert.deepEqual(all.personalCredentialIds, ['github'])

  const expanded = expandAll(
    { ...all, allCredentials: true, personalCredentialIds: [] },
    optionsWithRobinhood,
  )

  assert.deepEqual(expanded.personalCredentialIds, ['github'])

  const expandedOptIn = expandAll(
    { ...all, allCredentials: true, personalCredentialIds: ['robinhood'] },
    optionsWithRobinhood,
  )

  assert.deepEqual(expandedOptIn.personalCredentialIds, ['github', 'robinhood'])

  const rows = personalRows(optionsWithRobinhood, expanded)

  assert.deepEqual(setAllPersonal(expanded, rows, true).personalCredentialIds, ['github'])
  assert.deepEqual(setAllPersonal(expandedOptIn, rows, false).personalCredentialIds, [])
})

test('deep link parser recognizes robinhood provider', () => {
  assert.equal(
    personalCredentialProviderOf(
      'nuphos://personal-credential?provider=robinhood&state=s1&code=c1',
    ),
    'robinhood',
  )
})
