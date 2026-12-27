import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { BotGuestChat, BotGuestMessage } from '../../api/bot-directory-types'

const user = { id: 'u1', name: 'Alice', email: 'a@x.dev', avatarURL: '' }
let chats: BotGuestChat[] = []
let messages: BotGuestMessage[] = []

mock.module('../../lib/query/team', () => ({
  botGuestChatsQuery: (teamId: string, botId: string) => ({
    queryKey: ['guest-chats', teamId, botId],
    queryFn: () => Promise.resolve(chats),
  }),
  botGuestChatQuery: (teamId: string, botId: string, chatId: string) => ({
    queryKey: ['guest-chat', teamId, botId, chatId],
    queryFn: () => Promise.resolve(messages),
  }),
}))

const dom = new Window()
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
const { BotGuestChatsSection } = await import('./BotGuestChatsSection')

async function mount(list: BotGuestChat[] = chats) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const client = new QueryClient()

  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(BotGuestChatsSection, { teamId: 'team', bot: 'bot', chats: list }),
      ),
    )
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })

  return container
}

const render = async () => (await mount()).textContent ?? ''

test('shows teammates’ chats to the owner, group chats by title', async () => {
  chats = [
    {
      sessionId: 'c1',
      group: false,
      title: '',
      user,
      lastActiveAt: '2026-01-01T00:00:00Z',
      archived: false,
      botToBot: false,
      bots: [],
      own: false,
    },
    {
      sessionId: 'c2',
      group: true,
      title: 'Launch room',
      user,
      lastActiveAt: '2026-01-01T00:00:00Z',
      archived: false,
      botToBot: false,
      bots: [],
      own: false,
    },
  ]
  const text = await render()

  assert.ok(text.includes('Alice'))
  assert.ok(text.includes('Launch room'))
})

test('shows a Bot-to-Bot chat as the Bots in it, not as a person', async () => {
  chats = [
    {
      sessionId: 'c3',
      group: false,
      title: '',
      user,
      lastActiveAt: '2026-01-01T00:00:00Z',
      archived: false,
      botToBot: true,
      bots: ['Nova', 'Dog'],
      own: false,
    },
  ]
  const text = await render()

  assert.ok(text.includes('Nova & Dog'))
  assert.ok(!text.includes('Alice'))
})

const chatAt = (n: number): BotGuestChat => ({
  sessionId: `n${n}`,
  group: true,
  title: `Room ${n}`,
  user,
  lastActiveAt: '2026-01-01T00:00:00Z',
  archived: false,
  botToBot: false,
  bots: [],
  own: false,
})

test('folds a long list after five chats behind Show more', async () => {
  const container = await mount(Array.from({ length: 7 }, (_, n) => chatAt(n)))
  const rows = () =>
    [...container.querySelectorAll('button')].filter((b) => b.textContent?.includes('Room'))
  const toggle = () =>
    [...container.querySelectorAll('button')].find((b) =>
      /^Show (less|\d+ more)$/.test(b.textContent ?? ''),
    )

  assert.equal(rows().length, 5)
  assert.equal(toggle()?.textContent, 'Show 2 more')
  await act(async () => {
    toggle()?.click()
  })
  assert.equal(rows().length, 7)
  assert.equal(toggle()?.textContent, 'Show less')
  await act(async () => {
    toggle()?.click()
  })
  assert.equal(rows().length, 5)
})

test('shows a short list whole, without Show more', async () => {
  const container = await mount(Array.from({ length: 5 }, (_, n) => chatAt(n)))

  assert.ok(!container.textContent?.includes('Show'))
})

/** Opens Alice's chat in the read-only dialog and returns the document body it renders into. */
async function openDialog() {
  const container = await mount()
  const row = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Alice'),
  )

  assert.ok(row)
  await act(async () => {
    row.click()
  })

  return dom.document.body
}

test('renders the Markdown of a message in the read-only dialog', async () => {
  chats = [
    {
      sessionId: 'c4',
      group: false,
      title: '',
      user,
      lastActiveAt: '2026-01-01T00:00:00Z',
      archived: false,
      botToBot: false,
      bots: [],
      own: false,
    },
  ]
  messages = [
    {
      index: 0,
      text: 'Status is **green**, see `deploy.log`.',
      sentAt: '2026-01-01T00:00:00Z',
      sender: { id: 'bot', type: 'agent', name: 'Nova' },
    },
  ]
  const dialog = await openDialog()

  // The dialog renders its Markdown asynchronously.
  for (
    let attempt = 0;
    attempt < 100 && !dialog.querySelector('[data-streamdown="strong"]');
    attempt++
  ) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }

  assert.equal(dialog.querySelector('[data-streamdown="strong"]')?.textContent, 'green')
  assert.equal(dialog.querySelector('[data-streamdown="inline-code"]')?.textContent, 'deploy.log')
  assert.ok(!dialog.textContent?.includes('**green**'))
})

test('keeps a long unbroken path inside its bubble in the read-only dialog', async () => {
  const path = `/home/e2e/workspace/reports/${'very-long-folder-name/'.repeat(8)}report.md`

  chats = [chatAt(0)]
  messages = [
    {
      index: 0,
      text: `Report saved to ${path}.`,
      sentAt: '2026-01-01T00:00:00Z',
      sender: { id: 'bot', type: 'agent', name: 'Nova' },
    },
  ]
  const dialog = await openDialog()
  const text = () =>
    [...dialog.querySelectorAll('p')].find((node) => node.textContent?.includes('report.md'))

  for (let attempt = 0; attempt < 100 && !text(); attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }
  const bubble = text()?.closest('.rounded-2xl')

  // The bubble may not grow past its column, and the column may shrink below the path's width,
  // or the path pushes the bubble out of the dialog on the side it is aligned to.
  assert.ok(bubble?.classList.contains('max-w-full'))
  assert.ok(bubble?.parentElement?.classList.contains('min-w-0'))
})
