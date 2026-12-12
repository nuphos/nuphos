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
let listed: AgentTrigger[] = [trigger]
const updates: { id: string; patch: unknown }[] = []
const edits: string[] = []

mock.module('../../../api', () => ({
  api: {
    agentListTriggers: async () => listed,
    agentUpdateTrigger: async (
      id: string,
      patch: { enabled?: boolean; quietWhenNoPost?: boolean },
    ) => {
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
const { zoneLabel } = await import('../../../views/triggers/cronTime')
const { showBotTrigger } = await import('../../../lib/botDetailsPanel')

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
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
  assert.doesNotMatch(container.textContent ?? '', /Next:/)
  assert.ok(!container.textContent?.includes('Schedule: 0 1 1 * *'))
  const row = container.querySelector<HTMLButtonElement>('button[aria-expanded]')

  assert.ok(row, 'the row is a disclosure button')
  assert.equal(container.textContent?.includes('Source rule:'), false)
  if (zone.includes('/'))
    assert.ok(!container.textContent?.includes(zone), 'the closed row carries no raw zone id')
  assert.equal(row.getAttribute('aria-expanded'), 'false')
  assert.ok(!container.textContent?.includes(trigger.messageTemplate))

  await act(async () => row.click())
  assert.equal(row.getAttribute('aria-expanded'), 'true')
  assert.ok(
    container.textContent?.includes('Source rule: Runs on day 1 of each month at 01:00 UTC'),
  )
  // The zone is named once, above the runs, as a place rather than an id.
  assert.ok(
    container.textContent?.includes(`Next runs, your time · ${zoneLabel(zone, new Date())}`),
    container.textContent ?? '',
  )
  assert.ok(container.textContent?.includes(trigger.messageTemplate), 'shows what it sends')
  const quiet = container.querySelector<HTMLButtonElement>(
    '[aria-label="Mute mobile notifications when no message is sent"]',
  )

  assert.ok(quiet)
  assert.equal(quiet.getAttribute('aria-checked'), 'false')
  await act(async () => quiet.click())
  assert.deepEqual(updates.splice(0), [{ id: 'trg-1', patch: { quietWhenNoPost: true } }])
  assert.equal(quiet.getAttribute('aria-checked'), 'true')
  assert.equal(row.getAttribute('aria-expanded'), 'true')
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

test('paused sidebar rows show their rule without upcoming dates', async () => {
  trigger.enabled = false
  const container = await mount()

  assert.ok(container.textContent?.includes('Runs on day 1 of each month at 01:00 UTC'))
  assert.doesNotMatch(container.textContent ?? '', /Scheduled:/)
  const row = container.querySelector<HTMLButtonElement>('button[aria-expanded]')

  assert.ok(row)
  await act(async () => row.click())
  assert.doesNotMatch(container.textContent ?? '', /Next runs, your time|Scheduled:/)
  trigger.enabled = true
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

test('an email or calendar Trigger shows its mark and what narrows it, with no next run', async () => {
  const base = { ...trigger, cronExpression: undefined, nextRunAt: null, enabled: true }

  listed = [
    {
      ...base,
      id: 'trg-mail',
      name: 'Invoices',
      triggerType: 'composio',
      composio: {
        event: 'gmail.new_message',
        credentialId: 'c',
        config: { query: 'subject:invoice' },
      },
      payloadFilters: [{ path: 'sender_email', in: ['billing@x.com'], notIn: ['noreply@x.com'] }],
    },
    {
      ...base,
      id: 'trg-cal',
      name: 'Standup prep',
      triggerType: 'composio',
      composio: {
        event: 'google-calendar.event_starting_soon',
        credentialId: 'c',
        config: { minutesBeforeStart: 10, calendarId: 'team@x.com' },
      },
      payloadFilters: [{ path: 'organizer_email', in: ['lead@x.com'] }],
    },
  ]
  const container = await mount()
  const rows = [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]

  assert.equal(rows.length, 2)
  assert.ok(rows[0]?.querySelector('svg.lucide-mail'), 'an email Trigger shows a letter')
  assert.ok(
    rows[1]?.querySelector('svg.lucide-calendar-days'),
    'a calendar Trigger shows a calendar',
  )
  assert.ok(container.textContent?.includes('Runs when a new email arrives'))
  assert.ok(container.textContent?.includes('Runs 10 min before a calendar event starts'))
  assert.ok(!container.textContent?.includes('Waiting for webhook'))
  // Closed rows keep their conditions to themselves.
  assert.ok(!container.textContent?.includes('Only from'))

  // One row opens at a time.
  const opened = async (row: HTMLButtonElement | undefined, lines: string[]) => {
    await act(async () => row?.click())
    for (const line of lines) assert.ok(container.textContent?.includes(line), line)
  }

  await opened(rows[0], [
    'Only mail matching subject:invoice',
    'Only from billing@x.com',
    'Not from noreply@x.com',
  ])
  await opened(rows[1], [
    'Only events on calendar team@x.com',
    'Only events organized by lead@x.com',
  ])
  listed = [trigger]
})

test('a weekday row shows its recurrence and reveals the next runs when opened', async () => {
  trigger.cronExpression = '0 14 * * 1-5'
  trigger.timeZone = 'UTC'
  trigger.nextRunAt = '2099-01-02T14:00:00Z'
  trigger.enabled = true
  const container = await mount()

  assert.ok(container.textContent?.includes('Weekdays at '), container.textContent ?? '')
  assert.doesNotMatch(container.textContent ?? '', /Next:|Next runs/)
  const row = container.querySelector<HTMLButtonElement>('button[aria-expanded]')

  assert.ok(row)
  await act(async () => row.click())
  assert.ok(container.textContent?.includes('Next runs, your time'))
  assert.equal(container.querySelectorAll('li').length, 3)
  assert.doesNotMatch(row.textContent ?? '', /Next:/)
})
