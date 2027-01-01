import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useAgentSessionsShared, real as shared } from '@/lib/test/doubles/agent-sessions-shared'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'
import { agentCredentialSelectionSchema } from '@/lib/api/credentials/agent-schemas'
import { emptyConnectorCredentialOptions } from '@/routes/agent/credential-options-connectors'

import {
  CREDENTIAL_LISTERS,
  listSessionCredentials,
  flattenSelectedCredentials,
  partitionCredentials,
} from './credential-listing'

import type { AgentCredentialOptions, AgentCredentialSelection } from '@/routes/agent/types'

function emptyOptions(): AgentCredentialOptions {
  return {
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
    tailscaleClients: [],
    zeaburProviders: [],
    vantaIntegrations: [],
    secureframeIntegrations: [],
    resendIntegrations: [],
    monidIntegrations: [],
    personalCredentials: [],
    devices: [],
    ...emptyConnectorCredentialOptions(),
  }
}

const installOptions = useCredentialOptions({})
const installAccess = useAgentSessionsShared({})

const ID = 'id-1'

function oneOfEach(): AgentCredentialOptions {
  const label = 'L'

  return {
    awsRoles: [{ roleId: ID, accountId: '123456789012', accountAlias: null, roleArn: 'arn' }],
    gcpServiceAccounts: [{ serviceAccountId: ID, projectId: 'p', serviceAccountEmail: 'a@b.c' }],
    linodeAccounts: [{ accountId: ID, label }],
    hetznerAccounts: [{ accountId: ID, label }],
    tencentAccounts: [{ accountId: ID, label, roleArn: 'r' }],
    aliyunAccounts: [{ accountId: ID, label, roleArn: 'r' }],
    volcengineAccounts: [{ accountId: ID, label, roleTrn: 'r' }],
    azureAccounts: [{ accountId: ID, label, subscriptionId: 's' }],
    huaweiAccounts: [{ accountId: ID, label, domainId: 'd', idpId: 'i' }],
    onpremClusters: [{ clusterId: ID, label, contextName: 'onprem/L/cluster' }],
    betterStackIntegrations: [
      { integrationId: ID, label, hasUptimeApiToken: true, hasTelemetryApiToken: false },
    ],
    uptimeKumaInstances: [{ instanceId: ID, label, baseUrl: 'https://k', authType: 'token' }],
    linearWorkspaces: [{ workspaceId: ID, label, workspaceName: 'w' }],
    jiraSites: [{ siteId: ID, label, siteUrl: 'https://j' }],
    asanaAccounts: [{ accountId: ID, label, accountEmail: null }],
    sentryAccounts: [{ accountId: ID, label, userEmail: null }],
    tailscaleClients: [{ clientId: ID, label, oauthClientId: 'o' }],
    zeaburProviders: [{ zeaburId: ID, kind: 'team', name: label }],
    vantaIntegrations: [{ integrationId: ID, label, authType: 'client_credentials' }],
    secureframeIntegrations: [{ integrationId: ID, label, region: 'us' }],
    trelloIntegrations: [{ integrationId: ID, label, username: 'fixture' }],
    resendIntegrations: [{ integrationId: ID, label, permission: 'sending_access' }],
    monidIntegrations: [
      { integrationId: ID, label, vaultOwnerUserId: 'u1', vaultItemName: 'monid-key' },
    ],
    githubInstallations: [{ installationId: ID, accountLogin: 'org', accountType: 'Organization' }],
    gitlabBindings: [{ bindingId: ID, hostUrl: 'https://g', username: 'u' }],
    grafanaInstances: [{ instanceId: ID, name: label, grafanaUrl: 'https://gr' }],
    sonarqubeIntegrations: [{ integrationId: ID, label, baseUrl: 'https://s' }],
    notionIntegrations: [{ integrationId: ID, label, workspaceName: null }],
    upstashAccounts: [{ accountId: ID, label, email: null }],
    posthogIntegrations: [
      {
        integrationId: ID,
        label,
        apiBaseUrl: 'https://us.posthog.com',
        projects: [{ id: 1, name: 'Web' }],
      },
    ],
    plaudAccounts: [{ bindingId: ID, label }],
    figmaIntegrations: [{ integrationId: ID, label, handle: 'fixture' }],
    supabaseIntegrations: [{ integrationId: ID, label, handle: 'fixture' }],
    vercelIntegrations: [{ integrationId: ID, label, handle: 'fixture' }],
    canvaIntegrations: [{ integrationId: ID, label, handle: 'fixture' }],
    cloudflareAccounts: [{ accountId: ID, accountName: label }],
    instaboxAccounts: [{ accountId: ID, label }],
    managedConnectors: [
      {
        id: 'monid',
        label: 'Monid',
        status: 'included',
        includedUsd: 5,
        spentUsd: 0.42,
        heldUsd: 0,
        resetsAt: '2027-01-01T00:00:00.000Z',
      },
    ],
    personalCredentials: [{ id: 'c1', provider: 'github', login: label }],
    devices: [{ deviceId: ID, label, platform: 'darwin', available: true }],
  }
}

