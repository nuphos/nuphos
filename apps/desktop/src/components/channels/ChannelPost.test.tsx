import assert from 'node:assert/strict'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { renderToStaticMarkup } from 'react-dom/server'

import { CurrentUserContext } from '../../hooks/useCurrentUser'

mock.module('../agent/AgentAvatar', () => ({ AgentAvatar: () => null }))

const { ChannelMessage } = await import('./ChannelPost')

import type { AgentPersistedMessage } from '../../api'
import type { UserInfo } from '../../types'

const botPost = {
  id: 'm1',
  role: 'user',
  parts: [{ type: 'text', text: 'Minutes are posted.' }],
  createdAt: '2026-11-17T09:00:00Z',
  metadata: {
    version: 1,
    sender: { type: 'agent', id: 'bot-1', displayName: 'Scribe', agentRuntime: 'claude-code' },
    source: 'agent.thread',
    sourceSessionId: 'bot-1',
    sentAt: '2026-11-17T09:00:00Z',
  },
} as unknown as AgentPersistedMessage

test("a Bot's post is headed by its name alone, never an Agent tag", () => {
  const markup = renderToStaticMarkup(
    <ChannelMessage
      message={botPost}
      at={0}
      first
      fresh={false}
      viewerId="viewer"
      teamId="t"
      links={{ channelId: 'c', renderLink: (_, children) => children }}
      onOpenBot={() => {}}
    />,
  )

  assert.match(markup, />Scribe</)
  assert.doesNotMatch(markup, />Agent</)
})

const answer = (viewerId: string, answeredInInbox: boolean) =>
  renderToStaticMarkup(
    <ChannelMessage
      message={
        {
          id: 'm2',
          role: 'user',
          parts: [{ type: 'text', text: 'us-east' }],
          createdAt: '2026-11-18T09:00:00Z',
          metadata: {
            version: 1,
            sender: { type: 'user', id: 'u1', displayName: 'Mei' },
            source: 'nuphos',
            sentAt: '2026-11-18T09:00:00Z',
            replyTo: { authorName: 'Scribe', text: 'Which regions?' },
            answeredIn: 'inbox',
            requestId: 'q1',
          },
        } as unknown as AgentPersistedMessage
      }
      at={0}
      first
      fresh={false}
      viewerId={viewerId}
      teamId="t"
      links={{ channelId: 'c', renderLink: (_, children) => children }}
      onOpenBot={() => {}}
      answeredInInbox={answeredInInbox}
    />,
  )

test('a reply quotes its post inside its own bubble, above the words', () => {
  for (const [viewer, bubble, tint] of [
    ['u1', 'user-message-bubble', 'bg-white/15'],
    ['someone-else', 'bg-state-selected', 'bg-black/5'],
  ] as const) {
    const markup = answer(viewer, false)
    const inBubble = markup.slice(markup.indexOf(bubble))

    assert.ok(inBubble.indexOf('Which regions?') >= 0, viewer)
    assert.ok(inBubble.indexOf('Which regions?') < inBubble.indexOf('us-east'), viewer)
    assert.ok(inBubble.includes(tint), viewer)
    assert.ok(inBubble.includes('line-clamp-2'), viewer)
  }
})

test('only the last post of an Inbox answer says where it was answered', () => {
  assert.ok(answer('u1', true).includes('Answered in Inbox'))
  assert.ok(!answer('u1', false).includes('Answered in Inbox'))
})

test("a teammate's bubble is filled like a Bot's, not outlined", () => {
  const render = (message: AgentPersistedMessage) =>
    renderToStaticMarkup(
      <ChannelMessage
        message={message}
        at={0}
        first
        fresh={false}
        viewerId="viewer"
        teamId="t"
        links={{ channelId: 'c', renderLink: (_, children) => children }}
        onOpenBot={() => {}}
      />,
    )
  const bubbleClass = (markup: string) => markup.match(/class="([^"]*rounded-tl-md[^"]*)"/)?.[1]
  const teammate = {
    ...botPost,
    metadata: {
      ...botPost.metadata,
      sender: { type: 'user', id: 'u2', displayName: 'Mei' },
      source: 'nuphos',
      sourceSessionId: undefined,
    },
  } as unknown as AgentPersistedMessage

  assert.ok(bubbleClass(render(botPost))?.includes('bg-state-selected'))
  assert.equal(bubbleClass(render(teammate)), bubbleClass(render(botPost)))
})

test("a reply's quote spans its bubble's full width without widening it", () => {
  for (const viewer of ['u1', 'someone-else']) {
    const quote =
      answer(viewer, false).match(/<button[^>]*title="Which regions\?"[^>]*>/)?.[0] ?? ''

    assert.ok(quote.includes('w-[calc(100%+0.5rem)]'), viewer)
    assert.ok(quote.includes('[contain:inline-size]'), viewer)
    assert.ok(!quote.includes('max-w-[18rem]'), viewer)
    // Its minimum reads the row's width, so a narrow pane shrinks it with the bubble.
    assert.ok(quote.includes('min-w-[min(15rem,calc(100cqw-6rem))]'), viewer)
  }
})

test('every post row is the inline-size container the quote measures', () => {
  for (const viewer of ['u1', 'someone-else']) {
    const row =
      answer(viewer, false)
        .match(/^<div class="([^"]*)"/)?.[1]
        .split(' ') ?? []

    assert.ok(row.includes('group/post'), viewer)
    assert.ok(row.includes('[container-type:inline-size]'), viewer)
  }
})

