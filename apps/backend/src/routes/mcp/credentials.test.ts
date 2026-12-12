// Same init-order guard as the sibling preview tests.
import '@/routes/agent'

import { beforeEach, describe, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useIdentity } from '@/lib/test/doubles/identity'
import { emptyConnectorCredentialOptions } from '@/routes/agent/credential-options-connectors'

import type { AgentConversation } from '@/lib/agent/db'
import type { AgentCredentialOptions } from '@/routes/agent/types'

const AZURE = '6a6b1e2f8002d55585a0989b'
const options = {
  awsRoles: [{ roleId: 'aws-1', accountId: '111111111111', accountAlias: null, roleArn: 'arn' }],
  gcpServiceAccounts: [],
  linodeAccounts: [],
  hetznerAccounts: [],
  tencentAccounts: [],
  aliyunAccounts: [],
  volcengineAccounts: [],
  huaweiAccounts: [],
  azureAccounts: [{ accountId: AZURE, label: 'Prod', subscriptionId: 'sub-1' }],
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
  personalCredentials: [{ id: 'c1', provider: 'github', login: 'me' }],
  devices: [{ deviceId: 'mac', label: 'Mac', platform: 'darwin', available: false }],
  ...emptyConnectorCredentialOptions(),
  githubInstallations: [
    { installationId: '123', accountLogin: 'example', accountType: 'Organization' },
  ],
} as AgentCredentialOptions

// The stored conversation. The tool reads a snapshot; the picker can edit the
// stored document before the tool writes.
let stored: { credentialAccess: Record<string, unknown> }
let pickerEditsAfterRead: (() => void) | undefined
const conversation = () =>
  ({
    sessionId: 's1',
    userId: 'u1',
    teamId: 't1',
    credentialAccess: structuredClone(stored.credentialAccess),
  }) as unknown as AgentConversation

useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) as never })
useCredentialOptions({ getAgentCredentialOptions: async () => options })
useAgentDb({
  getConversationBySessionId: async () => {
    const read = conversation()

    pickerEditsAfterRead?.()

    return read
  },
  setConversationCredentialFields: async (_s, _u, _t, fields) => {
    Object.assign(stored.credentialAccess, fields)

    return conversation()
  },
  // The whole-selection write main used: replaces the stored selection with the given one.
  updateConversationCredentialAccess: async (_s, _u, _t, access) => {
    stored.credentialAccess = { ...access }

    return conversation()
  },
})

const { nuphosListCredentials, nuphosUpdateCredentials } = await import('./credentials')

beforeEach(() => {
  stored = {
    credentialAccess: { awsRoleIds: ['aws-1'], azureAccountIds: [AZURE], deviceIds: ['mac'] },
  }
  pickerEditsAfterRead = undefined
})

const run = async () =>
  JSON.stringify(
    await nuphosUpdateCredentials({ team_id: 't1', session_id: 's1' }, { userId: 'u1' } as never),
  )

describe('nuphos_update_credentials', () => {
  test('replaces the categories it can name and keeps devices and the rest', async () => {
    expect(await run()).not.toContain('isError":true')
    expect(stored.credentialAccess).toMatchObject({
      // Named by the tool and omitted: revoked, as documented.
      awsRoleIds: [],
      // Not something the tool can set: left as they were.
      azureAccountIds: [AZURE],
      deviceIds: ['mac'],
    })
  })

  test('a picker edit made between its read and its write survives', async () => {
    pickerEditsAfterRead = () => {
      stored.credentialAccess.deviceIds = ['mac', 'other-mac']
    }

    expect(await run()).not.toContain('isError":true')
    expect(stored.credentialAccess.deviceIds).toEqual(['mac', 'other-mac'])
    expect(stored.credentialAccess.awsRoleIds).toEqual([])
  })

  test('naming credentials turns off All credentials but keeps All computers', async () => {
    Object.assign(stored.credentialAccess, { allCredentials: true, allDevices: true })

    expect(await run()).not.toContain('isError":true')
    expect(stored.credentialAccess.allCredentials).toBe(false)
    expect(stored.credentialAccess.allDevices).toBe(true)
  })

  test('list_credentials shows what All covers now, not the saved lists', async () => {
    stored.credentialAccess = { allCredentials: true, awsRoleIds: [], azureAccountIds: [] }

    const listed = JSON.parse(
      (
        (await nuphosListCredentials({ team_id: 't1', session_id: 's1' }, {
          userId: 'u1',
        } as never)) as { content: { text: string }[] }
      ).content[0]!.text,
    )

    expect(listed.enabled_for_session.aws_role_ids).toEqual(['aws-1'])
  })
})

