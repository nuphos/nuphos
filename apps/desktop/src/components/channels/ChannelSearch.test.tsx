import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createRef } from 'react'

import type { AgentConversationDetail, AgentPersistedMessage } from '../../api'

const dom = new Window()
const browser: Record<string, unknown> = { window: dom, IS_REACT_ACT_ENVIRONMENT: true }

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries({ ...browser, navigator: dom.navigator }))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const TOTAL = 2_500
const LOADED = 200
/** Every 500th post has the word looked for, so post 0, the very first, does too. */
const history = Array.from({ length: TOTAL }, (_, n): AgentPersistedMessage => ({
  id: `m${String(n)}`,
  role: 'user',
  createdAt: '2026-01-01T00:00:00.000Z',
  parts: [{ type: 'text', text: n % 500 === 0 ? `Invoice ${String(n)}` : 'Good morning' }],
  metadata: {
    version: 1,
    source: 'nuphos',
    sender: { type: 'user', id: 'mate', displayName: 'Avery Stone' },
    sentAt: '2026-01-01T00:00:00.000Z',
  },
}))
const reads: number[] = []
let failing = false
const actual = await import('../../api')

mock.module('../../api', () => ({
  ...actual,
  api: {
    agentGetConversationMessages: async (
      _id: string,
      { before, limit }: { before: number; limit: number },
    ) => {
      if (failing) throw new Error('offline')
      reads.push(before)
      const firstIndex = Math.max(0, before - limit)

      return { messages: history.slice(firstIndex, before), firstIndex }
    },
  },
}))

const { createQueryClient } = await import('../../lib/query/client')
const { queryKeys } = await import('../../lib/query/keys')
const { ChannelSearch } = await import('./ChannelSearch')
const { usePostJump } = await import('./postJump')
const { createRoot } = await import('react-dom/client')

const rest = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)))

async function open(channelId: string, loaded = LOADED) {
  const detail = {
    messages: history.slice(-loaded),
    messagesFirstIndex: TOTAL - loaded,
  } as AgentConversationDetail
  const client = createQueryClient()
  const key = queryKeys.channel('team', channelId)
  const container = document.createElement('div')
  const root = createRoot(container)
  let jump: string | undefined
  let closed = false

  function Jump() {
    jump = usePostJump(channelId)

    return null
  }

  // Retries are the app's own policy, not this panel's.
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(key, { detail, agents: [], tail: 200 })
  document.body.append(container)
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Jump />
        <ChannelSearch
          teamId="team"
          channelId={channelId}
          detail={detail}
          inputRef={createRef<HTMLInputElement>()}
          onClose={() => {
            closed = true
          }}
        />
      </QueryClientProvider>,
    ),
  )
  const input = container.querySelector('input')

  assert.ok(input)

  return {
    found: () =>
      [...container.querySelectorAll('[role="option"]')].map((el) => el.lastChild?.textContent),
    status: () => container.querySelector('[role="status"]')?.textContent,
    jump: () => jump,
    closed: () => closed,
    chat: () => client.getQueryData<{ detail: AgentConversationDetail }>(key)?.detail,
    type: async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          text,
        )
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
      })
      // One round for each page read.
      for (let round = 0; round < 4; round++) await rest()
    },
    press: (key: string) =>
      act(async () => {
        input.dispatchEvent(
          new dom.KeyboardEvent('keydown', { key, bubbles: true }) as unknown as Event,
        )
      }),
    retry: async () => {
      await act(async () =>
        [...container.querySelectorAll('button')].find((el) => el.textContent === 'Retry')?.click(),
      )
      for (let round = 0; round < 4; round++) await rest()
    },
    close: async () => {
      await act(async () => root.unmount())
      container.remove()
      client.clear()
      reads.splice(0)
    },
  }
}

test('a search reads the chat back to its first post, and goes to one it found there', async () => {
  const search = await open('whole')

  assert.deepEqual(reads, [], 'nothing is read before there is something to look for')
  await search.type('invoice')
  assert.deepEqual(reads, [2_500, 1_500, 500])
  assert.deepEqual(search.found(), [
    'Invoice 2000',
    'Invoice 1500',
    'Invoice 1000',
    'Invoice 500',
    'Invoice 0',
  ])
  assert.equal(search.status(), '')

  for (let n = 0; n < 9; n++) await search.press('ArrowDown')
  await search.press('Enter')
  assert.equal(search.jump(), 'm0')
  // The chat has the post to go to, and every one between it and its own.
  assert.deepEqual(
    search.chat()?.messages.map((message) => message.id),
    history.map((message) => message.id),
  )
  assert.equal(search.chat()?.messagesFirstIndex, 0)

  await search.type('invoice 5')
  assert.equal(reads.length, 3, 'the next words are looked for in what was read')
  assert.deepEqual(search.found(), ['Invoice 500'])
  await search.type('refund')
  assert.equal(search.status(), 'No matches')
  await search.press('Escape')
  assert.equal(search.closed(), true)
  await search.close()
})

test('a chat loaded whole is searched without another read', async () => {
  const search = await open('short', TOTAL)

  await search.type('invoice 2000')
  assert.deepEqual(search.found(), ['Invoice 2000'])
  assert.deepEqual(reads, [])
  await search.close()
})

test('a failed read keeps what is found, says so, and can be tried again', async () => {
  const search = await open('offline')

  failing = true
  await search.type('morning')
  assert.equal(search.found().length, 100)
  assert.match(search.status() ?? '', /Could not load earlier messages/)
  failing = false
  await search.type('invoice')
  await search.retry()
  assert.equal(search.found().length, 5)
  assert.equal(search.status(), '')
  await search.close()
})

test('says so when a post could not be decrypted, so no match is not taken as none', async () => {
  history.splice(700, 1, { ...history[700], unreadable: true })
  const search = await open('sealed')

  await search.type('no such words')
  assert.match(search.status() ?? '', /No matches.*could not be decrypted/)
  await search.close()
})