const VENDED_CLOUDS = [
  'awsRoleIds',
  'gcpServiceAccountIds',
  'linodeAccountIds',
  'hetznerAccountIds',
  'tencentAccountIds',
  'aliyunAccountIds',
  'volcengineAccountIds',
  'azureAccountIds',
  'huaweiAccountIds',
  'cloudflareAccountIds',
  'posthogIntegrationIds',
  'plaudAccountIds',
]

// teamIdentity picks who GitHub/Linear act as; mcpServerIds attaches a remote MCP
// server to the session; neither is a credential list_credentials can vend.
// Choices about the selection, not credential lists.
const NOT_LISTED = new Set(['teamIdentity', 'mcpServerIds', 'allCredentials', 'allDevices'])
const credentialKeys = Object.keys(agentCredentialSelectionSchema.shape).filter(
  (key) => !NOT_LISTED.has(key),
)
const selectableKeys = [...new Set([...credentialKeys, ...Object.keys(CREDENTIAL_LISTERS)])]

describe('list_credentials coverage', () => {
  test('has a lister for every type the selector API accepts', () => {
    expect(Object.keys(CREDENTIAL_LISTERS)).toEqual(expect.arrayContaining(credentialKeys))
  })

  test.each(selectableKeys)('a selected %s is listed with a way to use it', (key) => {
    const nothingElse = Object.fromEntries(selectableKeys.map((k) => [k, [] as string[]]))
    // A Personal Credential is selected by its provider.
    const id =
      key === 'personalCredentialIds' ? 'github' : key === 'managedConnectorIds' ? 'monid' : ID
    const entries = flattenSelectedCredentials({ ...nothingElse, [key]: [id] }, oneOfEach())

    expect(entries).toHaveLength(1)
    expect(entries[0]?.id).toBe(id)
    expect(Boolean(entries[0]?.credentialPath)).not.toBe(Boolean(entries[0]?.usage))
    if (entries[0]?.hint) expect(entries[0].credentialPath).toBeDefined()
  })

  test.each(VENDED_CLOUDS)('a selected %s account names its skill setup script', (key) => {
    const nothingElse = Object.fromEntries(selectableKeys.map((k) => [k, [] as string[]]))
    const [entry] = flattenSelectedCredentials({ ...nothingElse, [key]: [ID] }, oneOfEach())
    const script = /bash (skills\/[\w-]+\/scripts\/setup-credentials\.sh) \$TEAM /.exec(
      entry?.hint ?? '',
    )?.[1]

    expect(script).toBeDefined()
    expect(existsSync(path.join(getBuiltinSkillsDirectory(), '..', script!))).toBe(true)
  })
})

