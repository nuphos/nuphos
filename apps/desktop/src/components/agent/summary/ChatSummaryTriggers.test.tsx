import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentTrigger } from '../../../api/agent-trigger-types'

const trigger: AgentTrigger = {
  id: 'trg-1',
  userId: 'u-1',
  name: 'Daily digest',
  triggerType: 'cron',
  cronExpression: '0 1 1 * *',
  scheduleDescription: 'Schedule: 0 1 1 * * (UTC)',
  nextRunAt: '2026-12-01T01:00:00Z',
  timeZone: 'UTC',
  messageTemplate: 'Summarise yesterday’s merged pull requests.',
  enabled: true,
  canManage: true,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
}
const updates: { id: string; patch: unknown }[] = []
const edits: string[] = []

mock.module('../../../api', () => ({
  api: {
    agentListTriggers: async () => [trigger],
    agentUpdateTrigger: async (id: string, patch: { enabled: boolean }) => {
      updates.push({ id, patch })

      return { ...trigger, ...patch }
    },
  },
}))

mock.module('../../ui/toast', () => ({ toast: { apiError: () => {} } }))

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

const scrolled: Element[] = []

Object.defineProperty(dom.HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value(this: Element) {
    scrolled.push(this)
  },
})

const { createRoot } = await import('react-dom/client')
const { showBotTrigger } = await import('../../../lib/botDetailsPanel')
const { ChatSummaryTriggers } = await import('./ChatSummaryTriggers')
const { AdvancedPage } = await import('../EditBotPages')

/** Edit Bot's list, where Edit hands the change to the chat; a Task summary asks here instead. */
const editBot = () =>
  createElement(AdvancedPage, {
    teamId: 'team',
    sessionId: 'bot',
    name: 'Ledger',
    instructions: '',
    onInstructionsChange: () => {},
    onEditTrigger: (message: string) => edits.push(message),
  })
const summary = () => createElement(ChatSummaryTriggers, { teamId: 'team', sessionId: 'bot' })

const roots: { unmount: () => void }[] = []

async function mount(element = summary()) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  roots.push(root)

  await act(async () => {
    root.render(element)
  })

  return container
}

test('a Trigger row opens its details, and its switch does not', async () => {
  const container = await mount(editBot())

  assert.ok(container.textContent?.includes('Runs on day 1 of each month at 01:00 UTC'))
  assert.ok(!container.textContent?.includes('Schedule: 0 1 1 * *'))
  const row = container.querySelector<HTMLButtonElement>('button[aria-expanded]')

  assert.ok(row, 'the row is a disclosure button')
  assert.equal(row.getAttribute('aria-expanded'), 'false')
  assert.ok(!container.textContent?.includes(trigger.messageTemplate))

  await act(async () => row.click())
  assert.equal(row.getAttribute('aria-expanded'), 'true')
  assert.ok(container.textContent?.includes(trigger.messageTemplate), 'shows what it sends')
  const edit = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Edit')

  assert.ok(edit, 'an open row offers Edit')
  await act(async () => edit.click())
  assert.deepEqual(edits, ['Edit your trigger “Daily digest”: '], 'Edit asks the agent')

  await act(async () => row.click())
  assert.equal(row.getAttribute('aria-expanded'), 'false')

  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Enable Daily digest"]')

  assert.ok(toggle)
  await act(async () => toggle.click())
  assert.deepEqual(updates, [{ id: 'trg-1', patch: { enabled: false } }])
  assert.equal(row.getAttribute('aria-expanded'), 'false', 'the switch leaves the row closed')
})

test('a Task summary row asks here to change it, with no Edit', async () => {
  const container = await mount()

  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click(),
  )
  assert.ok(container.textContent?.includes('Ask here to change this trigger.'))
  assert.ok(![...container.querySelectorAll('button')].some((b) => b.textContent === 'Edit'))
})

/** Lets the row's scroll, queued for the next frame, run. */
const nextFrame = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

test('a chat line naming a Trigger opens and scrolls to its row, before or after it loads', async () => {
  // Earlier lists are still drawn and would take the ask; only this one may.
  await act(async () => roots.splice(0).forEach((root) => root.unmount()))
  dom.document.body.replaceChildren()
  scrolled.length = 0
  // Asked before the list is drawn: the row opens once the Triggers load.
  showBotTrigger('bot', 'trg-1')
  const early = await mount()

  await nextFrame()
  const row = early.querySelector('#trigger-row-trg-1')

  assert.ok(row, 'the Task summary row carries the id the chat line scrolls to')
  assert.equal(row.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(scrolled, [row])

  // Asked while the list is drawn: the closed row opens and scrolls into view again.
  await act(async () => row.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click())
  assert.equal(row.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded'), 'false')
  await act(async () => showBotTrigger('bot', 'trg-1'))
  await nextFrame()
  assert.equal(row.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(scrolled, [row, row])

  // A Trigger this chat does not have opens nothing.
  await act(async () => showBotTrigger('bot', 'trg-other'))
  await nextFrame()
  assert.deepEqual(scrolled, [row, row])
})

test('Edit Bot draws the same row without the id', async () => {
  const container = await mount(editBot())

  assert.ok(container.querySelector('button[aria-expanded]'))
  assert.equal(container.querySelector('#trigger-row-trg-1'), null)
})

test('a zoned schedule stays on one short line, and a paused row says nothing the switch does not', async () => {
  trigger.cronExpression = '0 9 * * 1'
  trigger.timeZone = 'Asia/Taipei'
  trigger.enabled = false
  const container = await mount()

  assert.ok(container.textContent?.includes('Mon at 09:00 UTC+8'))
  assert.ok(!container.textContent?.includes('Runs on schedule'))
  assert.ok(!container.textContent?.includes('Turn it on to resume'))
})
