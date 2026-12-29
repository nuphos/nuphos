import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

import type { ChannelMention } from '../../api'
import type { UserInfo } from '../../types'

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

const sessions = await import('../../components/sidebar/agentSessions')

mock.module('../../components/sidebar/agentSessions', () => ({
  ...sessions,
  useAgentSessions: () => ({
    data: [
      { sessionId: 'scribe', avatar: 'fox', agentRuntime: 'claude' },
      {
        sessionId: 'planning',
        kind: 'channel',
        faces: [{ id: 'theirs', name: 'Atlas', agent: { avatar: 'cat', provider: 'codex' } }],
      },
    ],
  }),
}))
mock.module('../../lib/bindingAccess', () => ({ useTeamMembers: () => [] }))
mock.module('../../components/agent/AgentAvatar', () => ({
  AgentAvatar: ({ agentId, avatar, provider }: Record<string, string>) => (
    <i data-face={`${agentId} ${avatar} ${provider}`} />
  ),
}))

const { ChannelMentions } = await import('./ChannelMentions')
const { CurrentUserContext } = await import('../../hooks/useCurrentUser')
const { createRoot } = await import('react-dom/client')

const viewer: UserInfo = {
  id: 'me',
  name: 'Jordan Lee',
  email: 'jordan@example.com',
  username: 'jordan',
}
const mention = (n: number, more: Partial<ChannelMention> = {}): ChannelMention => ({
  channelId: `chat-${String(n)}`,
  title: 'Launch emails',
  messageId: `m${String(n)}`,
  at: new Date().toISOString(),
  sender: { type: 'user', id: 'riley', name: 'Riley Chen' },
  text: '@Jordan Lee can you check the send list?',
  ...more,
})

function draw(mentions: ChannelMention[]) {
  const opened: [string, boolean][] = []
  const host = document.createElement('div')

  document.body.appendChild(host)
  const root = createRoot(host)

  act(() =>
    root.render(
      <CurrentUserContext.Provider value={viewer}>
        <ChannelMentions
          teamId="t"
          mentions={mentions}
          onOpen={(from, reply) => opened.push([from.messageId, reply])}
        />
      </CurrentUserContext.Provider>,
    ),
  )
  const buttons = () => [...host.querySelectorAll('button')]
  const click = (label: string) =>
    act(() =>
      buttons()
        .find((button) => button.textContent?.includes(label))
        ?.click(),
    )

  return {
    host,
    opened,
    click,
    rows: () => buttons().filter((button) => button.textContent === 'Reply').length,
    close: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

test('a row says who, where and what, with the viewer’s name set apart', () => {
  const { host, close } = draw([mention(1)])
  const text = host.textContent ?? ''

  assert.match(text, /Mentioned you1/)
  assert.match(text, /Leaves the Inbox once you reply, or catch up in a group/)
  assert.match(text, /Riley Chenin Launch emails· .*can you check the send list\?/)
  assert.ok([...host.querySelectorAll('span')].some((el) => el.textContent === '@Jordan Lee'))
  close()
})

test('the leaving line, cut off where it is narrow, says it whole on hover', () => {
  const { host, close } = draw([mention(1)])
  const rule = 'Leaves the Inbox once you reply, or catch up in a group'

  assert.equal(host.querySelector(`[title="${rule}"]`)?.textContent, rule)
  close()
})

test('the row opens the message, and Reply opens it with a reply started', () => {
  const { click, opened, close } = draw([mention(1)])

  click('Riley Chen')
  click('Reply')
  assert.deepEqual(opened, [
    ['m1', false],
    ['m1', true],
  ])
  close()
})

test('a chat named after who wrote is not named twice', () => {
  const { host, close } = draw([mention(1, { title: 'Riley Chen' })])

  assert.doesNotMatch(host.textContent ?? '', /in Riley Chen/)
  close()
})

test('the newest three show, the rest on request', () => {
  const { rows, click, close } = draw([1, 2, 3, 4, 5].map((n) => mention(n)))

  assert.equal(rows(), 3)
  click('Show 2 more')
  assert.equal(rows(), 5)
  click('Show less')
  assert.equal(rows(), 3)
  close()
})

test('a Bot wears its face, a teammate’s too where a chat lists it, else its initials', () => {
  const bot = (id: string, name: string) => ({ sender: { type: 'agent' as const, id, name } })
  const { host, close } = draw([
    mention(1, bot('scribe', 'Scribe')),
    mention(2, bot('theirs', 'Atlas')),
    mention(3, bot('unknown', 'Orbit')),
  ])
  const faces = [...host.querySelectorAll('[data-face]')].map((el) => el.getAttribute('data-face'))

  assert.deepEqual(faces, ['scribe fox claude', 'theirs cat codex'])
  assert.match(host.textContent ?? '', /OOrbit|OROrbit/)
  close()
})

test('nothing shows without a mention', () => {
  const { host, close } = draw([])

  assert.equal(host.textContent, '')
  close()
})
