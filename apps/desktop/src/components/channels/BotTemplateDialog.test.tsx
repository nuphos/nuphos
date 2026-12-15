import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

type Step = () => Promise<unknown>
type Target = { teamId: string; runtimeId?: string }

// Each call to the import API takes the next scripted answer.
let chooses: Step[] = []
let applies: Step[] = []
// What the backend recorded: the items of the last apply that returned.
let recorded = [{ kind: 'bot', state: 'pending' }]
const chosen: { target: Target; copyId: string }[] = []
// The runtime picked in the dialog's Runtime field; null when there is none to name.
let picked: { id: string; provider: string } | null = null

const preview = (items: { kind: string; state: string; error?: string }[]) => ({
  id: 'preview',
  running: false,
  target: { runtimeId: 'placed', agentRuntime: 'claude' },
  manifest: { bots: [{ key: 'bot' }] },
  items,
})
const refused = () => Promise.reject(new Error('The selected agent is not currently available'))
const next = (steps: Step[]) => {
  const step = steps.shift()

  if (!step) throw new Error('unexpected import call')

  return step()
}

mock.module('../../api', () => ({
  api: {
    agentChooseBotImport: (target: Target, copyId: string) => {
      chosen.push({ target, copyId })

      return next(chooses)
    },
    agentApplyBotImport: () =>
      next(applies).then((result) => {
        recorded = (result as { items: typeof recorded }).items

        return result
      }),
    agentGetBotImportStatus: () => Promise.resolve(preview(recorded)),
    agentSetConversationAvatar: () => Promise.resolve(),
  },
}))
// The card for a team with no runtime is not what these tests are about.
mock.module('./BotImportRuntime', () => ({
  useBotRuntimeCard: () => ({ blocked: false, card: null }),
}))
mock.module('./useBotRuntimeChoice', () => ({
  // Read when Add is pressed, as the field's current pick is.
  useBotRuntimeChoice: () => ({
    get runtime() {
      return picked
    },
    control: {},
    loading: false,
    error: null,
  }),
}))
mock.module('./BotRuntimeField', () => ({ BotRuntimeField: () => null }))
mock.module('./botTemplates', () => ({
  useBotTemplates: () => ({
    data: [
      {
        id: 'helper',
        version: '1.0.0',
        name: 'Helper',
        author: 'Nuphos',
        official: true,
        category: 'Productivity',
        avatar: '01-vermeer-girl.svg',
        summary: '',
        highlights: [],
        examples: [],
        integrations: [],
      },
    ],
    isPending: false,
    isError: false,
  }),
  ipcErrorMessage: (cause: unknown, fallback: string) =>
    cause instanceof Error ? cause.message : fallback,
}))
mock.module('./useChannel', () => ({ loadChannelAhead: () => Promise.resolve() }))
mock.module('../Modal', () => ({
  Modal: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))
mock.module('../agent/BotAvatarImage', () => ({ BotAvatarImage: () => createElement('img') }))

const { BotTemplateDialog } = await import('./BotTemplateDialog')

const dom = new Window()
let restore: () => void = () => {}
let container: HTMLElement
let unmount: () => void = () => {}

beforeEach(async () => {
  chooses = []
  applies = []
  recorded = [{ kind: 'bot', state: 'pending' }]
  chosen.length = 0
  picked = null
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  restore = () => {
    for (const [key, original] of originals)
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
  }
  const { createRoot } = await import('react-dom/client')

  container = dom.document.createElement('div') as unknown as HTMLElement
  dom.document.body.append(container as never)
  const root = createRoot(container)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(BotTemplateDialog, {
          teamId: 'team',
          template: { id: 'helper', version: '1.0.0' },
          onClose: () => {},
          onOpen: () => {},
        }),
      ),
    ),
  )
  unmount = () => act(() => root.unmount())
})

afterEach(() => {
  unmount()
  container.remove()
  restore()
})

const button = (label: string) =>
  [...container.querySelectorAll('button')].find(
    (one) => one.textContent === label,
  ) as HTMLButtonElement
const add = (label = 'Add Bot') => act(async () => button(label).click())

test('a first try refused before any preview starts afresh, asking for no runtime', async () => {
  chooses = [refused, () => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }]))]
  applies = [() => Promise.reject(new Error('stop here'))]

  await add()
  await add('Retry')
  assert.deepEqual(chosen[0]!.target, { teamId: 'team' })
  assert.deepEqual(chosen[1]!.target, { teamId: 'team' })
  assert.notEqual(chosen[1]!.copyId, chosen[0]!.copyId)
})

test('the runtime picked in the dialog is the one the import asks for', async () => {
  picked = { id: 'codex-on-mac', provider: 'codex' }
  chooses = [refused, () => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }]))]
  applies = [() => Promise.reject(new Error('stop here'))]

  await add()
  // Nothing was made yet, so a retry asks for whatever is picked now.
  picked = { id: 'claude-on-box', provider: 'claude' }
  await add('Retry')
  assert.deepEqual(chosen[0]!.target, {
    teamId: 'team',
    runtimeId: 'codex-on-mac',
    agentRuntime: 'codex',
  })
  assert.deepEqual(chosen[1]!.target, {
    teamId: 'team',
    runtimeId: 'claude-on-box',
    agentRuntime: 'claude',
  })
})

test('a try that fails after applying retries its copy on the runtime the server placed it on', async () => {
  chooses = [
    () => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }])),
    () => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }])),
  ]
  applies = [
    () => Promise.resolve(preview([{ kind: 'bot', state: 'failed', error: 'no skills' }])),
    () => Promise.reject(new Error('stop here')),
  ]

  await add()
  assert.ok(container.textContent?.includes('no skills'))
  await add('Retry')
  assert.equal(chosen[1]!.copyId, chosen[0]!.copyId)
  assert.deepEqual(chosen[1]!.target, {
    teamId: 'team',
    runtimeId: 'placed',
    agentRuntime: 'claude',
  })
})

test('a retry refused before its preview stays on the copy an earlier try applied', async () => {
  chooses = [() => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }])), refused, refused]
  applies = [() => Promise.resolve(preview([{ kind: 'bot', state: 'failed', error: 'no skills' }]))]

  await add()
  await add('Retry')
  await add('Retry')
  assert.equal(chosen[1]!.copyId, chosen[0]!.copyId)
  assert.equal(chosen[2]!.copyId, chosen[0]!.copyId)
})

test('an apply that dies before recording its Bot retries the same copy', async () => {
  // The stored item can still read pending while the Bot exists.
  chooses = [() => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }])), refused]
  applies = [() => Promise.reject(new Error('connection lost'))]

  await add()
  await add('Retry')
  assert.equal(chosen[1]!.copyId, chosen[0]!.copyId)
})
