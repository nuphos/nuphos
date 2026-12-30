import assert from 'node:assert/strict'

import { afterEach, mock, onTestFinished, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ComponentType, ReactElement } from 'react'

// Monaco does not run here. This editor changes the manifest on a click.
const editor = (props: { value: string; onChange?: (value: string) => void }) =>
  createElement('button', { onClick: () => props.onChange?.(`${props.value}# x\n`) }, 'Edit text')

mock.module('../components/YamlEditor', () => ({ YamlEditor: editor, JsonEditor: editor }))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
// The window only dispatches its own events, not the runtime's.
browser.Event = dom.Event
browser.CustomEvent = dom.CustomEvent
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { createRoot } = await import('react-dom/client')
const { KubeContextContext } = await import('../hooks/useKubeContext')
const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
const { ConfigMapsView } = await import('./ConfigMapsView')
const { DaemonSetsView } = await import('./DaemonSetsView')
const { DeploymentsView } = await import('./DeploymentsView')
const { EndpointSlicesView } = await import('./EndpointSlicesView')
const { EventsView } = await import('./EventsView')
const { IngressesView } = await import('./IngressesView')
const { JobsView } = await import('./JobsView')
const { NodesView } = await import('./NodesView')
const { PodsView } = await import('./PodsView')
const { ReplicaSetsView } = await import('./ReplicaSetsView')
const { SecretsView } = await import('./SecretsView')
const { ServicesView } = await import('./ServicesView')
const { StatefulSetsView } = await import('./StatefulSetsView')
const { StorageClassesView } = await import('./StorageClassesView')
const { CustomResourcesView } = await import('./k8s-resources/custom')
const { ClusterTable, NamespacedTable } = await import('./k8s-resources/tables')
const { ClusterOverview } = await import('./ClusterOverview')
const { ScaleDeploymentDialog } = await import('./DeploymentsViewDialogs')
const { TriggerCronJobDialog } = await import('./k8s-resources/TriggerCronJobDialog')
const { PortForwardDialog } = await import('./PortForwardDialog')
const { CronJobOverview } = await import('./detail/cronjob-overview')
const { DeploymentEnvTab } = await import('./detail/env-tab')
const { EventsTab } = await import('./detail/events-tab')
const { GenericOverview } = await import('./detail/generic-overview')
const { KeyEditorDialog } = await import('./detail/key-editor-dialog')
const { PodOverview } = await import('./detail/pod-overview')
const { PvOverview } = await import('./detail/storage-overview')
const { WorkloadOverview } = await import('./detail/workload-overview')
const { WorkloadPodsTab } = await import('./detail/workload-pods-tab')
const { YamlTab } = await import('./detail/yaml-tab')

const MESSAGE = 'Not allowed here'
const wrapped = () => new Error(`Error invoking remote method 'atlas:call': Error: ${MESSAGE}`)
const refuse = () => Promise.reject(wrapped())
const noop = () => {
  // Callbacks these tests do not look at.
}
const text = () => dom.document.body.textContent ?? ''

let unmount = noop

afterEach(() => {
  act(() => unmount())
  dom.document.body.innerHTML = ''
})

/** Every bridge call is refused unless a test answers it. */
async function mount(view: ReactElement, answers: Record<string, unknown> = {}) {
  Reflect.set(
    dom,
    'api',
    new Proxy(answers, {
      get: (target, name: string) => target[name] ?? (name.startsWith('on') ? () => noop : refuse),
    }),
  )
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  unmount = () => root.unmount()
  await act(async () => {
    root.render(
      createElement(
        KubeContextContext.Provider,
        { value: 'demo' },
        createElement(
          WorkspaceTabContext.Provider,
          { value: { tabId: 'tab', refreshKey: 0, pollTick: 0, isActive: true } },
          view,
        ),
      ),
    )
  })
}

async function press(name: string) {
  const button = [...dom.document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === name,
  )

  assert.ok(button, `a ${name} button in: ${text()}`)
  await act(async () => button.click())
}

function assertReadable(shown = MESSAGE) {
  assert.ok(!text().includes('Error invoking remote method'), text())
  assert.ok(text().includes(shown), text())
}

const list = { namespace: 'shop', filter: '', refreshKey: 0, onSelect: noop, onCount: noop }

for (const [name, view] of Object.entries({
  ConfigMapsView,
  DaemonSetsView,
  DeploymentsView,
  EndpointSlicesView,
  EventsView,
  IngressesView,
  JobsView,
  NodesView,
  PodsView,
  ReplicaSetsView,
  SecretsView,
  ServicesView,
  StatefulSetsView,
  StorageClassesView,
  CustomResourcesView,
}))
  test(`${name}: a load error is readable`, async () => {
    await mount(createElement(view as ComponentType<typeof list>, list))
    assertReadable()
  })

for (const [name, view] of Object.entries({ ClusterTable, NamespacedTable }))
  test(`${name}: a load error is readable`, async () => {
    await mount(
      createElement(view as ComponentType<Record<string, unknown>>, {
        ...list,
        loader: refuse,
        storageKey: name,
        columns: [],
      }),
    )
    assertReadable()
  })

const target = { kind: 'Deployment', namespace: 'shop', name: 'web' } as const
const named = { namespace: 'shop', name: 'web', refreshKey: 0 }

