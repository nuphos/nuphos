import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement, createRef } from 'react'

import type { TeamDirectoryMember } from '../../api/bot-directory-types'

const TEAM = '0123456789abcdef01234567'

const avery: TeamDirectoryMember = {
  id: 'avery',
  name: 'Avery',
  email: 'avery@example.com',
  avatarURL: '',
  bots: [{ sessionId: 'pixel', name: 'Pixel', avatar: '', public: true }],
}

/** An error from the backend as it crosses IPC (electron/atlas/error.ts). */
const refused = new Error(
  `Error invoking remote method 'agent:listConversations': Error: __ATLAS_API_ERROR__${JSON.stringify({ code: 'forbidden', message: 'Not a member of this team' })}`,
)

// #7949: what failed to open from a teammate's Bot in ⌘K is the viewer's chat with it, not a task.
test("a teammate's Bot whose chat cannot be opened from search says the chat failed to open", async () => {
  const { Window } = await import('happy-dom')
  const dom = new Window()
  const api = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name === 'agentListConversations'
          ? () => Promise.reject(refused)
          : name.startsWith('on')
            ? () => () => {}
            : () => new Promise(() => {}),
    },
  )

  Object.assign(dom, { api })
  const values = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { toastManager } = await import('../ui/toast')
  const { SearchResults } = await import('./SearchResults')
  const add = toastManager.add.bind(toastManager)
  const shown: unknown[] = []
  const opened: string[] = []
  const container = dom.document.createElement('div') as unknown as HTMLElement
  const root = createRoot(container)

  toastManager.add = (options) => {
    shown.push(options.title)

    return ''
  }
  try {
    await act(async () => {
      root.render(
        createElement(SearchResults, {
          teamId: TEAM,
          userId: 'viewer',
          teamName: 'Team',
          mode: 'people',
          query: 'pixel',
          owner: null,
          inputRef: createRef<HTMLInputElement>(),
          pending: false,
          loadPeople: () => Promise.resolve([avery]),
          onChoosePerson: () => {},
          onOpen: (sessionId) => opened.push(sessionId),
          onCommand: () => {},
        }),
      )
    })
    const pixel = [...container.querySelectorAll('[role="option"]')].find((row) =>
      row.textContent?.includes('Pixel'),
    )

    assert.ok(pixel, 'the Bot is listed')
    await act(async () => {
      ;(pixel as HTMLElement).click()
      await new Promise((done) => setTimeout(done, 0))
    })

    assert.deepEqual(opened, [])
    assert.deepEqual(shown, ['Failed to open chat'])
  } finally {
    toastManager.add = add
    await act(async () => {
      root.unmount()
    })
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
