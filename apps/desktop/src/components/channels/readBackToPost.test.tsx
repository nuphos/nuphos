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
/** A new one makes the next read of the chat find a change. */
let title = 'c'
/** Holds the longer read a link to an older post starts, until a test lets it answer. */
let hold: Promise<void> | undefined
const stored = Array.from({ length: 1_500 }, (_, i) => ({ id: `m${String(i)}` }))

mock.module('../../api.ts', () => ({
  api: {
    agentGetConversation: async (_id: string, _team: string, opts: { tail: number }) => {
      tails.push(opts.tail)
      if (opts.tail === 1_000) await hold

      return {
        title,
        messageCount: stored.length,
        messages: stored.slice(-opts.tail),
        messagesFirstIndex: stored.length - opts.tail,
      }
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
const { loadChannel, showOlderPosts, useChannel } = await import('./useChannel.ts')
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

// #8810 review: the jump outlived the chat, so its next plain open went to the old post and
// started a reply to it.
for (const leave of ['closed', 'hidden behind another page'] as const)
  test(`a chat ${leave} before the older post is read forgets the link`, async () => {
    const id = `left-${leave}`
    let answer = () => {}
    let jump: string | undefined

    hold = new Promise((resolve) => {
      answer = resolve
    })
    function Probe({ visible }: { visible: boolean }) {
      useChannel('t', id, visible)
      jump = usePostJump(id)

      return null
    }
    const client = createQueryClient()
    const root = createRoot(document.createElement('div'))
    const draw = (visible: boolean) =>
      act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <Probe visible={visible} />
          </QueryClientProvider>,
        )
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

    // As the main pane keeps a chat: there already, behind the Inbox the link is opened from.
    await draw(false)
    openChannelAtPost(id, 'm700', { reply: true })
    await draw(true)
    assert.equal(jump, 'm700', 'still on its way while the longer read is out')
    if (leave === 'closed') await act(async () => root.unmount())
    else await draw(false)
    hold = undefined
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    if (leave !== 'closed') await act(async () => root.unmount())
    client.clear()
    tails.splice(0)
    // Opened again without a link: nothing to go to, so no quoted reply either.
    assert.equal((await open(id)).jump, undefined)
  })

test('a chat left for the Inbox and opened there at an older post still goes to it', async () => {
  let jump: string | undefined
  let loaded = 0

  function Probe({ visible }: { visible: boolean }) {
    loaded = useChannel('t', 'back', visible).detail?.messages.length ?? 0
    jump = usePostJump('back')

    return null
  }
  const client = createQueryClient()
  const root = createRoot(document.createElement('div'))
  const draw = (visible: boolean) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Probe visible={visible} />
        </QueryClientProvider>,
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

  await draw(true)
  await draw(false)
  openChannelAtPost('back', 'm700')
  await draw(true)
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  assert.deepEqual({ jump, loaded }, { jump: 'm700', loaded: 1_000 })
  await act(async () => root.unmount())
  client.clear()
  tails.splice(0)
})

test('older posts a search shows stay through a refresh, until the chat is left', async () => {
  let posts: { id: string }[] = []
  let first: number | undefined

  function Probe() {
    const { detail } = useChannel('t', 'searched')

    posts = detail?.messages ?? []
    first = detail?.messagesFirstIndex

    return null
  }
  const client = createQueryClient()
  const root = createRoot(document.createElement('div'))
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  const refresh = async () => {
    const read = await act(async () => loadChannel(client, 't', 'searched'))

    return { loaded: read.detail.messages.length, first: read.detail.messagesFirstIndex }
  }

  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    ),
  )
  await settle()
  assert.deepEqual({ loaded: posts.length, first }, { loaded: 200, first: 1_300 })

  await act(async () => showOlderPosts(client, 't', 'searched', stored as never))
  await settle()
  assert.deepEqual({ loaded: posts.length, first }, { loaded: 1_500, first: 0 })
  assert.deepEqual(
    posts.map((post) => post.id),
    stored.map((post) => post.id),
  )
  assert.deepEqual(await refresh(), { loaded: 1_500, first: 0 }, 'nothing new')
  title = 'renamed'
  assert.deepEqual(await refresh(), { loaded: 1_500, first: 0 }, 'a change')

  await act(async () => root.unmount())
  title = 'renamed again'
  assert.deepEqual(await refresh(), { loaded: 200, first: 1_300 }, 'left')
  client.clear()
  tails.splice(0)
})
