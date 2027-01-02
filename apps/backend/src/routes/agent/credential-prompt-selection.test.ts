import { describe, expect, test } from 'bun:test'

import { renderCloudGuidancePrompt } from './credential-prompt'
import {
  hasCloudCredentials,
  hasCloudIamCredentials,
  hasKubernetesCredentials,
  selectAgentCredentials,
} from './credential-prompt-selection'

import type { AgentCredentialOptions } from './types'

describe('selectAgentCredentials devices', () => {
  test('offers the model only the selected devices that are usable now', () => {
    const options = {
      devices: [
        { deviceId: 'm1', label: 'M1', platform: 'darwin', available: true },
        { deviceId: 'm5', label: 'M5', platform: 'darwin', available: false },
        { deviceId: 'pc', label: 'PC', platform: 'win32', available: true },
      ],
    } as AgentCredentialOptions

    expect(
      selectAgentCredentials({ deviceIds: ['m1', 'm5'] } as never, options).devices.map(
        (device) => device.deviceId,
      ),
    ).toEqual(['m1'])
  })
})

describe('conditional cloud, and Kubernetes guidance predicates', () => {
  const cases = [
    {
      name: 'AWS role enables BYOC, Kubernetes, and cloud IAM',
      access: { awsRoleIds: ['r1'] },
      options: { awsRoles: [{ roleId: 'r1', accountId: '1', roleArn: 'arn' }] },
      cloud: true,
      k8s: true,
      iam: true,
    },
    {
      name: 'on-prem cluster enables BYOC, Kubernetes without cloud IAM',
      access: { onpremClusterIds: ['c1'] },
      options: { onpremClusters: [{ clusterId: 'c1', label: 'dc1', contextName: 'onprem/dc1' }] },
      cloud: true,
      k8s: true,
      iam: false,
    },
    {
      name: 'Linode enables BYOC, Kubernetes without cloud IAM',
      access: { linodeAccountIds: ['l1'] },
      options: { linodeAccounts: [{ accountId: 'l1', label: 'linode' }] },
      cloud: true,
      k8s: true,
      iam: false,
    },
    {
      name: 'Hetzner enables BYOC without Kubernetes or cloud IAM',
      access: { hetznerAccountIds: ['h1'] },
      options: { hetznerAccounts: [{ accountId: 'h1', label: 'hetzner' }] },
      cloud: true,
      k8s: false,
      iam: false,
    },
    {
      name: 'Cloudflare enables BYOC without Kubernetes or cloud IAM',
      access: { cloudflareAccountIds: ['cf1'] },
      options: { cloudflareAccounts: [{ accountId: 'cf1', accountName: 'cf' }] },
      cloud: true,
      k8s: false,
      iam: false,
    },
    {
      name: 'Huawei enables BYOC without get_kubeconfig or cloud IAM',
      access: { huaweiAccountIds: ['hw1'] },
      options: { huaweiAccounts: [{ accountId: 'hw1', label: 'hw' }] },
      cloud: true,
      k8s: false,
      iam: false,
    },
    {
      name: 'Linear-only enables no cloud, Kubernetes, or cloud IAM guidance',
      access: { linearWorkspaceIds: ['w1'] },
      options: { linearWorkspaces: [{ workspaceId: 'w1', label: 'Acme', workspaceName: 'Acme' }] },
      cloud: false,
      k8s: false,
      iam: false,
    },
  ]

  test.each(cases)('$name', (row) => {
    const selected = selectAgentCredentials(row.access as never, row.options as never)
    const guidance = renderCloudGuidancePrompt(selected)

    expect(hasCloudCredentials(selected)).toBe(row.cloud)
    expect(hasKubernetesCredentials(selected)).toBe(row.k8s)
    expect(hasCloudIamCredentials(selected)).toBe(row.iam)
    expect(guidance.includes('## Connected cloud accounts (BYOC)')).toBe(row.cloud)
    expect(guidance.includes('## Kubernetes access')).toBe(row.k8s)
    expect(guidance).not.toContain('Missing cloud permissions')
    // Cluster skills stay unlisted until a cluster credential is selected, so a
    // mid-conversation selection needs their paths (#7515).
    expect(guidance.includes('`skills/<name>/SKILL.md`')).toBe(row.k8s)
  })
})
