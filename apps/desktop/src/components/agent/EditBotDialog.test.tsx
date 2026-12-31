import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const PHOTO = 'https://lh3.googleusercontent.com/a/pip'
const calls: unknown[][] = []
const read: string[] = []
let offered: readonly string[] = []

mock.module('../../api', () => ({
  api: {
    agentSetBotInstructions: (...args: unknown[]) => {
      calls.push(['instructions', ...args])

      return Promise.resolve({ instructions: args[1] })
    },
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
mock.module('../ui/toast', () => ({
  toast: { apiError: (...args: unknown[]) => calls.push(['error', ...args]) },
}))
mock.module('../Modal', () => ({
  Modal: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))
// The General page as one button that uploads a cropped photo.
mock.module('./EditBotPages', () => ({
  AdvancedPage: ({
    instructions,
    onInstructionsChange,
  }: {
    instructions: string
    onInstructionsChange: (instructions: string) => void
  }) =>
    createElement(
      'button',
      { type: 'button', onClick: () => onInstructionsChange('My edit.') },
      `Instructions: ${instructions}`,
    ),
  GeneralPage: ({
    faces,
    onUpload,
  }: {
    faces: readonly string[]
    onUpload: (image: Uint8Array) => Promise<void>
  }) => {
    offered = faces

    return createElement(
      'button',
      { type: 'button', onClick: () => void onUpload(new Uint8Array([1, 2, 3])) },
      'Upload photo',
    )
  },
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
const { QueryClientProvider } = await import('@tanstack/react-query')
const { queryClient } = await import('../../lib/query/client')
const { queryKeys } = await import('../../lib/query/keys')

// The listing is what each test puts in the cache; nothing fetches it.
queryClient.setDefaultOptions({ queries: { enabled: false } })
const list = (instructions: string) =>
  queryClient.setQueryData(queryKeys.agentSessions('team'), [{ sessionId: 'pip', instructions }])
const dialog = (onClose: () => void) =>
  createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(EditBotDialog, { sessionId: 'pip', teamId: 'team', title: 'Pip', onClose }),
  )

test('Save after uploading a photo keeps the photo, not the character it replaced', async () => {
  receiveAgentAvatars([{ sessionId: 'pip', avatar: '07-ada' }], Date.now())
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  let closed = false

  await act(async () => {
    root.render(
      dialog(() => {
        closed = true
      }),
    )
  })
  const upload = [...container.querySelectorAll('button')].find((button) =>
    button.textContent.includes('Upload photo'),
  )

  await act(async () => upload?.click())
  assert.equal(agentAvatarPick('pip'), PHOTO)
  assert.ok(!offered.includes(PHOTO), 'a photo is not offered as a character')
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

test('newer listed instructions show until the owner edits them, then the edit is saved', async () => {
  calls.length = 0
  list('Old text.')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((each) => each.textContent.includes(label))
  // The cache tells its observers on a later tick.
  const listed = (instructions: string) =>
    act(async () => {
      list(instructions)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

  await act(async () => root.render(dialog(() => {})))
  // The personality is read while Advanced, which shows it, is open.
  await act(async () => button('Advanced')?.click())
  await listed('Keep every answer short.')
  // Read once typing pauses.
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)))
  assert.equal(read.at(-1), 'Keep every answer short.')
  await act(async () => button('Instructions:')?.click())
  await listed('Written elsewhere.')
  assert.equal(button('Instructions:')?.textContent, 'Instructions: My edit.')
  await act(async () => {
    container
      .querySelector('form')
      ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
  })
  assert.deepEqual(calls, [['instructions', 'pip', 'My edit.', 'team']])
  await act(async () => root.unmount())
})
