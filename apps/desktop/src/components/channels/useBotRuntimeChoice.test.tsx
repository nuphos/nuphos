import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

type Instance = { id: string; label: string; status: 'active'; local?: { online: boolean } }

const preferred: Instance = { id: 'claude-on-box', label: 'Claude Code', status: 'active' }
let other: Instance = { id: 'codex-on-mac', label: 'Codex', status: 'active' }

mock.module('../agent/panel/useNewConversationRuntime', () => ({
  useNewConversationRuntime: () => ({
    newConversationRuntime: preferred,
    runtimeInstances: [preferred, other],
    runtimeInstancesLoading: false,
    runtimeInstancesError: null,
    runtimeQuotas: new Map(),
  }),
}))
const { useBotRuntimeChoice } = await import('./useBotRuntimeChoice')

test('a picked runtime holds while usable and gives way to the preferred one once it is not', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  let choice: ReturnType<typeof useBotRuntimeChoice> | undefined

  function Probe() {
    choice = useBotRuntimeChoice('team')

    return null
  }

  try {
    await act(() => root.render(createElement(Probe)))
    assert.equal(choice?.runtime?.id, 'claude-on-box', 'it starts where a new chat would')

    await act(() => choice?.control.onSelect('codex-on-mac'))
    assert.equal(choice?.runtime?.id, 'codex-on-mac', 'the pick holds while usable')

    other = { ...other, local: { online: false } }
    await act(() => root.render(createElement(Probe)))
    assert.equal(choice?.runtime?.id, 'claude-on-box', 'an offline pick is not used')
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of original)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})
