import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useState } from 'react'

test('a Task being sent for the first time is not read until a row has listed it', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    location: dom.location,
    navigator: dom.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { usePanelSessionBridge } = await import('./usePanelSessionBridge')
  const { useOpenChatPage } = await import('../../sidebar/open-chat-page')
  const { api } = await import('../../../api')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const getConversation = api.agentGetConversation
  const reads: string[] = []

  api.agentGetConversation = ((sessionId: string) => {
    reads.push(sessionId)

    return new Promise(() => {})
  }) as typeof getConversation

  // The tab while its first POST /agent/chat is unanswered: the sent message, no reply.
  const tab = { id: 'tab', sessionId: 'first-send', messages: [{ role: 'user' }] }
  const ref = <T,>(current: T) => ({ current })
  const panel = {
    teamId: 'team',
    sessionIdProp: null,
    sessionReadOnly: false,
    openingConversation: null,
    pendingImport: null,
    openConversation: () => {},
    openGenerationRef: ref(0),
    pendingOpenRef: ref(null),
    tabsRef: ref([tab]),
    uploadingTabsRef: ref(new Set()),
  }
  let shown: string | null = null
  const Probe = ({ activeTab, listed }: { activeTab?: typeof tab; listed: object[] }) => {
    const [sessionId, setSessionId] = useState<string | null>(null)

    usePanelSessionBridge({ ...panel, activeTab, onSessionChange: setSessionId } as never)
    useOpenChatPage(listed as never, 'team', sessionId)
    shown = sessionId

    return null
  }
  const render = (listed: object[], activeTab: typeof tab | undefined = tab) =>
    act(async () => root.render(createElement(Probe, { activeTab, listed })))

  try {
    // Home first, then the New task is sent.
    await act(async () => root.render(createElement(Probe, { listed: [] })))
    await render([])
    assert.equal(shown, 'first-send')
    assert.deepEqual(reads, [])

    // Once listed it is stored, so losing its row (an archive) reads it again.
    await render([{ sessionId: 'first-send' }])
    await render([])
    assert.deepEqual(reads, ['first-send'])
  } finally {
    api.agentGetConversation = getConversation
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
