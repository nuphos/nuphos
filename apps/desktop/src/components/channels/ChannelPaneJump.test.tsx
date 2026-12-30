import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentConversation, AgentPersistedMessage } from '../../api'
import type { UserInfo } from '../../types'

mock.module('../agent/panel/Composer', () => ({ Composer: () => null }))

const dom = new Window()
// No request answers: the chat shows what the test puts in memory.
const pending = new Proxy({}, { get: () => () => new Promise<never>(() => undefined) })

Object.assign(dom, { api: pending })
Object.defineProperty(dom.HTMLElement.prototype, 'offsetWidth', { get: () => 1200 })
// A chat 500px tall whose posts take 1000px each. Setting `scrollTop` fires no scroll event here.
Object.defineProperties(dom.HTMLElement.prototype, {
  clientHeight: { configurable: true, get: () => 500 },
  scrollHeight: {
    configurable: true,
    get(this: HTMLElement) {
      return this.querySelectorAll('[data-post-id]').length * 1000
    },
  },
})
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  CustomEvent: dom.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { queryClient } = await import('../../lib/query/client')
const { queryKeys } = await import('../../lib/query/keys')
const { ChannelPane } = await import('./ChannelPane')
const { createRoot } = await import('react-dom/client')

const post = (n: number): AgentPersistedMessage => ({
  id: `post-${String(n)}`,
  role: 'user',
  createdAt: '2026-01-01T00:00:00.000Z',
  parts: [{ type: 'text', text: `Post ${String(n)}` }],
  metadata: {
    version: 1,
    source: 'nuphos',
    sender: { type: 'user', id: 'mate', displayName: 'Avery Stone' },
    sentAt: '2026-01-01T00:00:00.000Z',
  },
})

const CHATS = [
  { name: 'group chat', faces: [] },
  { name: 'Bot chat', faces: [{ id: 'bot', name: 'Ada', agent: {} }] },
]

/** The pane with a chat of `posts` posts open in it. */
async function open(faces: object[], posts: number) {
  const chat = {
    sessionId: 'chat',
    kind: 'channel',
    title: 'Launch room',
    firstMessage: '',
    messageCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActiveAt: '2026-01-01T00:00:00.000Z',
    faces,
  } as AgentConversation
  const show = (count: number) =>
    queryClient.setQueryData(queryKeys.channel('team', 'chat'), {
      detail: { ...chat, messages: Array.from({ length: count }, (_, n) => post(n + 1)) },
      agents: [],
      revision: String(count),
    })
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [chat])
  show(posts)
  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'chat',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          onOpenSession: () => {},
        }),
      ),
    ),
  )
  const scroller = container.querySelector('.overflow-y-auto.selectable')

  assert.ok(scroller)

  return {
    scroller,
    button: () => container.querySelector<HTMLButtonElement>('[title="Jump to latest"]'),
    /** The posts drawn, by their first and last. */
    drawn: () => {
      const ids = [...container.querySelectorAll('[data-post-id]')].map((el) =>
        el.getAttribute('data-post-id'),
      )

      return `${String(ids.length)}: ${String(ids[0])} to ${String(ids.at(-1))}`
    },
    scrollTo: (top: number) =>
      act(() => {
        scroller.scrollTop = top
        scroller.dispatchEvent(new dom.Event('scroll'))
      }),
    arrive: (count: number) =>
      act(async () => {
        show(count)
        await new Promise((resolve) => setTimeout(resolve, 0))
      }),
    close: async () => {
      await act(() => root.unmount())
      container.remove()
      queryClient.clear()
    },
  }
}

// One pane draws both, so each must offer the way back.
for (const { name, faces } of CHATS)
  test(`a ${name} offers the way back to its latest post, and counts what arrived below`, async () => {
    const { scroller, button, scrollTo, arrive, close } = await open(faces, 3)

    assert.equal(scroller.scrollTop, 3000, 'the chat opens at its end')
    assert.equal(button(), null, 'at the end there is nowhere to jump')
    await scrollTo(1000)
    assert.ok(button(), 'scrolled up, the button shows')
    assert.equal(button()?.textContent, '', 'with nothing new it counts nothing')
    await arrive(4)
    assert.equal(button()?.textContent, '1 new message')
    await arrive(5)
    assert.equal(button()?.textContent, '2 new messages')
    assert.equal(scroller.scrollTop, 1000, 'new posts leave the reader where they are')

    await act(() => button()?.click())
    assert.equal(scroller.scrollTop, 5000, 'one click reaches the latest post')
    assert.equal(button(), null)
    // What was reached counts as seen: only later posts are new.
    await arrive(6)
    assert.equal(button(), null, 'a reader at the end follows new posts')
    await scrollTo(2000)
    assert.equal(button()?.textContent, '')
    await scrollTo(5500)
    assert.equal(button(), null, 'scrolling back to the end hides it')

    await close()
  })

for (const { name, faces } of CHATS)
  test(`a ${name} keeps its oldest drawn post while the reader is up, and drops it at the end`, async () => {
    const { button, drawn, scrollTo, arrive, close } = await open(faces, 40)

    assert.equal(drawn(), '30: post-11 to post-40', 'it opens with its latest posts')
    await arrive(41)
    assert.equal(drawn(), '30: post-12 to post-41', 'at the end the oldest gives way')
    await scrollTo(0)
    for (const count of [42, 43, 45]) {
      await arrive(count)
      assert.equal(drawn(), `${String(count - 11)}: post-12 to post-${String(count)}`)
    }
    await act(() => button()?.click())
    assert.equal(drawn(), '30: post-16 to post-45', 'back at the end, only the latest again')
    await scrollTo(10_000)
    await arrive(46)
    assert.equal(drawn(), '31: post-16 to post-46')
    await scrollTo(30_500)
    assert.equal(drawn(), '30: post-17 to post-46', 'scrolling back does the same')

    await close()
  })
