import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { Tab } from './model'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  // Bun has its own, which happy-dom does not dispatch.
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
// Nothing here waits on the backend: every bridge call stays pending.
Object.defineProperty(dom, 'api', {
  value: new Proxy({}, { get: () => () => new Promise(() => {}) }),
})
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
})

const { locateChatTarget } = await import('./chatTarget')
const { RetainedConversations } = await import('./Conversation')
const { createRoot } = await import('react-dom/client')

const message = (id: string, text: string) => ({
  id,
  role: 'assistant',
  createdAt: 1,
  parts: [{ type: 'text', text }],
})
const chat = (id: string): Tab =>
  ({
    id,
    sessionId: id,
    title: id,
    messages: [message(`${id}-answer`, `Answer in ${id}`)],
    streaming: false,
    connected: false,
    streamId: null,
    streamStartedAt: null,
    error: null,
    autoResumeAttempts: 0,
    credentialAccess: { mode: 'all' },
  }) as unknown as Tab

test('switching back to a kept chat shows the same view instead of building a new one', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const client = new QueryClient()
  const tabs = [chat('a'), chat('b')]
  const show = (shown: Tab) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(RetainedConversations, {
            tabs,
            shown,
            visible: true,
            teamId: 'team',
            onLoadEarlier: () => {},
          }),
        ),
      ),
    )
  const answer = (id: string) =>
    [...host.querySelectorAll('*')].find((el) => el.textContent === `Answer in ${id}`)

  document.body.append(host)
  await show(tabs[0])
  const first = answer('a')

  assert.ok(first)
  await show(tabs[1])
  await show(tabs[0])
  assert.equal(answer('a'), first)
  assert.ok(first.isConnected)
  await act(async () => root.unmount())
  host.remove()
})

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

/**
 * Gives a chat the layout and scrolling happy-dom has not: 500px of view over `height`, a smooth
 * scroll that takes ten frames, and a write to scrollTop that stops it, as in Chromium.
 */
function layOut(scroller: HTMLElement, target: HTMLElement, targetTop: number) {
  const view = { height: 5000 }
  let top = 0
  let glide: ReturnType<typeof setInterval> | undefined
  const move = (to: number) => {
    const next = Math.min(Math.max(to, 0), view.height - 500)

    if (next === top) return
    top = next
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
  }
  const stop = () => {
    if (!glide) return
    clearInterval(glide)
    glide = undefined
    scroller.dispatchEvent(new Event('scrollend'))
  }

  scroller.style.overflowY = 'auto'
  Object.defineProperties(scroller, {
    clientHeight: { get: () => 500 },
    scrollHeight: { get: () => view.height },
    scrollTop: {
      get: () => top,
      set: (to: number) => {
        move(to)
        stop()
      },
    },
    scrollTo: {
      value: ({ top: to = 0, behavior }: ScrollToOptions) => {
        if (behavior !== 'smooth') {
          scroller.scrollTop = to

          return
        }
        const step = (to - top) / 10
        let frames = 0

        glide = setInterval(() => {
          move(top + step)
          if (++frames === 10) stop()
        }, 16)
      },
    },
  })
  target.getBoundingClientRect = () => ({ top: targetTop - top }) as DOMRect

  return view
}

/** A chat resting at its latest message, with a message `targetTop` down its 5000px. */
async function chatAtItsEnd(
  targetTop: number,
  during: (
    scroller: HTMLElement,
    view: { height: number },
    jump: () => void,
    receive: () => Promise<void>,
  ) => Promise<void>,
) {
  const host = document.createElement('div')
  const root = createRoot(host)
  const client = new QueryClient()
  const opened = chat('a')
  const show = (shown: Tab) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(RetainedConversations, {
            tabs: [shown],
            shown,
            visible: true,
            teamId: 'team',
            onLoadEarlier: () => {},
          }),
        ),
      ),
    )

  document.body.append(host)
  try {
    await show(opened)
    const target = host.querySelector<HTMLElement>('[data-message-id="a-answer"]')
    const scroller = target?.closest<HTMLElement>('.overflow-auto')

    assert.ok(target && scroller)
    const view = layOut(scroller, target, targetTop)

    // The chat goes to its end as it opens, over a few frames.
    await wait(400)
    assert.equal(scroller.scrollTop, 4500, 'an opened chat shows its latest message')
    await during(
      scroller,
      view,
      () => assert.ok(locateChatTarget(host, { messageId: 'a-answer' })),
      () =>
        show({
          ...opened,
          messages: [...opened.messages, message('a-reply', 'A reply')],
        } as unknown as Tab),
    )
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}

// #8810: opening a mention far up a Task showed it for a moment, then went back to the end.
test('a message arriving during a jump up the chat does not take the reader back down', () =>
  chatAtItsEnd(1000, async (scroller, _view, jump, receive) => {
    jump()
    await receive()
    await wait(600)
    // Centred: its top is half the view above 1000.
    assert.equal(scroller.scrollTop, 750)
  }))

test('a jump to what is already at the end keeps following new messages', () =>
  chatAtItsEnd(4900, async (scroller, view, jump, receive) => {
    jump()
    await wait(400)
    view.height = 5400
    await receive()
    await wait(400)
    assert.equal(scroller.scrollTop, 4900)
  }))
