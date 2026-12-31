import assert from 'node:assert/strict'

import { beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentConversation } from '../../api'
import type { BotImportPreview } from '../../api/bot-import-types'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
Reflect.set(dom, 'api', { apiUrlSync: () => 'https://api.example.test' })

const bot = (key: string, name: string) => ({
  key,
  name,
  instructions: 'Help out.',
  memories: [],
  schedules: [],
  manualTasks: [],
  skills: [],
  files: [],
})
const preview: BotImportPreview = {
  id: 'preview',
  digest: 'digest',
  target: { runtimeId: 'box', agentRuntime: 'claude-code' },
  expiresAt: '2030-01-01T00:00:00Z',
  manifest: {
    source: { application: 'grok-bot' },
    bots: [
      {
        ...bot('scout', 'Scout'),
        schedules: [
          {
            key: 'poll',
            name: 'Poll',
            prompt: 'Poll.',
            requestedEnabled: true,
            timeZone: 'UTC',
            schedule: { kind: 'interval', seconds: 90 },
          },
        ],
        manualTasks: [{ name: 'Watch inbox', prompt: 'Watch.', reason: 'Reconnect mail.' }],
      },
      bot('writer', 'Writer'),
    ],
    chats: [],
  },
  items: ['scout', 'writer'].map((key) => ({
    key,
    kind: 'bot' as const,
    sessionId: key,
    state: 'pending' as const,
    warnings: [],
  })),
}
const applied = (running: boolean): BotImportPreview => ({
  ...preview,
  running,
  items: [
    { ...preview.items[0]!, state: 'applied', warnings: ['Reconnect Gmail.'] },
    { ...preview.items[1]!, state: 'failed', error: 'The avatar could not be uploaded.' },
  ],
})

let choose = () => Promise.resolve(preview)
let listed: Partial<AgentConversation>[] = []
let apply = () => Promise.resolve(applied(false))
let provider = 'claude-code'

mock.module('../../api', () => ({
  api: {
    agentChooseBotImport: () => choose(),
    agentApplyBotImport: () => apply(),
    agentListConversations: () => Promise.resolve({ conversations: listed }),
  },
}))
mock.module('../agent/panel/useNewConversationRuntime', () => ({
  useNewConversationRuntime: () => ({
    runtimeInstances: [{ id: 'box', label: 'Box', provider, status: 'active', local: {} }],
    runtimeInstancesLoading: false,
    runtimeInstancesError: null,
  }),
}))

const { BotImportDialog } = await import('./BotImportDialog')
const { QueryClientProvider } = await import('@tanstack/react-query')
const { createQueryClient } = await import('../../lib/query/client')
const { createRoot } = await import('react-dom/client')

const text = () => dom.document.body.textContent ?? ''
const button = (name: string) =>
  [...dom.document.querySelectorAll('button')].find((entry) => entry.textContent === name)

async function click(target: unknown) {
  assert.ok(target)
  await act(async () => (target as HTMLElement).click())
}

async function openReview() {
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: createQueryClient() },
        createElement(BotImportDialog, { teamId: 'team', onClose: () => {}, onOpen: () => {} }),
      ),
    ),
  )
  await click(button('Choose ZIP…'))

  return root
}

beforeEach(() => {
  listed = []
  choose = () => Promise.resolve(preview)
  apply = () => Promise.resolve(applied(false))
  provider = 'claude-code'
})

test('the review keeps warnings outside the fold and toggles a Bot by its name', async () => {
  const root = await openReview()
  const fold = [...dom.document.querySelectorAll('details')]
    .map((entry) => entry.textContent)
    .join('')

  // happy-dom has no layout, so this checks the wrapping class the row's text sits in.
  for (const words of ['Manual setup: Watch inbox', 'Poll · '])
    assert.ok(
      [...dom.document.querySelectorAll('section p')]
        .find((entry) => entry.textContent?.startsWith(words))
        ?.closest('.break-words'),
    )
  assert.match(text(), /Manual setup: Watch inbox/)
  assert.match(text(), /Requires manual setup/)
  assert.match(text(), /Requested active/)
  assert.doesNotMatch(fold, /Manual setup|Requires manual setup|Requested active/)

  assert.ok(button('Import 2'))
  await click([...dom.document.querySelectorAll('label')][1])
  assert.ok(button('Import 1'))
  await click(dom.document.querySelector('[role="checkbox"]'))
  assert.equal(button('Import 0')?.disabled, true)
  await act(() => root.unmount())
})

test('only a Grok Bot export offers to turn on its schedules, others list them as disabled', async () => {
  const scheduleSwitch = () => dom.document.querySelector('[aria-label="Turn on schedules"]')
  let root = await openReview()

  assert.ok(scheduleSwitch())
  await act(() => root.unmount())

  choose = () =>
    Promise.resolve({
      ...preview,
      manifest: { ...preview.manifest, source: { application: 'nuphos-bot' } },
    })
  root = await openReview()
  assert.match(text(), /Poll · .* · Disabled/)
  assert.doesNotMatch(text(), /Requested active/)
  assert.equal(scheduleSwitch(), null)
  await act(() => root.unmount())
})

