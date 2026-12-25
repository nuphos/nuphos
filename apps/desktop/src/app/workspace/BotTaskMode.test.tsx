import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const none = () => null

mock.module('../../components/agent/AgentPanel', () => ({
  AgentPanel: ({ pendingPrompt }: { pendingPrompt?: { text: string } | null }) =>
    createElement('output', null, pendingPrompt?.text),
}))
mock.module('../../components/agent/summary/ChatSummaryPanel', () => ({
  ChatSummaryPanel: ({ open, sessionId }: { open: boolean; sessionId: string }) =>
    open ? createElement('aside', { 'aria-label': 'Task summary' }, sessionId) : null,
}))
mock.module('../../components/agent/summary/useSessionInputRequests', () => ({
  useSessionInputRequests: () => ({ requests: [], loaded: true, failed: false }),
}))
mock.module('../../components/SkeletonReveal', () => ({
  SkeletonReveal: ({ children }: { children: ReactNode }) => children,
}))
mock.module('../../hooks/useDetailSidebarTransition', () => ({
  useDetailSidebarTransition: (onBack: () => void) => ({
    contentOpen: true,
    open: true,
    panelRef: { current: null },
    requestClose: onBack,
  }),
}))
mock.module('./CornerSidebarToggle', () => ({
  CornerSidebarToggle: none,
  CORNER_TITLEBAR_CLASS: '',
}))

const dom = new Window()

const neverResponds = () =>
  new Promise<never>(() => {
    /* No live API during the fixture. */
  })

Object.assign(dom, { api: new Proxy({}, { get: () => neverResponds }) })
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
const { BotTaskMode } = await import('./BotTaskMode')
const { WorkspacePaneContext } = await import('./WorkspacePaneContext')
const { setPaneSession, setChatSummaryOpen, isChatSummaryOpen } =
  await import('../../lib/chatSummaryPanel')

test('a Bot Task exposes its summary without changing the underlying conversation summary', async () => {
  setPaneSession('bot-pane', 'bot-chat')
  setChatSummaryOpen('bot-pane', true)
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  let returned = false
  const ws = {
    dockOpen: false,
    stableOpenSessionResource: none,
    pendingChatPrompt: null as { text: string; newChat?: boolean } | null,
  }
  const props = {
    ws: ws as never,
    user: { id: 'me', name: 'Me' } as never,
    teamId: 'team',
    sessionId: 'bot',
    onSessionChange: none,
    onBack: () => {
      returned = true
    },
  }
  const render = () =>
    root.render(
      createElement(
        WorkspacePaneContext,
        { value: { paneId: 'bot-pane', active: true, cornerPane: false } as never },
        createElement(BotTaskMode, props),
      ),
    )

  try {
    await act(render)
    const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Toggle task summary"]')

    assert.ok(toggle, 'Bot Task has the ordinary Task summary control')
    const header = container.querySelector('header')

    assert.ok(
      header?.classList.contains('pr-[var(--dock-toggle-pad)]'),
      'a closed dock leaves room for its viewport-anchored toggle',
    )
    ws.dockOpen = true
    await act(render)
    assert.ok(header?.classList.contains('pr-3'), 'an open dock carries its toggle itself')
    assert.ok(!header?.classList.contains('pr-[var(--dock-toggle-pad)]'))
    ws.dockOpen = false
    await act(render)
    assert.equal(container.querySelector('aside'), null)
    ws.pendingChatPrompt = { text: 'a page comment' }
    await act(render)
    assert.equal(container.querySelector('output')?.textContent, 'a page comment')
    // #8073: a new-Task prompt moves the panel off its Task, which closes it.
    ws.pendingChatPrompt = { text: 'start over', newChat: true }
    await act(render)
    assert.equal(container.querySelector('output')?.textContent, '')
    await act(() => toggle.click())
    assert.equal(container.querySelector('aside')?.textContent, 'bot')
    assert.equal(isChatSummaryOpen('bot-pane'), true)
    props.sessionId = 'second-bot'
    await act(render)
    assert.equal(
      container.querySelector('aside'),
      null,
      'switching Tasks closes the previous summary',
    )
    await act(() => toggle.click())
    assert.equal(container.querySelector('aside')?.textContent, 'second-bot')
    await act(() => toggle.click())
    assert.equal(container.querySelector('aside'), null)
    assert.equal(isChatSummaryOpen('bot-pane'), true)
    const back = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Back to chat'),
    )

    assert.ok(back, 'Back to chat button')

    await act(() => back.click())
    assert.equal(returned, true)
  } finally {
    await act(() => root.unmount())
    assert.equal(isChatSummaryOpen('bot-pane'), true)
    setChatSummaryOpen('bot-pane', false)
    setPaneSession('bot-pane', null)
    await dom.happyDOM.close()
  }
})
