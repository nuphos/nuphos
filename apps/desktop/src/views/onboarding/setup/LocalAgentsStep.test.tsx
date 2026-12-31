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

let rescans = 0
let located = true
const pickedFor: string[] = []
const errors: string[] = []

mock.module('../../../api', () => ({
  api: {
    localRuntimeRefresh: async () => {},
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
mock.module('../../../components/agent/panel/icons', () => ({
  ClaudeIcon: () => null,
  CodexIcon: () => null,
}))
mock.module('../../../hooks/useLocalRuntimeState', () => ({
  useLocalRuntimeState: () => ({ detectionDisabled: true, agents: {} }),
}))
mock.module('../../settings/InstallAgentButton', () => ({
  InstallButton: () => createElement('button', null, 'Install'),
}))
mock.module('../../settings/useAgentDevices', () => ({
  useAgentDevices: () => ({ list: null, error: false, reload: () => {} }),
}))
mock.module('../../settings/useLocalAgentLogin', () => ({ useLocalAgentLogin: () => ({}) }))
mock.module('../../settings/ClaudeSignInCode', () => ({ ClaudeSignInCode: () => null }))
mock.module('./runtimeScan', () => ({
  rescanRuntimes: async () => {
    rescans += 1
  },
  useScannedRuntimes: () => [],
}))

const { LocalAgentSetupCards } = await import('./LocalAgentsStep')
const { createRoot } = await import('react-dom/client')

async function render() {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(createElement(LocalAgentSetupCards)))

  return {
    buttons: (label: string) =>
      [...container.querySelectorAll('button')].filter(
        (each) => (each as unknown as HTMLElement).textContent === label,
      ) as unknown as HTMLElement[],
    unmount: () => act(() => root.unmount()),
  }
}

function reset(locatable: boolean) {
  located = locatable
  rescans = 0
  pickedFor.length = 0
  errors.length = 0
}

test('a missing command can be located from the card, then the cards look again', async () => {
  reset(true)
  const view = await render()

  try {
    const [first] = view.buttons('Locate…')

    assert.equal(view.buttons('Locate…').length, 2)
    await act(async () => first?.click())
    assert.deepEqual(pickedFor, ['claude-code'])
    assert.equal(rescans, 1)
  } finally {
    await view.unmount()
  }
})

test('a file that is not the command shows the error and does not look again', async () => {
  reset(false)
  const view = await render()

  try {
    await act(async () => view.buttons('Locate…')[0]?.click())
    assert.deepEqual(errors, ['Could not use that file'])
    assert.equal(rescans, 0)
  } finally {
    await view.unmount()
  }
})
