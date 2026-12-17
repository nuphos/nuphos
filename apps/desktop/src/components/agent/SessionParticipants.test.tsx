import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentConversationParticipant, ChannelAgent } from '../../api/agent-types'

let shareable: boolean | undefined
let participants: AgentConversationParticipant[] = [
  { id: 'owner', name: 'Ada', email: '', avatarURL: '', isOwner: true, role: 'owner' },
]
const teamMembers = [
  { id: 'owner', name: 'Ada', email: 'ada@example.com', avatarURL: '' },
  { id: 'mate', name: 'Lin', email: 'lin@example.com', avatarURL: '' },
]

mock.module('../../api.ts', () => ({
  api: {
    agentGetConversationParticipants: async () => ({
      generalAccess: 'none',
      ...(shareable === undefined ? {} : { shareable }),
      participants,
    }),
    atlasListTeamMembers: async () => teamMembers,
  },
}))

mock.module('./useTeamDirectory', () => ({ useTeamDirectory: () => {} }))
mock.module('../ui/toast', () => ({ toast: { apiError: () => {} } }))

const dom = new Window()
// The app's modules read browser globals as they load: every one the window has, once.
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

async function render(channel?: { agents: ChannelAgent[]; ownerId: string }) {
  const { SessionParticipants } = await import('./SessionParticipants')
  const { createRoot } = await import('react-dom/client')
  const document = dom.document as unknown as Document
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(() =>
    root.render(
      createElement(SessionParticipants, {
        sessionId: 's',
        teamId: 'team',
        currentUserId: 'owner',
        canManage: true,
        ...(channel ? { channel: { ...channel, onAgentsChange: () => {} } } : {}),
      }),
    ),
  )
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

  return {
    container,
    document,
    unmount: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

test('Share shows only on what may be shared, and on servers that do not say', async () => {
  participants = [
    { id: 'owner', name: 'Ada', email: '', avatarURL: '', isOwner: true, role: 'owner' },
  ]
  for (const [value, expected, message] of [
    [true, true, undefined],
    [undefined, true, 'an older server never says, and kept Share'],
    [false, false, 'a Bot or what an agent opened offers no Share'],
  ] as const) {
    shareable = value
    const view = await render()

    assert.equal(view.container.querySelector('[title="Add people"]') !== null, expected, message)
    await view.unmount()
  }
})

test('a Bot DM shows only its two Bots and omits the record owner from members and invitees', async () => {
  shareable = true
  participants = []
  const view = await render({
    ownerId: 'owner',
    agents: [
      { sessionId: 'bot-a', title: 'Release Bot', ownerId: 'owner', avatar: '05-rembrandt' },
      { sessionId: 'bot-b', title: 'QA Bot', ownerId: 'owner', avatar: '07-ada' },
    ],
  })

  try {
    const trigger = view.container.querySelector<HTMLButtonElement>('button[title="Members"]')

    assert.ok(trigger, 'Members trigger renders')
    await act(async () => {
      trigger.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const text = view.document.body.textContent ?? ''

    assert.ok(text.includes('Release Bot'), 'first Bot is listed')
    assert.ok(text.includes('QA Bot'), 'second Bot is listed')
    assert.ok(text.includes('Lin'), 'teammates remain invitable')
    assert.ok(!text.includes('Ada'), 'record owner is neither a member nor an invitee')
  } finally {
    await view.unmount()
  }
})
