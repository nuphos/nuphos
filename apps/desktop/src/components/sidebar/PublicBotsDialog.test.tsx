import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { TeamDirectoryMember } from '../../api/bot-directory-types'
import type { ReactNode } from 'react'

const asked: unknown[][] = []
let directory: TeamDirectoryMember[] | undefined

mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))
mock.module('../agent/useTeamDirectory', () => ({ useTeamDirectory: () => directory }))
mock.module('../agent/PersonFace', () => ({ PersonFace: () => null }))
mock.module('../Avatar', () => ({ Avatar: () => null }))
mock.module('../channels/botChannel', () => ({
  openChatWithBot: (...args: unknown[]) => {
    asked.push(args)

    return Promise.resolve('bot-dm')
  },
}))
mock.module('../ui/toast', () => ({ toast: { apiError: () => null } }))
mock.module('../Modal', () => ({
  Modal: ({ children, title }: { children: ReactNode; title: string }) =>
    createElement('div', { 'data-modal': title }, children),
}))

const { PublicBotsDialog } = await import('./PublicBotsDialog')

const member = (id: string, name: string, bots: TeamDirectoryMember['bots']) => ({
  id,
  name,
  email: `${id}@example.com`,
  avatarURL: '',
  bots,
})

async function mount() {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const opened: string[] = []

  await act(async () =>
    createRoot(container as unknown as HTMLElement).render(
      createElement(PublicBotsDialog, {
        teamId: 'team',
        title: 'Add a public Bot',
        onClose: () => null,
        onOpened: (id: string) => opened.push(id),
      }),
    ),
  )

  return { container, opened }
}

test('lists teammates’ public Bots with their owners, and one click opens the chat', async () => {
  directory = [
    member('ann', 'Ann', [
      { sessionId: 'ann-public', name: 'Helper', avatar: '', public: true },
      { sessionId: 'ann-private', name: 'Diary', avatar: '', public: false },
    ]),
    member('me', 'Me', [{ sessionId: 'my-public', name: 'Mine', avatar: '', public: true }]),
  ]
  const { container, opened } = await mount()
  const rows = [...container.querySelectorAll('[data-public-bot]')]

  // A private Bot is never listed, and the viewer's own are already in Bots.
  assert.deepEqual(
    rows.map((row) => [row.getAttribute('data-public-bot'), row.textContent]),
    [['ann-public', 'HelperAnn']],
  )
  assert.ok(container.textContent.includes('The Bot’s owner can view this chat.'))
  await act(async () => (rows[0] as unknown as HTMLElement).click())
  // The chat the viewer already has with the Bot, or a new one: `openChatWithBot` decides.
  assert.deepEqual(asked, [['team', 'ann-public']])
  assert.deepEqual(opened, ['bot-dm'])
})

test('says so when no teammate has a public Bot', async () => {
  directory = [member('ann', 'Ann', [])]
  const { container } = await mount()

  assert.equal(container.querySelector('[data-public-bot]'), null)
  assert.ok(container.textContent.includes('No teammate has made a Bot public yet.'))
})
