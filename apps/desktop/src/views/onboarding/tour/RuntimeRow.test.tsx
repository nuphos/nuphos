import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

type Login = { busy: boolean; retry: boolean }

let login: Login = { busy: false, retry: false }
let started = 0
let rescans = 0
let refreshes = 0
let located = true
const pickedFor: string[] = []
const errors: string[] = []
let deviceId: string | undefined = 'device-here'
const defaultInstances = [
  { id: 'grok@elsewhere', provider: 'grok', local: { deviceId: 'device-elsewhere' } },
  { id: 'grok@here', provider: 'grok', local: { deviceId: 'device-here' } },
]
let instances = defaultInstances
const dialogs: { teamId: string; instanceId: string; onClose: () => void }[] = []

mock.module('../../settings/InstallAgentButton', () => ({
  InstallButton: (props: { short?: boolean; onDone?: () => void }) =>
    createElement(
      'button',
      { onClick: () => props.onDone?.() },
      props.short ? 'Install' : 'Install with name',
    ),
}))

mock.module('../../../api', () => ({
  api: {
    atlasListTeams: async () => [
      { id: 'team-hooli', isOwner: false },
      { id: 'team-pied-piper', isOwner: true },
    ],
    atlasListRuntimeInstances: async () => instances,
    localRuntimeRefresh: async () => {
      refreshes += 1
    },
    localRuntimeLocateAgent: async (provider: string) => {
      pickedFor.push(provider)
      if (!located) throw new Error('not a CLI')

      return true
    },
  },
}))
mock.module('../../../components/ui/toast', () => ({
  toast: { error: (title: string) => errors.push(title) },
}))
mock.module('../../../components/agent/panel/icons', () => ({ AgentProviderIcon: () => null }))
mock.module('../../../hooks/useLocalRuntimeState', () => ({
  useLocalRuntimeState: () => (deviceId ? { deviceId } : null),
}))
mock.module('../../settings/useLocalAgentLogin', () => ({
  useLocalAgentLogin: () => ({
    ...login,
    login: null,
    start: async () => {
      started += 1
    },
    cancel: async () => {},
  }),
}))
mock.module('../../settings/RuntimeLoginDialog', () => ({
  RuntimeLoginDialog: (props: {
    teamId: string
    instance: { id: string }
    onClose: () => void
  }) => {
    dialogs.push({ teamId: props.teamId, instanceId: props.instance.id, onClose: props.onClose })

    return createElement('div', null, 'Runtime sign-in dialog')
  },
}))
mock.module('../setup/LocalAgentsStep', () => ({
  SignInProgress: () => createElement('div', null, 'Waiting for the browser'),
}))
mock.module('../setup/runtimeScan', () => ({
  rescanRuntimes: async () => {
    rescans += 1
  },
}))

const { MissingRuntimeRow, RuntimeRow } = await import('./RuntimeRow')
const { createRoot } = await import('react-dom/client')

type Props = Parameters<typeof RuntimeRow>[0]

async function render(
  props: Props,
  Row: typeof RuntimeRow | typeof MissingRuntimeRow = RuntimeRow,
) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(createElement('ul', null, createElement(Row as typeof RuntimeRow, props))),
  )

  return {
    text: () => container.textContent ?? '',
    button: (label: string) =>
      [...container.querySelectorAll('button')].find(
        (each) => (each as unknown as HTMLElement).textContent === label,
      ) as unknown as HTMLElement | undefined,
    unmount: () => act(() => root.unmount()),
  }
}

test('a ready runtime shows its name, its state and the Ready pill, with no Sign in', async () => {
  const row = await render({ provider: 'claude-code', status: 'ready' })

  try {
    assert.match(row.text(), /Claude Code/)
    assert.match(row.text(), /Signed in and ready to use/)
    assert.match(row.text(), /Ready/)
    assert.equal(row.button('Sign in'), undefined)
  } finally {
    await row.unmount()
  }
})

test('a missing runtime says to install it and offers no Sign in', async () => {
  const row = await render({ provider: 'codex', status: 'missing' })

  try {
    assert.match(row.text(), /Install this runtime to get started/)
    assert.match(row.text(), /Not installed/)
    assert.equal(row.button('Sign in'), undefined)
  } finally {
    await row.unmount()
  }
})

test('Claude Code signed out starts its CLI sign-in from the row', async () => {
  started = 0
  const row = await render({ provider: 'claude-code', status: 'signed-out' })

  try {
    assert.match(row.text(), /Sign in to use your subscription/)
    assert.doesNotMatch(row.text(), /Not signed in/, 'the button stands in for the pill')
    await act(() => row.button('Sign in')?.click())
    assert.equal(started, 1)
  } finally {
    await row.unmount()
  }
})

