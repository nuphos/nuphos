import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentTrigger } from '../../../api/agent-trigger-types'
import type { ToolPart } from './parts'

let target = 'task-1'
let rule: Partial<AgentTrigger> = {}
const TRIGGER_ID = '6b00eb7166ad4469f8cbc41a'
const trigger: AgentTrigger = {
  id: TRIGGER_ID,
  userId: 'u-1',
  name: 'Hourly report',
  triggerType: 'cron',
  cronExpression: '0 * * * *',
  timeZone: 'UTC',
  messageTemplate: 'Report on the last hour.',
  enabled: true,
  canManage: true,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
}

const real = await import('../../../api')

mock.module('../../../api', () => ({
  ...real,
  api: {
    ...real.api,
    agentGetTrigger: async () => ({ ...trigger, ...rule, targetSessionId: target }),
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
const { queryKeys } = await import('../../../lib/query/keys')
const { TriggerCard } = await import('./TriggerCard')

const part: ToolPart = {
  type: 'tool',
  toolCallId: 'call-1',
  toolName: 'Bash',
  state: 'output-available',
  input: { command: `bash trigger-api.sh team PATCH ${TRIGGER_ID} @trigger.json` },
  output: { stdout: JSON.stringify({ id: TRIGGER_ID, triggerType: 'cron' }) },
}
// The chats the sidebar listed: a Bot wears a face, a Task does not.
const chat = { firstMessage: '', messageCount: 1, createdAt: '', lastActiveAt: '' }
const listed = [
  { ...chat, sessionId: 'task-1', title: 'Weekly metrics', agentRuntime: 'claude-code' },
  { ...chat, sessionId: 'bot-1', title: 'Metrics Bot', avatar: '07-ada' },
]

/** The card's footer once the trigger running in `to` has loaded: its text and the icons before the ↗. */
async function footer(to: string, shownIn = 'task-here') {
  target = to
  const client = new QueryClient()

  client.setQueryData(queryKeys.agentSessions('team'), listed)
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  await act(async () => {
    createRoot(container as unknown as HTMLElement).render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(TriggerCard, { part, teamId: 'team', sessionId: shownIn }),
      ),
    )
  })
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  assert.ok(container.textContent?.includes('Hourly report'), 'the trigger loaded')

  if (!trigger.enabled) {
    assert.ok(container.textContent?.includes('Every hour'))
    assert.doesNotMatch(container.textContent ?? '', /Next runs, your time|Next:/)
  }
  const found = container.querySelector('footer')

  if (!found) return null
  // A Bot's face is an image; a Runtime icon is an svg before the ↗'s.
  const icons = [...found.querySelectorAll('img, svg')].map((icon) => icon.tagName.toLowerCase())

  return `${icons.join(' ')}: ${found.textContent}`
}

// #4301 and #4304: the footer said "Open conversation", whatever it opened.
test("a Trigger card's link names the Task it opens", async () => {
  assert.equal(await footer('task-1'), 'svg svg: Weekly metrics')
})

test("a Trigger card's link names the Bot it opens", async () => {
  assert.equal(await footer('bot-1'), 'img svg: Metrics Bot')
})

test('a target the sidebar has not listed reads Open', async () => {
  assert.equal(await footer('task-archived'), 'svg: Open')
})

test('a Trigger that runs in the chat it is shown in has no link', async () => {
  assert.equal(await footer('task-here', 'task-here'), null)
})

// #4705: a rule kept in New York read as 09:00 UTC on the card.
// #4706: a day-of-month rule keeps that rule and names its next run after it.
test('a cron rule in another zone is described in that zone', async () => {
  rule = { cronExpression: '0 9 1 * *', timeZone: 'America/New_York' }
  try {
    await footer('task-1')
    const text = dom.document.body.lastElementChild?.textContent ?? ''

    assert.ok(text.includes('09:00 America/New_York'), text)
    assert.ok(!text.includes('09:00 UTC'), text)
    assert.match(
      text,
      /Runs on day 1 of each month at 09:00 America\/New_York · Next: \w+ \d+/,
      text,
    )
  } finally {
    rule = {}
  }
})

// A fixed local clock is a recurrence; only the card's run list dates it.
test('a weekday rule leads with its local recurrence, not a single date', async () => {
  rule = { cronExpression: '0 14 * * 1-5', timeZone: 'UTC' }
  try {
    await footer('task-1')
    const summary = dom.document.body.lastElementChild?.querySelector('p')?.textContent ?? ''

    assert.match(summary, /^Weekdays at /, summary)
    assert.ok(summary.includes('14:00 UTC'), summary)
    assert.ok(!summary.includes('Next:'), summary)
  } finally {
    rule = {}
  }
})

test('a paused card does not advertise future executions', async () => {
  trigger.enabled = false
  assert.equal(await footer('bot-1'), 'img svg: Metrics Bot')
  trigger.enabled = true
})
