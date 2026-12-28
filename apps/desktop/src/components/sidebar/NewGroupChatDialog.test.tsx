import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const calls: unknown[][] = []
const toasts: string[] = []
const failing = { dm: false, create: false }

mock.module('../../api', () => ({
  api: {
    atlasListTeamMembers: () =>
      Promise.resolve([
        { id: 'me', name: 'Me', email: 'me@example.com' },
        { id: 'richard', name: 'Richard', email: 'richard@example.com' },
      ]),
    agentCreateChannel: (...args: unknown[]) => {
      calls.push(['create', ...args])

      return failing.create
        ? Promise.reject(new Error('create failed'))
        : Promise.resolve({ sessionId: 'made-group' })
    },
    agentInviteConversationParticipants: (...args: unknown[]) => {
      calls.push(['invite', ...args])

      return Promise.resolve({ participants: [], generalAccess: 'none' })
    },
    agentAddChannelAgent: (...args: unknown[]) => {
      calls.push(['agent', ...args])

      return Promise.resolve()
    },
  },
}))
mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))
mock.module('../agent/useTeamDirectory', () => ({ useTeamDirectory: () => [] }))
mock.module('../agent/channelPeople', () => ({
  addableAgents: () => [{ id: 'support-bot', name: 'Support Lead', email: '', agent: {} }],
  teammateBots: () => [
    { id: 'sre-bot', name: 'SRE Bot · Yuanlin', email: 'yuanlin@example.com', agent: {} },
  ],
}))
mock.module('../channels/botChannel', () => ({
  openChatWithBot: (...args: unknown[]) => {
    calls.push(['dm', ...args])

    return failing.dm ? Promise.reject(new Error('dm failed')) : Promise.resolve('bot-dm')
  },
}))
mock.module('../channels/channelKind', () => ({ markChannel: () => null }))
mock.module('../ui/toast', () => ({
  toast: { apiError: (title: string) => void toasts.push(title) },
}))
mock.module('../Modal', () => ({
  Modal: ({ children, title }: { children: ReactNode; title: string }) =>
    createElement('div', { 'data-modal': title }, children),
}))
// The picker as one button per person, so a test can pick by name.
mock.module('../agent/TeammatePicker', () => ({
  TeammatePicker: ({
    invitable,
    onToggle,
  }: {
    invitable: { id: string; name: string }[]
    onToggle: (member: { id: string; name: string }) => void
  }) =>
    createElement(
      'div',
      null,
      invitable.map((member) =>
        createElement(
          'button',
          {
            key: member.id,
            type: 'button',
            'data-pick': member.id,
            onClick: () => onToggle(member),
          },
          member.name,
        ),
      ),
    ),
}))

const { NewGroupChatDialog } = await import('./NewGroupChatDialog')