test('a CLI sign-in under way shows its progress, and a failed one offers Try again', async () => {
  login = { busy: true, retry: false }
  const busy = await render({ provider: 'codex', status: 'signed-out' })

  try {
    assert.match(busy.text(), /Waiting for the browser/)
    assert.equal(busy.button('Sign in'), undefined)
  } finally {
    await busy.unmount()
  }
  login = { busy: false, retry: true }
  const failed = await render({ provider: 'codex', status: 'signed-out' })

  try {
    assert.ok(failed.button('Try again'))
  } finally {
    login = { busy: false, retry: false }
    await failed.unmount()
  }
})

test('another runtime signs in through this computer’s instance in the owned workspace', async () => {
  rescans = 0
  dialogs.length = 0
  const row = await render({ provider: 'grok', status: 'signed-out' })

  try {
    await act(async () => {})
    await act(() => row.button('Sign in')?.click())
    assert.match(row.text(), /Runtime sign-in dialog/)
    assert.deepEqual(
      { teamId: dialogs.at(-1)?.teamId, instanceId: dialogs.at(-1)?.instanceId },
      { teamId: 'team-pied-piper', instanceId: 'grok@here' },
    )
    await act(() => dialogs.at(-1)?.onClose())
    assert.doesNotMatch(row.text(), /Runtime sign-in dialog/)
    assert.equal(rescans, 1, 'closing the dialog looks again for what is signed in')
  } finally {
    await row.unmount()
  }
})

test('before this computer is registered, Sign in says where to go and can try again', async () => {
  deviceId = undefined
  dialogs.length = 0
  const row = await render({ provider: 'grok', status: 'signed-out' })

  try {
    assert.match(row.text(), /Sign in to use your subscription/)
    await act(() => row.button('Sign in')?.click())
    assert.equal(dialogs.length, 0)
    assert.match(row.text(), /Connect or enable a runtime in Settings → Computers\./)
    deviceId = 'device-here'
    await row.unmount()
    const again = await render({ provider: 'grok', status: 'signed-out' })

    try {
      await act(() => again.button('Sign in')?.click())
      assert.equal(
        dialogs.at(-1)?.instanceId,
        'grok@here',
        'once registered, the same button finds it',
      )
    } finally {
      await again.unmount()
    }
  } finally {
    deviceId = 'device-here'
  }
})

test('Sign in finds the instance even when it appears after the row was shown', async () => {
  dialogs.length = 0
  instances = []
  const row = await render({ provider: 'grok', status: 'signed-out' })

  try {
    await act(async () => {})
    await act(() => row.button('Sign in')?.click())
    assert.equal(dialogs.length, 0)
    assert.ok(row.button('Try again'))
    instances = defaultInstances
    await act(() => row.button('Try again')?.click())
    assert.equal(dialogs.at(-1)?.instanceId, 'grok@here')
    assert.doesNotMatch(row.text(), /Settings → Computers/)
  } finally {
    instances = defaultInstances
    await row.unmount()
  }
})

test('a ready runtime keeps the pill, which a row’s own action would replace', async () => {
  const row = await render({ provider: 'codex', status: 'ready' })

  try {
    assert.match(row.text(), /Ready/)
    assert.equal(row.button('Install'), undefined)
  } finally {
    await row.unmount()
  }
})

test('a runtime not installed offers a short Install in place of the Not installed pill', async () => {
  rescans = 0
  const row = await render({ provider: 'codex', status: 'missing' }, MissingRuntimeRow)

  try {
    assert.match(row.text(), /Codex/)
    assert.match(row.text(), /Install this runtime to get started/)
    assert.doesNotMatch(row.text(), /Not installed/, 'the button stands in for the pill')
    assert.ok(row.button('Install'), 'the label drops the name the row already shows')
    assert.equal(row.button('Install with name'), undefined)
    await act(() => row.button('Install')?.click())
    assert.equal(rescans, 1, 'once the installer is done, the computer looks again')
  } finally {
    await row.unmount()
  }
})

test('a runtime whose check gave no answer says so and checks again on request', async () => {
  refreshes = 0
  const row = await render({ provider: 'antigravity', status: 'unknown' })

  try {
    assert.match(row.text(), /Could not tell if it is signed in/)
    assert.ok(row.button('Sign in'), 'a check that never answers must not remove Sign in')
    await act(() => row.button('Check again')?.click())
    assert.equal(refreshes, 1)
  } finally {
    await row.unmount()
  }
})

test('a runtime not installed can be located by hand, and a file that does not run is refused', async () => {
  rescans = 0
  pickedFor.length = 0
  errors.length = 0
  const row = await render({ provider: 'antigravity', status: 'missing' }, MissingRuntimeRow)

  try {
    await act(() => row.button('Locate…')?.click())
    assert.deepEqual(pickedFor, ['antigravity'])
    assert.equal(rescans, 1, 'a kept file is looked for again')
    located = false
    await act(() => row.button('Locate…')?.click())
    assert.deepEqual(errors, ['Could not use that file'])
    assert.equal(rescans, 1)
  } finally {
    located = true
    await row.unmount()
  }
})