const mentioning = (text: string, mentions?: { id: string; displayName: string }[]) =>
  renderToStaticMarkup(
    <ChannelMessage
      message={
        {
          id: 'm3',
          role: 'user',
          parts: [{ type: 'text', text }],
          createdAt: '2026-11-18T09:00:00Z',
          metadata: {
            version: 1,
            sender: { type: 'user', id: 'u1', displayName: 'Mei' },
            source: 'nuphos',
            sentAt: '2026-11-18T09:00:00Z',
            mentions,
          },
        } as unknown as AgentPersistedMessage
      }
      at={0}
      first
      fresh={false}
      viewerId="viewer"
      teamId="t"
      links={{
        channelId: 'c',
        renderLink: (href, children) => <a href={href}>{children}</a>,
        agentMentions: [{ id: 'agent:bot-1', displayName: '測試助手' }],
      }}
      onOpenBot={() => {}}
    />,
  )

test("a post addressing the chat's agent links its @Name as that agent", () => {
  assert.match(mentioning('@測試助手 say hello'), /href="#mention:agent%3Abot-1"/)
})

test('a person keeps a name the chat’s agent shares', () => {
  const markup = mentioning('@測試助手 hi', [{ id: 'u2', displayName: '測試助手' }])

  assert.match(markup, /href="#mention:u2"/)
  assert.doesNotMatch(markup, /agent%3A/)
})

test('a post shows its reactions under the bubble, apart from any answer', () => {
  const markup = renderToStaticMarkup(
    <ChannelMessage
      message={
        {
          ...botPost,
          reactions: [{ emoji: '👀', by: [{ type: 'user', id: 'u1', name: 'Mei' }] }],
        } as AgentPersistedMessage
      }
      at={0}
      first
      fresh={false}
      viewerId="viewer"
      teamId="t"
      links={{ channelId: 'c', renderLink: (_, children) => children }}
    />,
  )

  assert.match(markup, /data-reactions=""/)
  assert.match(markup, /aria-label="Mei reacted with 👀"/)
  // A viewer who may not reply may not react either: the chip only shows.
  assert.doesNotMatch(markup, /Add reaction/)
  assert.match(markup, /disabled=""/)
})

test('Reply and Add reaction share one compact group on either side of a post', () => {
  const container = new Window().document.createElement('div')

  for (const mine of [false, true]) {
    for (const text of [false, true]) {
      const message = {
        ...botPost,
        parts: text
          ? botPost.parts
          : [{ type: 'transfer-upload', groupId: 'u1', files: [{ fileName: 'a.txt' }] }],
        metadata: {
          version: 1,
          sender: { type: 'user', id: 'u1', displayName: 'Mei' },
          source: 'nuphos',
          sentAt: botPost.createdAt,
        },
      } as AgentPersistedMessage
      const viewer = { id: mine ? 'u1' : 'viewer', name: 'Vita' } as UserInfo
      const markup = renderToStaticMarkup(
        <CurrentUserContext.Provider value={viewer}>
          <ChannelMessage
            message={message}
            at={0}
            first
            fresh={false}
            viewerId={viewer.id}
            teamId="t"
            links={{ channelId: 'c', renderLink: (_, children) => children }}
            onReply={() => {}}
          />
        </CurrentUserContext.Provider>,
      )

      container.innerHTML = markup
      const group = container.querySelector('button[aria-label="Reply"]')?.parentElement

      assert.ok(group?.querySelector('button[aria-label="Add reaction"]'))
      assert.ok(group.classList.contains('gap-1'))
      assert.equal(group.classList.contains('flex-row-reverse'), mine)
      assert.equal(group.classList.contains('absolute'), text)
      if (text) assert.ok(group.classList.contains(mine ? 'right-full' : 'left-full'))
    }
  }
})

test("an agent's table leaves the bubble and a person's stays inside it", () => {
  const text = 'Before.\n\n| Service | Owner |\n| --- | --- |\n| compress-api | Richard |\n\nAfter.'
  const bubbles = '.user-message-bubble, .rounded-tl-md'
  const render = (sender: { type: 'user' | 'agent'; id: string; displayName: string }) => {
    const { document } = new Window()

    document.body.innerHTML = renderToStaticMarkup(
      <ChannelMessage
        message={
          {
            ...botPost,
            parts: [{ type: 'text', text }],
            metadata: {
              ...botPost.metadata,
              sender,
              // A Bot's source would read a person's post as an agent's.
              source: sender.type === 'user' ? 'nuphos' : 'agent.thread',
            },
          } as AgentPersistedMessage
        }
        at={0}
        first
        fresh={false}
        viewerId="viewer"
        teamId="t"
        links={{ channelId: 'c', renderLink: (_, children) => children }}
        onOpenBot={() => {}}
      />,
    )

    return document.body
  }

  const agent = render({ type: 'agent', id: 'bot-1', displayName: 'Scribe' })

  assert.equal(agent.querySelectorAll('table').length, 1)
  assert.equal(agent.querySelector('table')?.closest(bubbles), null)
  // The prose on either side keeps a bubble of its own.
  assert.deepEqual(
    [...agent.querySelectorAll(bubbles)].map((bubble) => bubble.textContent.trim()),
    ['Before.', 'After.'],
  )

  for (const id of ['viewer', 'someone-else']) {
    const person = render({ type: 'user', id, displayName: 'Mei' })

    assert.equal(person.querySelectorAll('table').length, 1, id)
    assert.ok(person.querySelector('table')?.closest(bubbles), id)
  }
})
