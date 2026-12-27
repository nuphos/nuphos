import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const PHOTO = 'https://lh3.googleusercontent.com/a/pip'
const calls: unknown[][] = []
const read: string[] = []
let rows: { sessionId: string; instructions: string }[] = []

mock.module('../../api', () => ({
  api: {
    agentResolveBotPersona: (instructions: string) => {
      read.push(instructions)

      return Promise.resolve({ current: null, overBy: {} })
    },
    agentUploadConversationAvatar: (...args: unknown[]) => {
      calls.push(['upload', ...args])

      return Promise.resolve({ avatar: PHOTO })
    },
    agentSetConversationAvatar: (...args: unknown[]) => {
      calls.push(['character', ...args])

      return Promise.resolve()
    },
    agentRenameConversation: (...args: unknown[]) => {
      calls.push(['rename', ...args])

      return Promise.resolve({ title: args[1] })
    },
  },
}))
mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))
mock.module('./useTeamDirectory', () => ({ useTeamDirectory: () => null }))
mock.module('../sidebar/agentSessions', () => ({
  setChatInstructions: () => Promise.resolve(),
  useAgentSessions: () => ({ data: rows }),
}))
mock.module('../ui/toast', () => ({
  toast: { apiError: (...args: unknown[]) => calls.push(['error', ...args]) },
}))
mock.module('../Modal', () => ({
  Modal: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))
// The General page as one button that uploads a cropped photo.
mock.module('./EditBotPages', () => ({
  AdvancedPage: () => null,
  GeneralPage: ({ onUpload }: { onUpload: (image: Uint8Array) => Promise<void> }) =>
    createElement(
      'button',
      { type: 'button', onClick: () => void onUpload(new Uint8Array([1, 2, 3])) },
      'Upload photo',
    ),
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
const { agentAvatarPick, receiveAgentAvatars } = await import('../../lib/agentAvatarChoices')
const { EditBotDialog } = await import('./EditBotDialog')

test('Save after uploading a photo keeps the photo, not the character it replaced', async () => {
  receiveAgentAvatars([{ sessionId: 'pip', avatar: '07-ada' }], Date.now())
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  let closed = false

  await act(async () => {
    root.render(
      createElement(EditBotDialog, {
        sessionId: 'pip',
        teamId: 'team',
        title: 'Pip',
        onClose: () => {
          closed = true
        },
      }),
    )
  })
  const upload = [...container.querySelectorAll('button')].find((button) =>
    button.textContent.includes('Upload photo'),
  )

  await act(async () => upload?.click())
  assert.equal(agentAvatarPick('pip'), PHOTO)
  await act(async () => {
    container
      .querySelector('form')
      ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
  })
  assert.ok(closed)
  assert.deepEqual(calls, [['upload', 'pip', new Uint8Array([1, 2, 3]), 'team']])
  assert.equal(agentAvatarPick('pip'), PHOTO)
  await act(async () => root.unmount())
})

test('instructions listed after the dialog opened replace the older ones it opened with', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const open = () =>
    act(async () => {
      root.render(
        createElement(EditBotDialog, {
          sessionId: 'pip',
          teamId: 'team',
          title: 'Pip',
          onClose: () => {},
        }),
      )
    })

  rows = [{ sessionId: 'pip', instructions: '' }]
  await open()
  rows = [{ sessionId: 'pip', instructions: 'Keep every answer short.' }]
  await open()
  assert.equal(read.at(-1), 'Keep every answer short.')
  await act(async () => root.unmount())
})
