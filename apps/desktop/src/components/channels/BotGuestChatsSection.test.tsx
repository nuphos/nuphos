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

// A Bot's face loads from the app; the dialog only has to hand it the face and tint (#7293).
void mock.module('../agent/AgentAvatar', () => ({
  AgentAvatar: (props: { agentId: string; avatar?: string; avatarBackground?: string }) =>
    createElement('span', {
      'data-agent-avatar': props.agentId,
      'data-face': props.avatar,
      'data-tint': props.avatarBackground,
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

/** Opens a chat whose messages are these, waits until the last one shows, and returns its dialog. */
async function openWith(list: BotGuestMessage[]) {
  chats = [chatAt(0)]
  messages = list
  const container = await mount()
  const row = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Room 0'),
  )

  assert.ok(row)
  await act(async () => {
    row.click()
  })
  const last = list.at(-1)?.text ?? ''

  for (
    let attempt = 0;
    attempt < 100 && !dom.document.body.textContent?.includes(last);
    attempt++
  ) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }
  // Dialogs earlier tests opened stay in the document; this one holds the last message.
  const dialog = [...dom.document.querySelectorAll('[role="dialog"]')].findLast((node) =>
    node.textContent?.includes(last),
  )

  assert.ok(dialog)

  return dialog
}

const local = (date: number, hour: number) => new Date(2026, 0, date, hour).toISOString()

/** A day in January 2026 as the dialog's date line reads it, spelled out here rather than imported. */
const day = (date: number) =>
  new Date(2026, 0, date).toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(new Date().getFullYear() === 2026 ? {} : { year: 'numeric' }),
  })

test('shows each sender’s photo or Bot face in the read-only dialog (#7293)', async () => {
  const dialog = await openWith([
    {
      index: 0,
      text: 'Can you sum up the interviews?',
      sentAt: local(5, 9),
      sender: {
        id: 'u1',
        type: 'user',
        name: 'Alice',
        avatarURL: 'https://lh3.googleusercontent.com/a/alice',
      },
    },
    {
      index: 1,
      text: 'Done, five points.',
      sentAt: local(5, 10),
      sender: {
        id: 'bot',
        type: 'agent',
        name: 'Nova',
        avatar: '09-frida',
        avatarBackground: 'sky',
      },
    },
  ])

  assert.ok(dialog.querySelector('img[src="https://lh3.googleusercontent.com/a/alice"]'))
  const face = dialog.querySelector('[data-agent-avatar="bot"]')

  assert.equal(face?.getAttribute('data-face'), '09-frida')
  assert.equal(face?.getAttribute('data-tint'), 'sky')
})

test('draws the group chat’s thin ring around a photo in the read-only dialog', async () => {
  const src = 'https://lh3.googleusercontent.com/a/pale'
  const dialog = await openWith([
    {
      index: 0,
      text: 'Here is my new photo.',
      sentAt: local(5, 9),
      sender: { id: 'u1', type: 'user', name: 'Alice', avatarURL: src },
    },
  ])
  const frame = dialog.querySelector(`img[src="${src}"]`)?.parentElement

  // The same ring as ChannelPost, so a pale photo stands out from the background.
  for (const name of ['ring-1', 'ring-black/5', 'dark:ring-white/10'])
    assert.ok(frame?.classList.contains(name), `the photo has no ${name}`)
})

test('puts the date above the first post of each day in the read-only dialog (#7293)', async () => {
  const dialog = await openWith([
    { index: 0, text: 'Monday one', sentAt: local(5, 9), sender: null },
    { index: 1, text: 'Monday two', sentAt: local(5, 17), sender: null },
    { index: 2, text: 'No time', sentAt: null, sender: null },
    { index: 3, text: 'Tuesday one', sentAt: local(6, 8), sender: null },
  ])
  const lines = [...dialog.querySelectorAll('div')]
    .filter((node) => node.classList.contains('text-center'))
    .map((node) => node.textContent)

  assert.deepEqual(lines, [day(5), day(6)])
})
