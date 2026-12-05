import assert from 'node:assert/strict'

import { afterEach, beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

type Status = () => Promise<{ online: boolean }>

// What the dialog asked for, in order; each status request takes the next scripted answer.
const calls: string[] = []
let answers: Status[] = []
let picked: Uint8Array | null = new Uint8Array([1])
let finishPick: (() => void) | null = null

mock.module('../../api', () => ({
  api: {
    atlasGetRuntimeInstanceStatus: (_teamId: string, runtimeId: string, wake?: boolean) => {
      calls.push(`status ${runtimeId}${wake ? ' wake' : ''}`)
      const answer = answers.shift()

      return answer ? answer() : new Promise(() => {})
    },
    agentPickBotImport: () => {
      calls.push('pick')

      return new Promise((resolve) => {
        finishPick = () => resolve(picked)
      })
    },
    agentPreviewBotImport: (target: { runtimeId: string }) => {
      calls.push(`preview ${target.runtimeId}`)

      return new Promise(() => {})
    },
  },
}))
mock.module('../agent/panel/RuntimeSelector', () => ({ RuntimeSelector: () => null }))
mock.module('../Modal', () => ({
  Modal: ({ children }: { children: unknown }) => children,
}))

const pausedBox = {
  id: 'local_user_box',
  provider: 'claude-code',
  label: 'Claude Code in E2E Box',
  status: 'active',
  kind: 'local',
  local: { online: false, deviceLabel: 'E2E Box', box: { provider: 'instabox' } },
}
const ready = { id: 'ready', provider: 'claude', label: 'Ready agent', status: 'active' }
let selected: unknown = pausedBox

mock.module('../agent/panel/useNewConversationRuntime', () => ({
  useNewConversationRuntime: () => ({
    newConversationRuntime: selected,
    runtimeInstances: [pausedBox, ready],
    runtimeQuotas: new Map(),
    runtimeInstancesLoading: false,
    runtimeInstancesError: null,
    selectConversationRuntime: () => {},
  }),
}))

const { BotImportDialog } = await import('./BotImportDialog')

const dom = new Window()
let restore: () => void = () => {}
let container: HTMLElement
let render: () => Promise<void>
let unmount: () => void = () => {}

beforeEach(async () => {
  calls.length = 0
  answers = []
  picked = new Uint8Array([1])
  finishPick = null
  selected = pausedBox
  const values = {
    window: Object.assign(dom, { api: { apiUrlSync: () => 'http://127.0.0.1:1' } }),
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
  const { createRoot } = await import('react-dom/client')

  container = dom.document.createElement('div') as unknown as HTMLElement
  dom.document.body.append(container as never)
  const root = createRoot(container)

  render = () =>
    act(async () =>
      root.render(
        createElement(BotImportDialog, { teamId: 'team', onClose: () => {}, onOpen: () => {} }),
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
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((one) => one.textContent === label) as
    HTMLButtonElement | undefined
const click = (label: string) =>
  act(async () => {
    const found = button(label)

    assert.ok(found, `no ${label} button`)
    found.click()
  })
const finish = () =>
  act(async () => {
    finishPick?.()
  })

test('a paused Box is picked as it is: the dialog says importing resumes it, and wakes nothing', async () => {
  await render()

  assert.match(text(), /E2E Box is paused\. It resumes when you import\./)
  assert.equal(button('Choose ZIP and preview')?.disabled, false)
  assert.deepEqual(calls, [])
})

test('Choose ZIP resumes the Box and opens the file picker at once; the preview waits for it', async () => {
  answers = [() => Promise.resolve({ online: false })]
  await render()
  await click('Choose ZIP and preview')

  assert.deepEqual(calls, ['status local_user_box wake', 'pick'])
  await finish()
  // Still asleep: the button says it is starting, and nothing is previewed yet.
  assert.equal(button('Starting E2E Box…')?.disabled, true)
  assert.ok(!calls.includes('preview local_user_box'))
})

test('once the Box is up, the chosen ZIP is previewed on it', async () => {
  answers = [() => Promise.resolve({ online: true })]
  await render()
  await click('Choose ZIP and preview')
  await finish()

  assert.deepEqual(calls, ['status local_user_box wake', 'pick', 'preview local_user_box'])
})

test('a refused resume says why and keeps the ZIP for Retry, on another runtime too', async () => {
  answers = [
    () =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'atlas:x': Error: Your plan's vCPU limit is reached.",
        ),
      ),
  ]
  await render()
  await click('Choose ZIP and preview')
  await finish()

  assert.match(text(), /Your plan's vCPU limit is reached\./)
  assert.ok(button('Choose another file'))
  // The person picks a ready agent instead: Retry previews the same ZIP there, without a picker.
  selected = ready
  await render()
  await click('Retry')
  assert.deepEqual(calls.slice(2), ['preview ready'])
})

test('a cancelled pick previews nothing', async () => {
  picked = null
  selected = ready
  await render()
  await click('Choose ZIP and preview')
  await finish()

  assert.deepEqual(calls, ['pick'])
  assert.equal(button('Choose ZIP and preview')?.disabled, false)
})
