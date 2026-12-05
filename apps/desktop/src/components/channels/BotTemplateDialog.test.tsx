import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

type Step = () => Promise<unknown>
type Target = { runtimeId: string }

// Each call to the import API takes the next scripted answer.
let chooses: Step[] = []
let applies: Step[] = []
// What the backend recorded: the items of the last apply that returned.
let recorded = [{ kind: 'bot', state: 'pending' }]
const chosen: { runtimeId: string; copyId: string }[] = []

// Whether the first runtime sits on a paused instabox Box, and the calls in the order they came.
let paused = false
const calls: string[] = []

const runtime = (id: string) => ({
  id,
  provider: 'claude',
  label: id,
  status: 'active',
  local:
    paused && id === 'first'
      ? { online: false, deviceLabel: 'Box', box: { provider: 'instabox' } }
      : undefined,
})
const preview = (items: { kind: string; state: string; error?: string }[]) => ({
  id: 'preview',
  running: false,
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
      chosen.push({ runtimeId: target.runtimeId, copyId })
      calls.push('choose')

      return next(chooses)
    },
    atlasGetRuntimeInstanceStatus: (_team: string, id: string, wake: boolean) => {
      calls.push(`status ${id} ${wake ? 'wake' : ''}`.trim())

      return Promise.resolve({ online: true })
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
mock.module('../agent/panel/useNewConversationRuntime', () => ({
  useNewConversationRuntime: () => ({
    newConversationRuntime: runtime('first'),
    runtimeInstances: [runtime('first'), runtime('second')],
    runtimeQuotas: new Map(),
    runtimeInstancesLoading: false,
    runtimeInstancesError: null,
  }),
}))
// The composer's list, reduced to what the dialog hands it: one button per runtime.
mock.module('../agent/panel/RuntimeSelector', () => ({
  RuntimeSelector: ({
    options,
    selectDisabled,
    onSelect,
  }: {
    options: { id: string }[]
    selectDisabled?: boolean
    onSelect: (id: string) => void
  }) =>
    createElement(
      'div',
      null,
      options.map((option) =>
        createElement(
          'button',
          {
            key: option.id,
            type: 'button',
            'data-runtime': option.id,
            disabled: selectDisabled,
            onClick: () => onSelect(option.id),
          },
          option.id,
        ),
      ),
    ),
}))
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
  calls.length = 0
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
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
const pick = (id: string) =>
  act(async () => (container.querySelector(`[data-runtime="${id}"]`) as HTMLElement).click())
const locked = () =>
  (container.querySelector('[data-runtime="second"]') as HTMLButtonElement).disabled

test('a first try refused before any preview unlocks the runtime for a fresh attempt', async () => {
  chooses = [refused, () => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }]))]
  applies = [() => Promise.reject(new Error('stop here'))]

  await add()
  assert.equal(locked(), false)
  await pick('second')
  await add()
  assert.equal(chosen[1]!.runtimeId, 'second')
  assert.notEqual(chosen[1]!.copyId, chosen[0]!.copyId)
})

test('a try that fails after applying keeps the runtime and its copy for the retry', async () => {
  chooses = [() => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }]))]
  applies = [() => Promise.resolve(preview([{ kind: 'bot', state: 'failed', error: 'no skills' }]))]

  await add()
  assert.equal(locked(), true)
  assert.ok(container.textContent?.includes('no skills'))
})

test('a retry refused before its preview stays on the runtime an earlier try applied to', async () => {
  chooses = [() => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }])), refused]
  applies = [() => Promise.resolve(preview([{ kind: 'bot', state: 'failed', error: 'no skills' }]))]

  await add()
  await add('Retry')
  assert.equal(chosen[1]!.copyId, chosen[0]!.copyId)
  assert.equal(locked(), true)
})

test('an apply that dies before recording its Bot stays on the runtime', async () => {
  // The stored item can still read pending while the Bot exists.
  chooses = [() => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }]))]
  applies = [() => Promise.reject(new Error('connection lost'))]

  await add()
  assert.equal(locked(), true)
})

test('adding to a paused Box resumes it before the template is staged', async () => {
  paused = true
  await pick('first') // renders again, now with the paused Box
  chooses = [() => Promise.resolve(preview([{ kind: 'bot', state: 'pending' }]))]
  applies = [() => Promise.reject(new Error('stop here'))]

  try {
    await add()
  } finally {
    paused = false
  }
  assert.deepEqual(calls, ['status first wake', 'choose'])
})