test('updates GitHub selection and identity through the shared credential resolver', async () => {
  const result = await nuphosUpdateCredentials(
    {
      team_id: 't1',
      session_id: 's1',
      github_installation_ids: ['123', 'unavailable'],
      personal_credential_ids: ['github', 'linear'],
      team_identity: ['github'],
    },
    { userId: 'u1' } as never,
  )

  expect(result.isError).not.toBe(true)
  expect(stored.credentialAccess).toMatchObject({
    githubInstallationIds: ['123'],
    personalCredentialIds: ['github'],
    teamIdentity: ['github'],
  })
  expect(result.structuredContent).toMatchObject({
    enabled_for_session: {
      github_installation_ids: ['123'],
      personal_credential_ids: ['github'],
      team_identity: ['github'],
    },
  })
})

test('the MCP client reads back an empty GitHub allowlist and can reset team identity', async () => {
  const args = { team_id: 't1', session_id: 's1' }
  const ctx = { userId: 'u1' } as never
  const changed = await nuphosUpdateCredentials(
    {
      ...args,
      github_installation_ids: [],
      personal_credential_ids: [],
      team_identity: ['github'],
    },
    ctx,
  )

  expect(changed.isError).not.toBe(true)
  const read = await nuphosListCredentials(args, ctx)

  expect(read.structuredContent).toMatchObject({
    enabled_for_session: { github_installation_ids: [] },
  })
  const preserved = await nuphosUpdateCredentials(args, ctx)

  expect(preserved.structuredContent).toMatchObject({
    enabled_for_session: { team_identity: ['github'] },
  })
  const cleared = await nuphosUpdateCredentials({ ...args, team_identity: [] }, ctx)

  expect(cleared.structuredContent).toMatchObject({ enabled_for_session: { team_identity: [] } })
})

test('omitted GitHub fields preserve the selection and explicit empty lists clear it', async () => {
  Object.assign(stored.credentialAccess, {
    githubInstallationIds: ['123'],
    personalCredentialIds: ['github'],
    teamIdentity: ['github'],
  })
  await run()
  expect(stored.credentialAccess).toMatchObject({
    githubInstallationIds: ['123'],
    personalCredentialIds: ['github'],
    teamIdentity: ['github'],
  })
  await nuphosUpdateCredentials(
    {
      team_id: 't1',
      session_id: 's1',
      github_installation_ids: [],
      personal_credential_ids: [],
      team_identity: [],
    },
    { userId: 'u1' } as never,
  )
  expect(stored.credentialAccess).toMatchObject({
    githubInstallationIds: [],
    personalCredentialIds: [],
    teamIdentity: [],
  })
})

test.each(['github_installation_ids', 'personal_credential_ids', 'team_identity'])(
  'malformed %s is rejected by the existing validator without writing',
  async (field) => {
    const before = structuredClone(stored.credentialAccess)
    const result = await nuphosUpdateCredentials(
      {
        team_id: 't1',
        session_id: 's1',
        [field]: 'not-an-array',
      },
      { userId: 'u1' } as never,
    )

    expect(result.isError).toBe(true)
    expect(stored.credentialAccess).toEqual(before)
  },
)