describe('usage notes', () => {
  test('a selected Personal Credential names the personal setup and its handout', () => {
    const entry = flattenSelectedCredentials(
      { personalCredentialIds: ['github'] },
      oneOfEach(),
    ).find((e) => e.provider === 'personal')

    expect(entry).toMatchObject({
      provider: 'personal',
      id: 'github',
      credentialPath: 'personal-credentials/github/token',
    })
    expect(entry?.hint).toContain('skills/github/scripts/setup-credentials.sh $TEAM personal')
  })

  test('a selected Google Personal Credential names the google-workspace setup', () => {
    const entry = flattenSelectedCredentials(
      { personalCredentialIds: ['google-calendar'] },
      {
        ...oneOfEach(),
        personalCredentials: [{ id: 'c1', provider: 'google-calendar', login: 'me@example.com' }],
      },
    ).find((e) => e.provider === 'personal')

    expect(entry).toMatchObject({
      provider: 'personal',
      id: 'google-calendar',
      label: 'me@example.com (your own Google Calendar)',
      credentialPath: 'personal-credentials/google-calendar/token',
    })
    expect(entry?.hint).toContain(
      'skills/google-workspace/scripts/setup-credentials.sh $TEAM google-calendar',
    )
  })

  test('an unset Personal Credential selection lists every own credential, like a connector', () => {
    const { selected } = partitionCredentials(
      {},
      {
        ...oneOfEach(),
        personalCredentials: [{ id: 'c1', provider: 'gmail', login: 'me@example.com' }],
      },
    )

    expect(selected.filter((e) => e.provider === 'personal').map((e) => e.id)).toEqual(['gmail'])
  })

  test('tell the agent how to use a Huawei account without guessing', () => {
    const [entry] = flattenSelectedCredentials({ huaweiAccountIds: [ID] }, oneOfEach())

    expect(entry).toEqual({
      provider: 'huawei',
      id: ID,
      label: 'L',
      credentialPath: `huawei-accounts/${ID}/credentials`,
      hint: `Use the huawei skill: bash skills/huawei/scripts/setup-credentials.sh $TEAM ${ID} [region] && source ~/.huawei/credentials.env, then call APIs with skills/huawei/scripts/hw-api.py (there is no Huawei CLI); see skills/huawei/SKILL.md.`,
    })
  })

  test('name the PostHog projects and the setup script that loads the key', () => {
    const [entry] = flattenSelectedCredentials({ posthogIntegrationIds: [ID] }, oneOfEach())

    expect(entry).toEqual({
      provider: 'posthog',
      id: ID,
      label: 'L (Web)',
      credentialPath: `posthog-integrations/${ID}/credentials`,
      hint: `Use the posthog skill: bash skills/posthog/scripts/setup-credentials.sh $TEAM ${ID} && source ~/.posthog/nuphos.env; see skills/posthog/SKILL.md.`,
    })
    expect(flattenSelectedCredentials({}, oneOfEach()).map((e) => e.provider)).not.toContain(
      'posthog',
    )
  })

  test('source the exports of scripts that print them', () => {
    const [entry] = flattenSelectedCredentials({ azureAccountIds: [ID] }, oneOfEach())

    expect(entry?.hint).toBe(
      `Use the azure skill: bash skills/azure/scripts/setup-credentials.sh $TEAM ${ID} && source ~/.azure/nuphos.env; see skills/azure/SKILL.md.`,
    )
  })

  test('never embed the user-named cluster context in shell text', () => {
    const options = emptyOptions()
    const contextName = 'onprem/x; rm -rf ~ $(id)/cluster'

    options.onpremClusters = [{ clusterId: 'c1', label: 'x; rm -rf ~ $(id)', contextName }]

    expect(flattenSelectedCredentials({ onpremClusterIds: ['c1'] }, options)).toEqual([
      {
        provider: 'onprem',
        id: 'c1',
        label: 'x; rm -rf ~ $(id)',
        kubeContext: contextName,
        usage:
          'Kubernetes cluster already in ~/.kube/config; select it with the kubeContext value.',
      },
    ])
  })

  test('point skill-backed connectors at their skill', () => {
    const entries = flattenSelectedCredentials(
      {
        githubInstallationIds: [ID],
        gitlabBindingIds: [ID],
        grafanaInstanceIds: [ID],
        sonarqubeIntegrationIds: [ID],
      },
      {
        ...oneOfEach(),
        cloudflareAccounts: [],
        notionIntegrations: [],
        upstashAccounts: [],
        instaboxAccounts: [],
        managedConnectors: [],
        personalCredentials: [],
      },
    )

    expect(entries.map((entry) => [entry.provider, entry.usage])).toEqual([
      [
        'github',
        'No raw value to fetch; use the github skill (skills/github/SKILL.md) with this id.',
      ],
      [
        'gitlab',
        'No raw value to fetch; use the gitlab skill (skills/gitlab/SKILL.md) with this id.',
      ],
      [
        'grafana',
        'No raw value to fetch; use the grafana skill (skills/grafana/SKILL.md) with this id.',
      ],
      [
        'sonarqube',
        'No raw value to fetch; use the sonarqube skill (skills/sonarqube/SKILL.md) with this id.',
      ],
    ])
  })
})

