import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AwsCloudWatchAlarm, AwsS3Bucket, AwsS3Object } from '../types'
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
const { createQueryClient } = await import('../lib/query/client')
const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
const { AgentMemoriesView } = await import('./AgentMemoriesView')
const { AuditLogView } = await import('./AuditLogView')
const { CloudWatchAlarmDetailView } = await import('./cloud/cloudwatch-alarm-detail')
const { S3ObjectPreviewPanel } = await import('./cloud/s3-object-preview')
const { AwsIamPermissionsView } = await import('./iam/AwsIamPermissionsView')
const { CloudflareIamPermissionsView } = await import('./iam/CloudflareIamPermissionsView')
const { GcpIamPermissionsView } = await import('./iam/GcpIamPermissionsView')
const { ObservabilityHomeView } = await import('./ObservabilityHomeView')

const MESSAGE = 'Not allowed here'
const refused = () =>
  Promise.reject(
    new Error(
      `Error invoking remote method 'atlas:read': Error: __ATLAS_API_ERROR__{"message":"${MESSAGE}","code":"forbidden"}`,
    ),
  )
const noop = () => {
  // Callbacks these tests do not look at.
}
const page = { teamId: 'team', refreshKey: 0 }
const alarm = {
  name: 'cpu',
  arn: 'alarm',
  region: 'us-east-1',
  kind: 'metric',
  state: 'OK',
  metricName: 'CPUUtilization',
  dimensions: {},
} as unknown as AwsCloudWatchAlarm
const preview = (key: string) =>
  createElement(S3ObjectPreviewPanel, {
    scope: 'team',
    bucket: { name: 'bucket' } as AwsS3Bucket,
    object: { key, size: 1 } as AwsS3Object,
    onClose: noop,
    onDownload: noop,
    getDownloadUrl: refused,
    getPreview: refused,
  })

let unmount = noop

afterEach(() => {
  act(() => unmount())
  dom.document.body.innerHTML = ''
})

/** The refused read reaches the view on a later tick. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

async function show(view: ReactElement, ...methods: string[]) {
  Reflect.set(dom, 'api', Object.fromEntries(methods.map((method) => [method, refused])))
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  // The app's own client: it does not retry a refusal that carries a code.
  const client = createQueryClient()

  unmount = () => root.unmount()
  await act(async () => {
    root.render(
      createElement(
        WorkspaceTabContext.Provider,
        { value: { tabId: 'tab', refreshKey: 0, pollTick: 0, isActive: true } },
        createElement(QueryClientProvider, { client }, view),
      ),
    )
  })
  await settle()
}

/** Every line on the page that carries the server's message, exactly as shown. */
const shown = () =>
  [...dom.document.querySelectorAll('body *')]
    .filter((element) => element.children.length === 0 && element.textContent.includes(MESSAGE))
    .map((element) => element.textContent)

for (const [name, methods, view] of [
  [
    'AWS role permissions',
    ['atlasGetAwsIamPermissions'],
    createElement(AwsIamPermissionsView, { ...page, accountId: 'account' }),
  ],
  [
    'GCP service account permissions',
    ['atlasGetGcpIamPermissions'],
    createElement(GcpIamPermissionsView, { ...page, projectId: 'project' }),
  ],
  [
    'Cloudflare connection',
    ['atlasGetCloudflareIamPermissions'],
    createElement(CloudflareIamPermissionsView, { ...page, accountId: 'account' }),
  ],
  [
    'Grafana instances',
    ['atlasListGrafanaInstances'],
    createElement(ObservabilityHomeView, { ...page, filter: '', onCount: noop, onPick: noop }),
  ],
  ['S3 image preview', [], preview('photo.png')],
  ['S3 text preview', [], preview('notes.txt')],
  ['audit log tasks', ['agentListJournalConversations'], createElement(AuditLogView, page)],
] as const)
  test(`${name}: a refused read shows only the message from the server`, async () => {
    await show(view, ...methods)
    assert.deepEqual(shown(), [MESSAGE])
  })

test('audit log events: a refused read shows only the message from the server', async () => {
  await show(createElement(AuditLogView, page), 'agentListJournalEvents')
  const tab = [...dom.document.querySelectorAll('button')].find(
    (button) => button.textContent === 'All events',
  )

  act(() => tab?.click())
  await settle()
  assert.deepEqual(shown(), [MESSAGE])
})

test('memories: a refused read shows only the message from the server', async () => {
  await show(
    createElement(AgentMemoriesView, { ...page, filter: '' }),
    'agentListMemories',
    'agentGetMemoryScorecard',
  )
  assert.deepEqual(shown(), [`Failed to load memories: ${MESSAGE}`])
})

test('CloudWatch alarm: refused metric and history reads show only the message', async () => {
  await show(
    createElement(CloudWatchAlarmDetailView, {
      scope: 'team',
      alarm,
      metricDataLoader: refused,
      historyLoader: refused,
      onCount: noop,
      refreshKey: 0,
    }),
  )
  assert.deepEqual(shown(), [MESSAGE, MESSAGE])
})
