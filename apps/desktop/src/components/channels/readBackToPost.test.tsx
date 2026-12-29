import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const tails: number[] = []
const stored = Array.from({ length: 1_500 }, (_, i) => ({ id: `m${String(i)}` }))

mock.module('../../api.ts', () => ({
  api: {
    agentGetConversation: async (_id: string, _team: string, opts: { tail: number }) => {
      tails.push(opts.tail)

      return { title: 'c', messageCount: stored.length, messages: stored.slice(-opts.tail) }
    },
    agentListChannelAgents: async () => ({ agents: [] }),
  },
}))
mock.module('./agentChanges.ts', () => ({
  useAgentChanges: () => {},
  usePushed: () => true,
  pushed: () => true,
}))
mock.module('../../lib/chatSwitchTiming.ts', () => ({ useChatSwitchShown: () => {} }))

const { QueryClientProvider } = await import('@tanstack/react-query')
const { createQueryClient } = await import('../../lib/query/client')
const { useChannel } = await import('./useChannel.ts')
const { openChannelAtPost, usePostJump } = await import('./postJump.ts')
const { createRoot } = await import('react-dom/client')

async function open(channelId: string) {
  let seen: { loaded: number; jump?: string } = { loaded: 0 }

  function Probe() {
    const { detail } = useChannel('t', channelId)

    seen = { loaded: detail?.messages.length ?? 0, jump: usePostJump(channelId) }

    return null
  }
  const client = createQueryClient()
  const root = createRoot(document.createElement('div'))

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )
  })
  // React draws as each act ends: one round per read, and one for what the last read settles.
  for (let round = 0; round < 4; round++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  act(() => root.unmount())
  client.clear()

  return { ...seen, tails: tails.splice(0) }
}

test('a link to a post in the usual tail reads no further back', async () => {
  openChannelAtPost('near', 'm1400')
  assert.deepEqual(await open('near'), { loaded: 200, jump: 'm1400', tails: [200] })
})

test('a link to an older post reads further back for it, once', async () => {
  openChannelAtPost('old', 'm700')
  assert.deepEqual(await open('old'), { loaded: 1_000, jump: 'm700', tails: [200, 1_000] })
  // Opened again without a link, the chat is back to its usual tail.
  openChannelAtPost('old', 'm1499')
  assert.deepEqual((await open('old')).tails, [200])
})

test('a post older than any read is given up, so the chat opens at its bottom', async () => {
  openChannelAtPost('gone', 'm1')
  assert.deepEqual(await open('gone'), { loaded: 1_000, jump: undefined, tails: [200, 1_000] })
})
