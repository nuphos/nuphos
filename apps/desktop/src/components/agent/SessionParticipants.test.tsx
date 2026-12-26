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

const directory = [
  {
    id: 'mate',
    name: 'Lin',
    email: 'lin@example.com',
    avatarURL: '',
    bots: [{ sessionId: 'mate-bot', name: 'Pixel', avatar: '07-ada', public: true }],
  },
]

mock.module('./useTeamDirectory', () => ({
  useTeamDirectory: (_team: string, enabled = true) => (enabled ? directory : undefined),
}))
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

/** The Members panel of a group chat, where the viewer's Scout and Lin's Pixel can be added. */
async function openMembers() {
  const { queryClient } = await import('../../lib/query/client')
  const { queryKeys } = await import('../../lib/query/keys')
  const own = { sessionId: 'own-bot', title: 'Scout', avatar: '05-rembrandt', isOwner: true }

  queryClient.setQueryData(queryKeys.agentSessions('team'), [own])
  shareable = true
  participants = []
  const view = await render({ ownerId: 'owner', agents: [] })
  const click = (selector: string) =>
    act(async () => {
      const button = view.document.querySelector<HTMLButtonElement>(selector)

      assert.ok(button, selector)
      button.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

  await click('button[title="Members"]')

  return {
    pick: (title: string) => click(`button[aria-pressed][title="${title}"]`),
    shows: (text: string) => (view.document.body.textContent ?? '').includes(text),
    regions: () => [...view.document.body.querySelectorAll('[role="status"][aria-live="polite"]')],
    close: async () => {
      await view.unmount()
      queryClient.clear()
    },
  }
}

const OWNER_NOTE = 'The Bot’s owner can view this chat.'
const APPROVAL_NOTE = 'Anything that needs approval still waits for you in its own chat.'

test("adding a teammate's Bot from Members tells that its owner can read the chat", async () => {
  const { pick, shows, close } = await openMembers()

  try {
    await pick('Lin')
    await pick('Scout')
    assert.equal(shows(OWNER_NOTE), false, 'people and your own Bot')
    await pick('Pixel · Lin')
    assert.equal(shows(OWNER_NOTE), true, "a teammate's Bot")
    await pick('Pixel · Lin')
    assert.equal(shows(OWNER_NOTE), false, 'unpicked again')
  } finally {
    await close()
  }
})

test('Members says approvals wait for you only while your own Bot is picked', async () => {
  const { pick, shows, close } = await openMembers()

  try {
    assert.equal(shows(APPROVAL_NOTE), false, 'nothing picked')
    await pick('Lin')
    assert.equal(shows(APPROVAL_NOTE), false, 'a person')
    await pick('Pixel · Lin')
    assert.equal(shows(APPROVAL_NOTE), false, "a teammate's Bot")
    await pick('Scout')
    assert.equal(shows(APPROVAL_NOTE), true, "your own Bot beside a teammate's")
    assert.equal(shows(OWNER_NOTE), true, 'both notes')
    await pick('Pixel · Lin')
    assert.equal(shows(APPROVAL_NOTE), true, 'your own Bot')
    await pick('Scout')
    assert.equal(shows(APPROVAL_NOTE), false, 'unpicked again')
  } finally {
    await close()
  }
})

test('the approval line fills a live region that was there before the pick', async () => {
  const { pick, regions, close } = await openMembers()
  const filled = () => regions().filter((region) => region.textContent?.includes(APPROVAL_NOTE))

  try {
    const before = regions()

    assert.ok(before.length > 0, 'a region is there with nothing picked')
    assert.ok(
      before.every((region) => !region.textContent && region.className === 'sr-only'),
      'empty and out of the layout',
    )
    await pick('Scout')
    const [region, ...others] = filled()

    assert.ok(region && before.includes(region), 'the line is in a region that was there')
    assert.equal(others.length, 0, 'once')
    assert.equal(region.classList.contains('sr-only'), false, 'and visible')
    await pick('Pixel · Lin')
    assert.equal(filled()[0] === region, true, "the same region beside a teammate's Bot")
    await pick('Pixel · Lin')
    await pick('Scout')
    assert.equal(regions().includes(region) && region.textContent === '', true, 'unpicked again')
  } finally {
    await close()
  }
})