test('an Orca export says to turn off its automations and offers no schedule switch', async () => {
  choose = () =>
    Promise.resolve({
      ...preview,
      manifest: {
        ...preview.manifest,
        source: { application: 'orca', exportedAt: '2030-01-01T00:00:00Z' },
      },
    })
  const root = await openReview()

  assert.match(text(), /turn off the matching automations in Orca, or they run twice\./)
  assert.match(text(), /Poll · .* · Disabled/)
  assert.equal(dom.document.querySelector('[aria-label="Turn on schedules"]'), null)
  await act(() => root.unmount())
})

test('the results show each outcome and offer Retry only for an incomplete item', async () => {
  const root = await openReview()

  await click(button('Import 2'))
  assert.match(text(), /1 of 2 imported/)
  assert.match(text(), /Reconnect Gmail\./)
  assert.match(text(), /The avatar could not be uploaded\./)
  assert.equal(button('Retry')?.disabled, false)
  // happy-dom has no layout, so this checks the wrapping class each row's text sits in.
  for (const words of ['Scout', 'Reconnect Gmail.', 'The avatar could not be uploaded.'])
    assert.ok(
      [...dom.document.querySelectorAll('section p')]
        .find((entry) => entry.textContent === words)
        ?.closest('.break-words'),
    )
  assert.ok(button('Done'))

  apply = () => Promise.resolve(applied(true))
  await click(button('Retry'))
  assert.match(text(), /Still importing…/)
  assert.equal(button('Retry')?.disabled, true)
  await act(() => root.unmount())
})

test('a failed import is reported beside the pinned action', async () => {
  apply = () => Promise.reject(new Error('This import has expired.'))
  const root = await openReview()

  await click(button('Import 2'))
  const alert = dom.document.querySelector('[role="alert"]')

  assert.match(alert?.textContent ?? '', /This import has expired\./)
  assert.ok(alert?.parentElement?.contains(button('Import 2') ?? null))
  await act(() => root.unmount())
})

test('a runtime other than Claude Code says it will not load the skills being imported', async () => {
  const warning = /doesn’t load imported skills\. Switch the Bot to Claude Code to use them\./
  const [scout, writer] = preview.manifest.bots
  const skilled = { ...scout!, skills: [{ key: 'notes', directory: 'notes' }] }

  choose = () =>
    Promise.resolve({
      ...preview,
      manifest: { ...preview.manifest, bots: [skilled, writer!] },
    })
  let root = await openReview()

  assert.doesNotMatch(text(), warning)
  await act(() => root.unmount())

  provider = 'codex'
  root = await openReview()
  assert.match(text(), /Codex doesn’t load imported skills/)
  assert.match(text(), warning)
  await click([...dom.document.querySelectorAll('label')][0])
  assert.doesNotMatch(text(), warning)
  await act(() => root.unmount())

  choose = () => Promise.resolve(preview)
  root = await openReview()
  assert.doesNotMatch(text(), warning)
  await act(() => root.unmount())
})

test('a Bot that brings schedules warns when one of the same name exists', async () => {
  const warned = () =>
    [...dom.document.querySelectorAll('section')]
      .filter((entry) => entry.textContent?.includes('each task runs twice'))
      .map((entry) => entry.querySelector('label > span')?.textContent)
  const row = (title: string, rest: Partial<AgentConversation> = {}) => ({
    sessionId: `existing-${title}`,
    title,
    avatar: 'face',
    lastActiveAt: '2030-01-01T00:00:00Z',
    ...rest,
  })
  // What the import makes a Trigger from; an interval or an unknown event is left to set up.
  const cron = { kind: 'cron' as const, expression: '0 9 * * *' }

  type Schedule = BotImportPreview['manifest']['bots'][number]['schedules'][number]['schedule']
  const review = async (rows: Partial<AgentConversation>[], schedule: Schedule = cron) => {
    listed = rows
    const [scout, ...others] = preview.manifest.bots
    const bots = [
      { ...scout!, schedules: scout!.schedules.map((entry) => ({ ...entry, schedule })) },
      ...others,
    ]

    choose = () => Promise.resolve({ ...preview, manifest: { ...preview.manifest, bots } })
    const root = await openReview()

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    const names = warned()

    await act(() => root.unmount())

    return names
  }

  // Writer exists too, but brings no schedule.
  assert.deepEqual(await review([row('Scout'), row('Writer')]), ['Scout'])
  assert.deepEqual(await review([row('Other')]), [])
  assert.deepEqual(await review([row('Scout')], { kind: 'event', event: 'gmail.new_message' }), [
    'Scout',
  ])
  assert.deepEqual(await review([row('Scout')], { kind: 'interval', seconds: 900 }), [])
  assert.deepEqual(await review([row('Scout')], { kind: 'event', event: 'slack.new_message' }), [])
  // Not a Bot, an archived one, and the one this very batch creates.
  assert.deepEqual(
    await review([
      row('Scout', { avatar: undefined }),
      row('Scout', { archivedAt: '2030-01-01T00:00:00Z' }),
      row('Scout', { sessionId: 'scout' }),
    ]),
    [],
  )
})