async function mount() {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const opened: string[] = []
  let closed = 0

  await act(async () =>
    root.render(
      createElement(NewGroupChatDialog, {
        teamId: 'team',
        onClose: () => closed++,
        onCreated: (id: string) => opened.push(id),
      }),
    ),
  )
  const el = (selector: string) => container.querySelector(selector) as unknown as HTMLElement

  return {
    opened,
    closed: () => closed,
    click: (selector: string) => act(async () => el(selector).click()),
    type: (value: string) =>
      act(async () => {
        const input = el('input[aria-label="Group chat name"]') as HTMLInputElement
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
          ?.set as (v: string) => void

        setter.call(input, value)
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
      }),
    has: (selector: string) => container.querySelector(selector) !== null,
    tellsOwner: () => container.textContent.includes('The Bot’s owner can view this chat.'),
    unmount: async () => {
      await act(() => root.unmount())
      await dom.happyDOM.close()
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}

test('Create makes the chat with its name and members, then opens it', async () => {
  calls.length = 0
  const ui = await mount()

  try {
    // The viewer is in every chat they make, so they are not offered.
    assert.equal(ui.has('[data-pick="me"]'), false)
    await ui.type('  Launch  ')
    await ui.click('[data-pick="richard"]')
    await ui.click('[data-pick="support-bot"]')
    assert.deepEqual(calls, [])
    await ui.click('button[type="submit"]')
    assert.deepEqual(calls, [
      ['create', 'team', true, 'Launch'],
      ['invite', 'made-group', 'team', ['richard'], false],
      ['agent', 'made-group', 'team', 'support-bot'],
    ])
    assert.deepEqual(ui.opened, ['made-group'])
  } finally {
    await ui.unmount()
  }
})

test('an empty name leaves the chat to be called by its members', async () => {
  calls.length = 0
  const ui = await mount()

  try {
    await ui.click('button[type="submit"]')
    assert.deepEqual(calls, [['create', 'team', true, '']])
    assert.deepEqual(ui.opened, ['made-group'])
  } finally {
    await ui.unmount()
  }
})

test('a teammate Bot in a group chat tells that its owner can read it, until it is unpicked', async () => {
  const ui = await mount()

  try {
    await ui.click('[data-pick="richard"]')
    assert.equal(ui.tellsOwner(), false, 'people alone')
    await ui.click('[data-pick="sre-bot"]')
    assert.equal(ui.tellsOwner(), true, 'with a teammate, unnamed')
    await ui.type('Launch')
    assert.equal(ui.tellsOwner(), true, 'with a teammate, named')
    await ui.click('[data-pick="richard"]')
    assert.equal(ui.tellsOwner(), true, 'alone, named')
    await ui.click('[data-pick="sre-bot"]')
    await ui.click('[data-pick="support-bot"]')
    assert.equal(ui.tellsOwner(), false, 'your own Bot, named')
  } finally {
    await ui.unmount()
  }
})

test('Cancel creates nothing', async () => {
  calls.length = 0
  const ui = await mount()

  try {
    await ui.type('Launch')
    await ui.click('[data-pick="richard"]')
    await ui.click('[data-cancel]')
    assert.deepEqual(calls, [])
    assert.equal(ui.closed(), 1)
    assert.deepEqual(ui.opened, [])
  } finally {
    await ui.unmount()
  }
})

test('one teammate Bot and nothing else opens a 1:1 chat with it, telling the owner can read it', async () => {
  calls.length = 0
  const ui = await mount()

  try {
    assert.equal(ui.tellsOwner(), false)
    await ui.click('[data-pick="sre-bot"]')
    assert.equal(ui.tellsOwner(), true)
    await ui.click('button[type="submit"]')
    assert.deepEqual(calls, [['dm', 'team', 'sre-bot']])
    assert.deepEqual(ui.opened, ['bot-dm'])
  } finally {
    await ui.unmount()
  }
})

test('your own Bot opens a 1:1 chat without the owner notice', async () => {
  calls.length = 0
  const ui = await mount()

  try {
    await ui.click('[data-pick="support-bot"]')
    assert.equal(ui.tellsOwner(), false)
    await ui.click('button[type="submit"]')
    assert.deepEqual(calls, [['dm', 'team', 'support-bot']])
  } finally {
    await ui.unmount()
  }
})

test('a name, or a second pick, keeps it a group chat', async () => {
  calls.length = 0
  const ui = await mount()

  try {
    await ui.type('Launch')
    await ui.click('[data-pick="sre-bot"]')
    await ui.click('button[type="submit"]')
    assert.deepEqual(calls, [
      ['create', 'team', true, 'Launch'],
      ['agent', 'made-group', 'team', 'sre-bot'],
    ])
  } finally {
    await ui.unmount()
  }
})

test('a Bot whose 1:1 chat fails to open says the chat failed to open', async () => {
  calls.length = 0
  toasts.length = 0
  failing.dm = true
  const ui = await mount()

  try {
    await ui.click('[data-pick="sre-bot"]')
    await ui.click('button[type="submit"]')
    assert.deepEqual(calls, [['dm', 'team', 'sre-bot']])
    assert.deepEqual(toasts, ['Failed to open chat'])
    assert.deepEqual(ui.opened, [])
  } finally {
    failing.dm = false
    await ui.unmount()
  }
})

test('a group chat that fails to be made says so', async () => {
  calls.length = 0
  toasts.length = 0
  failing.create = true
  const ui = await mount()

  try {
    await ui.type('Launch')
    await ui.click('[data-pick="sre-bot"]')
    await ui.click('button[type="submit"]')
    assert.deepEqual(toasts, ['Could not create the group chat'])
    assert.deepEqual(ui.opened, [])
  } finally {
    failing.create = false
    await ui.unmount()
  }
})