for (const [name, view] of [
  ['events tab', createElement(EventsTab, { target, refreshKey: 0 })],
  ['workload overview', createElement(WorkloadOverview, { target, refreshKey: 0 })],
  [
    'generic overview',
    createElement(GenericOverview, {
      target: { kind: 'ServiceAccount', namespace: 'shop', name: 'web' },
      refreshKey: 0,
    }),
  ],
  [
    'workload pods tab',
    createElement(WorkloadPodsTab, { kind: 'Deployment', namespace: 'shop', name: 'web' }),
  ],
  [
    'resource document overview',
    createElement(PvOverview, {
      target: { kind: 'PersistentVolume', namespace: null, name: 'data' },
      refreshKey: 0,
    }),
  ],
  ['pod overview', createElement(PodOverview, named)],
  ['YAML tab load', createElement(YamlTab, { target, refreshKey: 0 })],
  ['CronJob overview', createElement(CronJobOverview, named)],
  ['cluster overview', createElement(ClusterOverview, { refreshKey: 0 })],
  ['env tab load', createElement(DeploymentEnvTab, { namespace: 'shop', name: 'load' })],
] as const)
  test(`${name}: a load error is readable`, async () => {
    await mount(view)
    assertReadable()
  })

test('env tab: a failure to load ConfigMap and Secret choices is readable', async () => {
  await mount(createElement(DeploymentEnvTab, { namespace: 'shop', name: 'choices' }), {
    getDeploymentEnv: async () => ({
      containers: [{ name: 'web', type: 'container', env: [], envFrom: [] }],
    }),
  })
  assertReadable(`Could not load ConfigMap/Secret choices: ${MESSAGE}`)
})

test('env tab: a refused save is readable', async () => {
  // The table only draws rows that fit, and happy-dom lays nothing out.
  const proto = dom.HTMLElement.prototype
  const offsetHeight = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')

  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => 600 })

  onTestFinished(() => {
    if (offsetHeight) Object.defineProperty(proto, 'offsetHeight', offsetHeight)
    else Reflect.deleteProperty(proto, 'offsetHeight')
  })

  await mount(createElement(DeploymentEnvTab, { namespace: 'shop', name: 'save' }), {
    getDeploymentEnv: async () => ({
      containers: [
        {
          name: 'web',
          type: 'container',
          env: [{ name: 'COLOR', value: 'blue', source: 'value' }],
          envFrom: [],
        },
      ],
    }),
    listConfigMaps: async () => [],
    listSecrets: async () => [],
  })
  const remove = dom.document.querySelector('button[title="Remove"]')

  assert.ok(remove, `a Remove button in: ${text()}`)
  await act(async () => (remove as unknown as HTMLButtonElement).click())
  await press('Save')
  assertReadable()
})

test('YAML tab: a refused apply is readable', async () => {
  await mount(createElement(YamlTab, { target, refreshKey: 0 }), {
    getResourceYaml: async () =>
      'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  namespace: shop\n',
  })
  // Apply stays disabled until the manifest differs from the loaded one.
  await press('Edit text')
  await press('Apply')
  assertReadable()
})

test('key editor: a refused save reports a readable message', async () => {
  const errors: string[] = []

  await mount(
    createElement(KeyEditorDialog, {
      draft: { title: 'Add key', key: 'COLOR', value: 'blue', submitLabel: 'Add' },
      valueLabel: 'Value',
      onClose: noop,
      onSubmit: refuse,
      onError: (message: string) => errors.push(message),
    }),
  )
  await press('Add')
  assert.deepEqual(errors, [MESSAGE])
})

test('scale dialog: a refused scale is readable', async () => {
  await mount(
    createElement(ScaleDeploymentDialog, {
      target: {
        context: 'demo',
        deployment: { namespace: 'shop', name: 'web', ready: '1/1' },
      },
      onClose: noop,
    } as never),
  )
  await press('Scale')
  assertReadable()
})

const cronJob = { context: 'demo', cronJob: { namespace: 'shop', name: 'report' } }

test('trigger CronJob dialog: a load error is readable', async () => {
  await mount(createElement(TriggerCronJobDialog, { target: cronJob, onClose: noop } as never))
  assertReadable()
})

test('trigger CronJob dialog: a refused trigger is readable', async () => {
  await mount(createElement(TriggerCronJobDialog, { target: cronJob, onClose: noop } as never), {
    getCronJobTriggerInfo: async () => ({ containers: [], suggestedName: 'report-manual' }),
  })
  await press('Trigger')
  assertReadable()
})

const forward = createElement(PortForwardDialog, {
  open: true,
  context: 'demo',
  target: { kind: 'Pod', namespace: 'shop', name: 'web', ports: [{ port: 8080 }] },
  onClose: noop,
} as never)

test('port forward dialog: a refused start is readable', async () => {
  await mount(forward)
  await press('Start forwarding')
  assertReadable()
})

test('port forward dialog: a refused stop is readable', async () => {
  await mount(forward, {
    k8sStartPortForward: async () => ({ id: 'one', localPort: 18080, remotePort: 8080 }),
  })
  await press('Start forwarding')
  await press('Stop')
  assertReadable()
})
