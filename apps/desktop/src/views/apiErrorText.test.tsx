import assert from 'node:assert/strict'

import { afterEach, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { WorkspaceTabState } from '../app/workspaceTabState'
import type { ReactElement } from 'react'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { createRoot } = await import('react-dom/client')
const { openEc2Ssh, openLightsailSsh } = await import('../app/workspace/sshTabOpenAws')
const { openGceSsh } = await import('../app/workspace/sshTabOpenGce')
const { sessionKeyOf } = await import('../app/workspace/store/workspaceState')
const { useWorkspaceClusterEntry } = await import('../app/workspace/useWorkspaceClusterEntry')
const { useWorkspaceRefresh } = await import('../app/workspace/useWorkspaceRefresh')
const { MemoryIngestPartView } = await import('../components/agent/panel/MemoryIngestPartView')
const { PermissionGrantCard } = await import('../components/agent/PermissionGrantCard')
const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
const { BindGithubDialog } = await import('./BindGithubDialog')
const { BindGrafanaDialog } = await import('./BindGrafanaDialog')
const { CloudflareD1DatabaseDetailView } = await import('./cloud/cloudflare-d1-detail')
const { DnsRecordDialog } = await import('./cloud/cloudflare-dns-dialog')
const { EcsServicesView } = await import('./ecs/EcsServicesView')
const { GithubPullRequestView } = await import('./GithubPullRequestView')
const { GithubRepoDetailView } = await import('./GithubRepoDetailView')
const { BindingsList } = await import('./gitlab/GitlabBindingsList')
const { ProjectDetail } = await import('./gitlab/GitlabProjectDetail')
const { RepositoryHomeView } = await import('./RepositoryHomeView')
const { TailscaleDevicesView } = await import('./TailscaleViews')

const MESSAGE = 'Not allowed here'
const wrapped = new Error(
  `Error invoking remote method 'atlas:call': Error: __ATLAS_API_ERROR__{"message":"${MESSAGE}","code":"forbidden"}`,
)
const refuse = () => Promise.reject(wrapped)
const refuseField = (field: string) => () => {
  const refused = JSON.stringify({
    message: 'Invalid input',
    code: 'validation_error',
    details: { formErrors: [], fieldErrors: { [field]: ['Not accepted'] } },
  })

  return Promise.reject(new Error(`__ATLAS_API_ERROR__${refused}`))
}
const noop = () => {
  // Callbacks these tests do not look at.
}
const list = { teamId: 'team', filter: '', refreshKey: 0, onCount: noop }
const repository = {
  installation: {
    id: 'installation',
    installationId: 1,
    accountLogin: 'demo',
    accountType: 'Organization',
    accountId: 1,
    targetType: 'all',
  },
  repo: {
    id: 1,
    name: 'app',
    fullName: 'demo/app',
    private: true,
    defaultBranch: 'main',
    description: null,
    htmlUrl: 'https://github.com/demo/app',
    archived: false,
    visibility: 'private',
    pushedAt: null,
  },
} as const
const text = () => dom.document.body.textContent ?? ''

let unmount = noop

afterEach(() => {
  act(() => unmount())
  dom.document.body.innerHTML = ''
})

/** Mounts what `render` draws; the returned function draws it again after a poll tick or new props. */
function mount(api: Record<string, unknown>) {
  Reflect.set(dom, 'api', api)
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  unmount = () => root.unmount()

  return (view: ReactElement, pollTick = 0) =>
    act(async () => {
      root.render(
        createElement(
          WorkspaceTabContext.Provider,
          { value: { tabId: 'tab', refreshKey: 0, pollTick, isActive: true } },
          view,
        ),
      )
    })
}

async function press(name: string) {
  const button = [...dom.document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === name,
  )

  assert.ok(button, `a ${name} button`)
  await act(async () => button.click())
}

function assertReadable(message = MESSAGE) {
  assert.ok(!text().includes('__ATLAS_API_ERROR__'), text())
  assert.ok(text().includes(message), text())
}

test('GitHub accounts: a list error is readable', async () => {
  const render = mount({ atlasListGithubInstallations: refuse })

  await render(createElement(RepositoryHomeView, { ...list, onConnectGithub: noop }))
  assertReadable()
})

test('GitLab accounts: a list error is readable', async () => {
  const render = mount({ atlasListGitlabBindings: refuse })

  await render(createElement(BindingsList, { ...list, onConnectGitlab: noop, onSelect: noop }))
  assertReadable()
})

for (const [tab, method] of [
  ['prs', 'atlasListGithubPulls'],
  ['actions', 'atlasListGithubActionRuns'],
] as const)
  test(`GitHub repository: a ${tab} list error is readable`, async () => {
    const render = mount({
      atlasListGithubPulls: async () => [],
      atlasListGithubActionRuns: async () => [],
      [method]: refuse,
    })

    await render(
      createElement(GithubRepoDetailView, {
        ...list,
        ...repository,
        tab,
        prState: 'open',
        onSelectPull: noop,
      }),
    )
    assertReadable()
  })

for (const [tab, method] of [
  ['merge-requests', 'atlasListGitlabMergeRequests'],
  ['pipelines', 'atlasListGitlabPipelines'],
] as const)
  test(`GitLab project: a ${tab} list error is readable`, async () => {
    const render = mount({
      atlasListGitlabMergeRequests: async () => [],
      atlasListGitlabPipelines: async () => [],
      [method]: refuse,
    })

    await render(
      createElement(ProjectDetail, {
        ...list,
        binding: {
          id: 'binding',
          hostUrl: 'https://gitlab.example.com',
          accountId: 1,
          username: 'demo',
          displayName: null,
          avatarUrl: null,
          clientId: 'client',
          isDefaultClient: false,
          scope: 'read_api',
          accessTokenExpiresAt: null,
        },
        project: {
          id: 1,
          name: 'app',
          pathWithNamespace: 'demo/app',
          description: null,
          defaultBranch: 'main',
          visibility: 'private',
          webUrl: 'https://gitlab.example.com/demo/app',
          archived: false,
          lastActivityAt: null,
        },
        tab,
        mrState: 'opened',
        onTabChange: noop,
        onMrStateChange: noop,
      }),
    )
    assertReadable()
  })

for (const [name, query, shown] of [
  ['a query error is readable', refuse, MESSAGE],
  ['a refused query names the field', refuseField('sql'), 'Invalid input (sql: Not accepted)'],
] as const)
  test(`Cloudflare D1: ${name}`, async () => {
    const render = mount({
      atlasListCloudflareD1Tables: async () => [],
      atlasQueryCloudflareD1: query,
    })

    await render(
      createElement(CloudflareD1DatabaseDetailView, {
        teamId: 'team',
        accountId: 'account',
        databaseId: 'database',
      }),
    )
    await press('Run')
    assertReadable(shown)
  })

test('Grafana: a refused form names the field', async () => {
  const render = mount({ atlasBindGrafanaInstance: refuseField('name') })

  await render(createElement(BindGrafanaDialog, { teamId: 'team', onClose: noop, onBound: noop }))
  const set = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set
  const inputs = [...dom.document.querySelectorAll('input')]

  await act(async () => {
    for (const [index, value] of ['demo', 'https://grafana.example.com', 'example'].entries()) {
      set?.call(inputs[index], value)
      inputs[index]?.dispatchEvent(new dom.Event('input', { bubbles: true }))
    }
  })
  await press('Bind')
  assertReadable('Invalid input (name: Not accepted)')
})

test('GitHub: a refused install is readable', async () => {
  const render = mount({ atlasStartGithubInstall: refuse })

  await render(
    createElement(BindGithubDialog, { open: true, teamId: 'team', onClose: noop, onBound: noop }),
  )
  await press('Install GitHub App')
  assertReadable()
})

test('GitHub pull request: a load error is readable', async () => {
  const render = mount({ atlasGetGithubPull: refuse })

  await render(
    createElement(GithubPullRequestView, {
      ...list,
      ...repository,
      pullNumber: 1,
      onLoaded: noop,
    }),
  )
  assertReadable()
})

test('ECS: a list error is readable', async () => {
  const render = mount({})

  await render(createElement(EcsServicesView, { ...list, loader: refuse }))
  assertReadable()
})

test('Cloudflare DNS: a refused record names the field', async () => {
  const render = mount({})

  await render(
    createElement(DnsRecordDialog, {
      open: true,
      zoneName: 'example.com',
      record: { id: 'record', type: 'A', name: 'www', content: '192.0.2.1', ttl: 1 } as never,
      onClose: noop,
      onSubmit: refuseField('comment'),
    }),
  )
  await press('Save')
  assertReadable('Invalid input (comment: Not accepted)')
})

test('Permission request: a load error is readable', async () => {
  const render = mount({ atlasGetPermissionGrantProposal: refuse })

  await render(
    createElement(PermissionGrantCard, {
      proposalId: 'proposal',
      teamId: 'team',
      canApprove: true,
    }),
  )
  assertReadable()
})

test('Memory details: a load error is readable', async () => {
  const render = mount({ agentGetMemoryIngestEvent: refuse })

  await render(
    createElement(MemoryIngestPartView, {
      teamId: 'team',
      part: {
        type: 'memory-ingest',
        id: 'part',
        sessionId: 'session',
        kind: 'ok',
        text: 'Memory updated',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    }),
  )
  await press('Memory updated')
  assertReadable()
})

/** The one tab these actions open or change, with the callbacks they change it through. */
function tabHarness(start: object = {}) {
  let tab = { id: 'tab', ...start } as WorkspaceTabState

  return {
    tab: () => tab,
    actions: {
      closedSshTabsRef: { current: new Set<string>() },
      setError: noop,
      openTab: (next: WorkspaceTabState) => {
        tab = next
      },
      updateTab: (_id: string, update: (tab: WorkspaceTabState) => WorkspaceTabState) => {
        tab = update(tab)
      },
    },
  }
}

const target = { teamId: 'team', accountId: 'account', projectId: 'project' }
const instance = {
  name: 'demo',
  instanceId: 'i-demo',
  region: 'us-east-1',
  zone: 'us-east1-b',
  username: 'ubuntu',
  publicIp: '192.0.2.1',
  tags: {},
} as never

for (const [name, method, open] of [
  ['Lightsail', 'atlasStartAwsLightsailSsh', openLightsailSsh],
  ['EC2', 'atlasStartAwsEc2Ssh', openEc2Ssh],
  ['Compute Engine', 'atlasStartGcpComputeSsh', openGceSsh],
] as const)
  test(`${name} terminal: a refused connection is readable`, async () => {
    mount({ [method]: refuse })
    const { tab, actions } = tabHarness()

    await act(async () => open(actions, { ...target, instance }))
    assert.equal(tab().sshTerminal?.status, 'error')
    assert.equal(tab().sshTerminal?.error, MESSAGE)
  })

test('Terminal: a refused reconnect is readable', async () => {
  const render = mount({ atlasStartAwsEc2Ssh: refuse })
  const { tab, actions } = tabHarness({
    scope: { kind: 'aws-account', teamId: 'team', accountId: 'account' },
    active: 'aws.ec2',
    sshTerminal: { instanceName: 'i-demo', region: 'us-east-1', sessionId: null },
  })
  const workspaceStore = {
    getState: () => ({
      sessionId: null,
      buckets: { [sessionKeyOf(null)]: { tabs: [tab()], activeTabId: 'tab' } },
    }),
  }
  let reconnect = noop
  const Pane = () => {
    reconnect = useWorkspaceRefresh({
      ...actions,
      breadcrumb: [],
      scope: null,
      workspaceStore,
    } as never).reloadActiveSsh

    return null
  }

  await render(createElement(Pane))
  await act(async () => reconnect())
  assert.equal(tab().sshTerminal?.error, MESSAGE)
})

for (const [name, enter] of [
  ['opening', true],
  ['restoring', false],
] as const)
  test(`Cluster: a refused connection is readable when ${name} it`, async () => {
    const render = mount({ atlasUseAwsCluster: refuse })
    const scope = {
      kind: 'cluster',
      teamId: 'team',
      parentKind: 'aws-account',
      parentId: 'account',
      clusterName: 'demo',
      provider: 'aws',
      region: 'us-east-1',
    }
    const { tab, actions } = tabHarness({
      scope: enter ? { kind: 'aws-account', teamId: 'team', accountId: 'account' } : scope,
    })
    let open: ((selection: never) => Promise<void>) | undefined
    const tabs = [tab()]
    const Pane = () => {
      open = useWorkspaceClusterEntry({
        ...actions,
        tabs,
        activeTabId: 'tab',
        mountedTabIds: new Set(['tab']),
      } as never).enterCluster

      return null
    }

    await render(createElement(Pane))
    if (enter)
      await act(async () =>
        open?.({
          tabId: 'tab',
          teamId: 'team',
          parentKind: 'aws-account',
          parentId: 'account',
          cluster: { name: 'demo', region: 'us-east-1', provider: 'aws' },
        } as never),
      )
    assert.equal(tab().kubeconfigContextError, MESSAGE)
  })

test('Tailscale: a list error is readable, stays through a poll and clears on success', async () => {
  const waiting: ((rows: unknown[]) => void)[] = []
  let calls = 0
  let count = -1
  const render = mount({
    atlasListTailscaleDevices: () => {
      calls += 1

      return calls === 1 ? refuse() : new Promise((resolve) => waiting.push(resolve))
    },
  })
  const view = createElement(TailscaleDevicesView, {
    ...list,
    clientId: 'client',
    onCount: (n: number) => {
      count = n
    },
  })

  await render(view)
  assertReadable()

  await render(view, 1)
  assert.equal(calls, 2)
  assert.ok(text().includes(MESSAGE), 'while the poll is pending')

  await act(async () =>
    waiting[0]?.([{ id: 'one', name: 'demo-laptop', addresses: [], tags: [], online: true }]),
  )
  assert.ok(!text().includes(MESSAGE), 'after the poll succeeds')
  assert.equal(count, 1)
})

test('Tailscale: another account does not show the last one’s error', async () => {
  const render = mount({
    atlasListTailscaleDevices: (_team: string, clientId: string) =>
      clientId === 'first' ? refuse() : new Promise(noop),
  })

  await render(createElement(TailscaleDevicesView, { ...list, clientId: 'first' }))
  assertReadable()
  await render(createElement(TailscaleDevicesView, { ...list, clientId: 'second' }))
  assert.ok(!text().includes(MESSAGE), text())
})
