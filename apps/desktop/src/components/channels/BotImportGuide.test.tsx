import assert from 'node:assert/strict'

import { afterEach, beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

type Status = () => Promise<{ online: boolean }>

// Each status request takes the next scripted answer, and records whether it asked to wake.
let answers: Status[] = []
const asked: { runtimeId: string; wake?: boolean }[] = []

mock.module('../../api', () => ({
  api: {
    atlasGetRuntimeInstanceStatus: (_teamId: string, runtimeId: string, wake?: boolean) => {
      asked.push({ runtimeId, wake })
      const answer = answers.shift()

      return answer ? answer() : new Promise(() => {})
    },
  },
}))
mock.module('../agent/panel/RuntimeSelector', () => ({ RuntimeSelector: () => null }))

const { BotImportGuide } = await import('./BotImportGuide')
const { RUNTIME_INSTANCES_CHANGED } = await import('../../hooks/useRuntimeInstances')

const pausedBox = {
  id: 'local_user_box',
  provider: 'claude-code',
  label: 'Claude Code in E2E Box',
  status: 'active',
  kind: 'local',
  local: {
    online: false,
    deviceLabel: 'E2E Box',
    box: { provider: 'instabox', state: 'paused' },
  },
}
const ready = { id: 'ready', provider: 'claude', label: 'Ready agent', status: 'active' }

const dom = new Window()
let restore: () => void = () => {}
let container: HTMLElement
let render: (selected: unknown, instances: unknown[]) => Promise<void>
let unmount: () => void = () => {}
let refreshed = 0

beforeEach(async () => {
  answers = []
  asked.length = 0
  refreshed = 0
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  restore = () => {
    for (const [key, original] of originals)
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
  }
  dom.addEventListener(RUNTIME_INSTANCES_CHANGED, () => {
    refreshed += 1
  })
  const { createRoot } = await import('react-dom/client')

  container = dom.document.createElement('div') as unknown as HTMLElement
  dom.document.body.append(container as never)
  const root = createRoot(container)

  render = (selected, instances) =>
    act(async () =>
      root.render(
        createElement(BotImportGuide, {
          teamId: 'team',
          busy: false,
          server: 'http://127.0.0.1',
          onSave: () => {},
          onChoose: () => {},
          runtimes: {
            newConversationRuntime: selected,
            runtimeInstances: instances,
            runtimeQuotas: new Map(),
            runtimeInstancesLoading: false,
            runtimeInstancesError: null,
            selectConversationRuntime: () => {},
          } as never,
        }),
      ),
    )
  unmount = () => act(() => root.unmount())
})

afterEach(() => {
  unmount()
  container.remove()
  restore()
})

const text = () => container.textContent ?? ''
const chooseZip = () =>
  [...container.querySelectorAll('button')].find(
    (one) => one.textContent === 'Choose ZIP and preview',
  ) as HTMLButtonElement

test('with only a paused Box, the dialog wakes it and says so', async () => {
  answers = [() => Promise.resolve({ online: true })]
  await render(null, [pausedBox])

  assert.deepEqual(asked[0], { runtimeId: 'local_user_box', wake: true })
  assert.match(text(), /Waking E2E Box\. You can choose the ZIP once it is online\./)
  assert.equal(chooseZip().disabled, true)
  // Online: the runtime list is refreshed, so the picker can take the Box.
  assert.equal(refreshed, 1)

  // The list shows it back and the picker took it: the wait ends and Choose ZIP turns on.
  await render(pausedBox, [{ ...pausedBox, local: { ...pausedBox.local, online: true } }])
  assert.doesNotMatch(text(), /Waking/)
  assert.equal(chooseZip().disabled, false)
})

test('a wake that fails says why and offers Retry', async () => {
  answers = [() => Promise.reject(new Error('Not enough vCPU on your plan to resume it.'))]
  await render(null, [pausedBox])

  assert.match(text(), /E2E Box did not wake up\. Not enough vCPU on your plan to resume it\./)
  const retry = [...container.querySelectorAll('button')].find((one) => one.textContent === 'Retry')

  assert.ok(retry)

  answers = [() => new Promise(() => {})]
  await act(async () => retry.click())
  assert.equal(asked.length, 2)
  assert.match(text(), /Waking E2E Box/)
})

test('with an agent ready, a paused Box is left asleep', async () => {
  await render(ready, [ready, pausedBox])

  assert.equal(asked.length, 0)
  assert.doesNotMatch(text(), /Waking/)
})