describe('flattenSelectedCredentials', () => {
  test('lists a selected local exec device with local_exec usage', () => {
    const options = emptyOptions()

    options.devices = [
      { deviceId: 'dev-1', label: 'MacBook', platform: 'darwin', available: true },
      { deviceId: 'dev-2', label: 'Asleep', platform: 'darwin', available: false },
    ]

    expect(flattenSelectedCredentials({ deviceIds: ['dev-1', 'dev-2'] }, options)).toEqual([
      {
        provider: 'device',
        id: 'dev-1',
        label: 'MacBook (darwin)',
        usage:
          'Authorized for this conversation; any participant who may reply can request local_exec on device=dev-1. No separate owner confirmation is needed.',
      },
      {
        provider: 'device',
        id: 'dev-2',
        label: 'Asleep (darwin)',
        usage:
          'Selected, but offline or with local exec turned off; local_exec cannot reach it until Nuphos Desktop is open on it with local exec allowed.',
      },
    ])
  })

  test('surfaces a selected Zeabur provider through its session-scoped vending route', () => {
    const options = emptyOptions()

    options.zeaburProviders = [
      { zeaburId: 'provider-1', kind: 'team', name: 'Production' },
      { zeaburId: 'provider-2', kind: 'user', name: 'Personal' },
    ]

    expect(flattenSelectedCredentials({ zeaburIds: ['provider-1'] }, options)).toEqual([
      {
        provider: 'zeabur',
        id: 'provider-1',
        label: 'Production',
        credentialPath: 'zeabur-providers/provider-1/credentials',
      },
    ])
  })

  test('lists every Cloudflare account when the conversation stores no selection', () => {
    const options = emptyOptions()

    options.cloudflareAccounts = [
      { accountId: 'cf-1', accountName: 'Acme' },
      { accountId: 'cf-2', accountName: '' },
    ]

    expect(flattenSelectedCredentials({}, options)).toEqual([
      {
        provider: 'cloudflare',
        id: 'cf-1',
        label: 'Acme',
        credentialPath: 'cloudflare-accounts/cf-1/credentials',
        hint: 'Use the cloudflare skill: bash skills/cloudflare/scripts/setup-credentials.sh $TEAM cf-1; see skills/cloudflare/SKILL.md.',
      },
      {
        provider: 'cloudflare',
        id: 'cf-2',
        label: 'cf-2',
        credentialPath: 'cloudflare-accounts/cf-2/credentials',
        hint: 'Use the cloudflare skill: bash skills/cloudflare/scripts/setup-credentials.sh $TEAM cf-2; see skills/cloudflare/SKILL.md.',
      },
    ])
  })

  test('narrows Cloudflare to the stored selection once one is present', () => {
    const options = emptyOptions()

    options.cloudflareAccounts = [
      { accountId: 'cf-1', accountName: 'Acme' },
      { accountId: 'cf-2', accountName: 'Other' },
    ]

    expect(flattenSelectedCredentials({ cloudflareAccountIds: ['cf-2'] }, options)).toEqual([
      {
        provider: 'cloudflare',
        id: 'cf-2',
        label: 'Other',
        credentialPath: 'cloudflare-accounts/cf-2/credentials',
        hint: 'Use the cloudflare skill: bash skills/cloudflare/scripts/setup-credentials.sh $TEAM cf-2; see skills/cloudflare/SKILL.md.',
      },
    ])
    expect(flattenSelectedCredentials({ cloudflareAccountIds: [] }, options)).toEqual([])
  })

  test('maps selected non-pilot providers and ignores unavailable ids', () => {
    const options = emptyOptions()

    options.tencentAccounts = [
      { accountId: 'tencent-1', label: 'Tencent prod', roleArn: 'qcs::cam::uin/1:roleName/a' },
    ]
    options.linearWorkspaces = [
      { workspaceId: 'linear-1', label: 'Linear prod', workspaceName: 'Nuphos' },
    ]
    options.resendIntegrations = [
      { integrationId: 'resend-1', label: 'Mail', permission: 'sending_access' },
    ]

    expect(
      flattenSelectedCredentials(
        {
          tencentAccountIds: ['tencent-1'],
          linearWorkspaceIds: ['linear-1'],
          resendIntegrationIds: ['missing', 'resend-1'],
        },
        options,
      ),
    ).toEqual([
      {
        provider: 'tencent',
        id: 'tencent-1',
        label: 'Tencent prod',
        credentialPath: 'tencent-accounts/tencent-1/credentials',
        hint: 'Use the tencent skill: bash skills/tencent/scripts/setup-credentials.sh $TEAM tencent-1 [region]; see skills/tencent/SKILL.md.',
      },
      {
        provider: 'linear',
        id: 'linear-1',
        label: 'Linear prod',
        credentialPath: 'linear-workspaces/linear-1/credentials',
        identityPreference: { kind: 'team' },
      },
      {
        provider: 'resend',
        id: 'resend-1',
        label: 'Mail',
        credentialPath: 'resend-integrations/resend-1/credentials',
      },
    ])
  })
})

