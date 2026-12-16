// Break the pre-existing routes/agent constants ↔ run-pump-helpers init-order
// cycle the composer's imports would otherwise trip (same as the sibling
// preview tests).
import '@/routes/agent'

import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { capabilities } from '@/lib/identity/encryption'
import * as teamEncryption from '@/lib/team-encryption'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'

const TEAM = new ObjectId()
const ACCOUNT = '123456789012'
const ROLE_ID = new ObjectId().toHexString()

let accessState: Record<string, unknown> = {}
let optionsState: Record<string, unknown> = {}

useAgentSessionsShared({
  getAgentCredentialAccess: async () => accessState as never,
})
useCredentialOptions({
  getAgentCredentialOptions: async () => optionsState as never,
})

const encryption = spyOn(teamEncryption, 'teamCapabilities').mockResolvedValue(capabilities())

afterAll(() => {
  encryption.mockRestore()
})

const { buildPreviewSystemPrompt } = await import('./preview-prompt')

beforeEach(() => {
  accessState = { awsRoleIds: [ROLE_ID] }
  optionsState = {
    awsRoles: [{ roleId: ROLE_ID, accountId: ACCOUNT, roleArn: 'arn', alias: null }],
    gcpServiceAccounts: [],
    azureAccounts: [],
    zeaburProviders: [],
  }
})

describe('buildPreviewSystemPrompt conditional cloud guidance', () => {
  test('includes BYOC, Kubernetes, Zeabur, and cloud permission guidance when AWS is selected', async () => {
    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: TEAM.toHexString(),
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('## Connected cloud accounts (BYOC)')
    expect(prompt).toContain('## Authorized operation, and active testing needs consent')
    expect(prompt).toContain('## Kubernetes access')
    expect(prompt).toContain('call `get_kubeconfig`')
    expect(prompt).toContain('## Nuphos ≠ Zeabur')
    expect(prompt).toContain('When no Zeabur provider is listed, do not use either of them.')
    expect(prompt).toContain('## Missing cloud permissions (AWS / GCP / Azure)')
    expect(prompt).toContain('local_exec')
    expect(prompt).toContain('cloud console')
    expect(prompt).not.toContain('propose_permission_grant')
  })

  test('includes only Nuphos ≠ Zeabur when only a Zeabur provider is selected', async () => {
    accessState = { zeaburIds: ['z-1'] }
    optionsState = {
      awsRoles: [],
      gcpServiceAccounts: [],
      azureAccounts: [],
      zeaburProviders: [{ zeaburId: 'z-1', kind: 'team', name: 'Acme' }],
    }

    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: TEAM.toHexString(),
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('## Nuphos ≠ Zeabur')
    expect(prompt).not.toContain('## Connected cloud accounts (BYOC)')
    expect(prompt).not.toContain('## Kubernetes access')
    expect(prompt).not.toContain('## Missing cloud permissions (AWS / GCP / Azure)')
  })

  test('includes BYOC and Kubernetes without cloud IAM permission wall for an on-prem cluster', async () => {
    accessState = { onpremClusterIds: ['c-1'] }
    optionsState = {
      awsRoles: [],
      gcpServiceAccounts: [],
      azureAccounts: [],
      onpremClusters: [{ clusterId: 'c-1', label: 'dc1', contextName: 'onprem/dc1/cluster' }],
    }

    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: TEAM.toHexString(),
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('## Connected cloud accounts (BYOC)')
    expect(prompt).toContain('## Kubernetes access')
    expect(prompt).toContain('call `get_kubeconfig`')
    expect(prompt).toContain('## Nuphos ≠ Zeabur')
    expect(prompt).not.toContain('## Missing cloud permissions (AWS / GCP / Azure)')
    expect(prompt).not.toContain('Missing cloud permissions')
  })

  test('includes BYOC without Kubernetes or cloud IAM permission wall for Hetzner-only sessions', async () => {
    accessState = { hetznerAccountIds: ['h-1'] }
    optionsState = {
      awsRoles: [],
      gcpServiceAccounts: [],
      azureAccounts: [],
      hetznerAccounts: [{ accountId: 'h-1', label: 'Hetzner' }],
    }

    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: TEAM.toHexString(),
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('## Connected cloud accounts (BYOC)')
    expect(prompt).toContain('## Nuphos ≠ Zeabur')
    expect(prompt).not.toContain('## Kubernetes access')
    expect(prompt).not.toContain('call `get_kubeconfig`')
    expect(prompt).not.toContain('## Missing cloud permissions (AWS / GCP / Azure)')
    expect(prompt).not.toContain('Missing cloud permissions')
  })
})