describe('device listing', () => {
  test('asks to tick only usable devices, and shows a selected offline one as offline', () => {
    const options = emptyOptions()

    options.devices = [
      { deviceId: 'usable', label: 'M1', platform: 'darwin', available: true },
      { deviceId: 'asleep', label: 'M5', platform: 'darwin', available: false },
      { deviceId: 'old', label: 'M1', platform: 'darwin', available: false },
    ]
    const listed = CREDENTIAL_LISTERS.deviceIds(['asleep'], options)

    expect(listed.selected.map((entry) => entry.id)).toEqual(['asleep'])
    expect(listed.unselected.map((entry) => entry.id)).toEqual(['usable'])
  })
})

describe('partitionCredentials', () => {
  test.each(['github', 'linear'] as const)(
    'reports the selected %s personal identity without granting standalone access',
    (provider) => {
      const options = emptyOptions()

      options.personalCredentials = [{ id: 'c1', provider, login: 'octo' }]
      options.githubInstallations = [
        { installationId: ID, accountLogin: 'org', accountType: 'Organization' },
      ]
      options.linearWorkspaces = [{ workspaceId: ID, label: 'Workspace', workspaceName: 'w' }]
      const key = provider === 'github' ? 'githubInstallationIds' : 'linearWorkspaceIds'
      const { selected, unselected } = partitionCredentials(
        { [key]: [ID], personalCredentialIds: [] },
        options,
      )

      expect(selected.find((entry) => entry.provider === provider)?.identityPreference).toEqual({
        kind: 'personal',
        login: 'octo',
      })
      expect(unselected.find((entry) => entry.provider === 'personal')).toMatchObject({
        id: provider,
        selected: false,
        hint: expect.stringContaining('adds no permissions'),
      })
      expect(selected.some((entry) => entry.provider === 'personal')).toBe(false)
    },
  )

  test('keeps team identity and standalone personal access independent', () => {
    const options = oneOfEach()
    const selection: AgentCredentialSelection = {
      githubInstallationIds: [ID],
      teamIdentity: ['github'],
      personalCredentialIds: [],
    }
    const team = partitionCredentials(selection, options)

    expect(team.selected.find((entry) => entry.provider === 'github')?.identityPreference).toEqual({
      kind: 'team',
    })
    expect(team.unselected.some((entry) => entry.provider === 'personal')).toBe(true)

    const standalone = partitionCredentials(
      { ...selection, personalCredentialIds: ['github'] },
      options,
    )

    expect(standalone.selected.find((entry) => entry.provider === 'personal')?.credentialPath).toBe(
      'personal-credentials/github/token',
    )
  })

  test('does not enable personal access through an unselected team binding', () => {
    const { selected, unselected } = partitionCredentials(
      { githubInstallationIds: [], personalCredentialIds: [] },
      oneOfEach(),
    )

    expect(selected.some((entry) => entry.provider === 'personal')).toBe(false)
    expect(unselected.some((entry) => entry.provider === 'personal')).toBe(true)
  })

  test('does not claim a personal identity when none is connected', () => {
    const options = { ...oneOfEach(), personalCredentials: [] }
    const { selected } = partitionCredentials({ githubInstallationIds: [ID] }, options)

    expect(selected.find((entry) => entry.provider === 'github')?.identityPreference).toEqual({
      kind: 'team',
    })
  })

  // `providers ["github"]` is answered by any GitHub access, a team installation too.
  test('an unselected personal credential is requested as its exact pair, not by a tick', () => {
    const options = emptyOptions()

    options.personalCredentials = [{ id: 'c1', provider: 'github', login: 'octo' }]
    const { unselected } = partitionCredentials({ personalCredentialIds: [] }, options)

    expect(unselected[0]?.hint).toContain('credentials [{"provider": "personal", "id": "github"}]')
    expect(unselected[0]?.hint).not.toContain('providers [')
  })

  test('lists usable but unselected credentials with a request hint and no way to fetch them', () => {
    const options = emptyOptions()

    options.gcpServiceAccounts = [
      { serviceAccountId: 'sa-1', projectId: 'p1', serviceAccountEmail: 'a@p1.iam' },
      { serviceAccountId: 'sa-2', projectId: 'p2', serviceAccountEmail: 'b@p2.iam' },
    ]

    const { selected, unselected } = partitionCredentials(
      { gcpServiceAccountIds: ['sa-1'] },
      options,
    )

    expect(selected.map((entry) => entry.id)).toEqual(['sa-1'])
    expect(unselected).toEqual([
      {
        provider: 'gcp',
        id: 'sa-2',
        label: 'p2 (b@p2.iam)',
        selected: false,
        hint: 'Not enabled for this conversation. When the task needs it, call request_user_decision with category "integration" and providers ["gcp"], naming "p2 (b@p2.iam)" in the question. Never ask for it in a free-text question: selecting it answers this one and resumes you.',
      },
    ])
  })

  test('an unset team-wide connector selection leaves nothing unselected', () => {
    const options = emptyOptions()

    options.cloudflareAccounts = [{ accountId: 'cf-1', accountName: 'Acme' }]

    expect(partitionCredentials({}, options).unselected).toEqual([])
    expect(partitionCredentials({ cloudflareAccountIds: [] }, options).unselected).toEqual([
      expect.objectContaining({ provider: 'cloudflare', id: 'cf-1', selected: false }),
    ])
  })
})

test('shared turns list session-authorized computers while keeping provider credentials actor-scoped', async () => {
  installOptions({
    getAgentCredentialOptions: (_teamId, userId) => {
      const options = emptyOptions()

      options.devices = [
        { deviceId: userId + '-device', label: userId, platform: 'darwin', available: true },
      ]
      options.awsRoles = [
        {
          roleId: userId + '-role',
          accountId: '123456789012',
          accountAlias: null,
          roleArn: 'fixture',
        },
      ]

      return Promise.resolve(options)
    },
  })
  installAccess({
    getAgentCredentialAccess: (agent) =>
      Promise.resolve(
        shared.normalizeCredentialAccess({
          deviceIds: [agent.userId + '-device'],
          awsRoleIds: [agent.userId + '-role'],
        }),
      ),
  })
  const listed = await listSessionCredentials(
    { userId: 'teammate', conversationOwnerUserId: 'owner', sessionId: 'shared' },
    'team',
  )

  expect(
    listed.selected.filter((entry) => entry.provider === 'device').map((entry) => entry.id),
  ).toEqual(['owner-device'])
  expect(
    listed.selected.filter((entry) => entry.provider === 'aws').map((entry) => entry.id),
  ).toEqual(['teammate-role'])
  expect(listed.selected.some((entry) => entry.id === 'owner-role')).toBe(false)
  expect(listed.unselected.some((entry) => entry.id === 'teammate-device')).toBe(false)
})
